import { createTenant, createTenantDatabase } from "./tenant.service.js";
import { initializeTenantBilling } from "../../plans/services/subscription.service.js";
import { syncTenantUsage } from "../../plans/services/usage.service.js";
import { normalizeProductDto } from "../../products/services/product.service.js";
import {
  provisionTenantForProducts,
  provisionUserForProduct,
} from "../../../../shared/services/provisioning/provisioningOrchestrator.js";
import { createMembership } from "../../membership/services/createmembership.service.js";
import { getGlobalDB } from "../../../../config/db/db.js";
import { getMembershipModel } from "../../membership/models/membership.model.js";
import { getRoleModel } from "../../roles/models/roles.models.js";
import { getProductModel } from "../../products/models/product.model.js";
import { getTenantProductModel } from "../../tenantProduct/models/tenantProduct.model.js";
import { getUserProductModel } from "../../userProduct/models/userProduct.model.js";
import { getRedis } from "../../../../config/redis/redis.js";
import { createUserIfNotExists } from "../../users/services/user.service.js";
import { seedPresetBusinessRoles } from "../../../businessRole/services/businessRole.service.js";
import { getBusinessRoleModel } from "../../../businessRole/models/businessRole.model.js";

export const getOwnerRoleId = async () => {
  const redis = getRedis();
  const cacheKey = "role:OWNER";

  if (redis?.isOpen) {
    const roleId = await redis.get(cacheKey);
    if (roleId) return roleId;
  }

  const Role = getRoleModel();
  const role = await Role.findOne({ code: "TENANT_ADMIN" });

  if (!role) throw new Error("OWNER role not configured");

  if (redis?.isOpen) {
    await redis.set(cacheKey, role._id.toString(), {
      EX: 3600, // 1 hour
    });
  }

  return role._id;
};

export const createTenantWithAdmin = async ({
  name,
  dataMode,
  email,
  password,
  products,
  assignedBy = null,
}) => {
  const redis = getRedis();

  // Distributed lock (prevent duplicate requests)
  const lockKey = `lock:createTenant:${email}`;

  const lock = await redis.set(lockKey, "1", {
    NX: true,
    EX: 10, // 10 seconds lock
  });

  if (!lock) {
    throw new Error("Another request is in progress. Try again.");
  }

  const db = getGlobalDB();
  const session = await db.startSession();
  let committed = false;

  try {
    session.startTransaction();
    const Membership = getMembershipModel();
    const Product = getProductModel();
    const TenantProduct = getTenantProductModel();
    const UserProduct = getUserProductModel();

    // 1. Get OWNER role (cached)
    const ownerRoleId = await getOwnerRoleId();

    // 2. USER
    const user = await createUserIfNotExists(email, password, session);

    // 3. Redis fast check
    const ownerKey = `user:${user._id}:ownerTenant`;
    const cachedOwner = await redis.get(ownerKey);
    if (cachedOwner) {
      throw new Error("User already owns a tenant");
    }

    // 4. OWNER CHECK
    const existingOwner = await Membership.findOne({
      userId: user._id,
      roleId: ownerRoleId,
    }).session(session);

    if (existingOwner) {
      throw new Error("User already owns a tenant");
    }

    // 5. TENANT
    const tenant = await createTenant({ name, dataMode }, session);

    // 6. Validate & Assign Active Products (enforces default trial maxProducts limit)
    const { ensureDefaultTrialPlan } = await import("../../plans/services/plan.service.js");
    const defaultPlan = await ensureDefaultTrialPlan();
    const normalizedCodes = [
      ...new Set(products.map((c) => String(c).trim().toUpperCase())),
    ];
    if (defaultPlan.maxProducts > 0 && normalizedCodes.length > defaultPlan.maxProducts) {
      throw new Error(
        `Selected products (${normalizedCodes.length}) exceed the default plan limit (${defaultPlan.maxProducts}).`
      );
    }
    const existingProducts = await Product.find({
      code: { $in: normalizedCodes },
      isActive: true,
    }).session(session);

    if (existingProducts.length !== normalizedCodes.length) {
      throw new Error("One or more invalid or inactive product codes provided");
    }
    const normalizedProducts = existingProducts.map(normalizeProductDto);

    // Create TenantProducts and UserProducts
    const tenantProductsToInsert = [];
    const userProductsToInsert = [];

    existingProducts.forEach((prod) => {
      tenantProductsToInsert.push({
        tenantId: tenant._id,
        productId: prod._id,
        isEnabled: true,
      });

      userProductsToInsert.push({
        userId: user._id,
        tenantId: tenant._id,
        productId: prod._id,
        isActive: true,
      });
    });

    await TenantProduct.insertMany(tenantProductsToInsert, { session });
    await UserProduct.insertMany(userProductsToInsert, { session });

    // 7. MEMBERSHIP
    await createMembership(user._id, tenant._id, ownerRoleId, session, null);

    await session.commitTransaction();
    committed = true;
    session.endSession();

    // 8. CREATE ISOLATED DB AFTER COMMIT
    if (tenant.dataMode === "isolated") {
      await createTenantDatabase(tenant.dbName);
    }

    // 9. INITIALIZE BILLING (MANUAL — no automatic trial expiry, creator linked by User._id)
    await initializeTenantBilling(tenant._id, null, {
      subscriptionSource: "MANUAL",
      assignedBy,
      isTrial: false,
    });
    await syncTenantUsage(tenant._id);

    // 10. SEED PRESET BUSINESS ROLES & ASSIGN TENANT ADMIN
    await seedPresetBusinessRoles(tenant._id, user._id);

    const BusinessRole = getBusinessRoleModel();
    const tenantAdminRole = await BusinessRole.findOne({
      tenantId: tenant._id,
      name: "Tenant Admin",
    });

    if (tenantAdminRole) {
      await Membership.updateOne(
        { userId: user._id, tenantId: tenant._id },
        { $set: { businessRoleId: tenantAdminRole._id } }
      );
    }

    // 11. Environment-aware external provisioning (QA / DEV / PROD per product)
    await provisionTenantForProducts(normalizedProducts, {
      tenantId: tenant._id.toString(),
      storeName: tenant.name,
      email,
    });

    for (const prod of normalizedProducts) {
      if (prod.requiresTenantProvisioning && prod.requiresAppRole) {
        await provisionUserForProduct(prod, {
          email,
          name,
          tenantId: tenant._id.toString(),
          appRole: "Tenant Admin",
        });
      }
    }

    return { tenant, user };
  } catch (error) {
    if (!committed) {
      await session.abortTransaction();
      session.endSession();
    }
    throw error;
  } finally {
    await redis.del(lockKey);
  }
};
