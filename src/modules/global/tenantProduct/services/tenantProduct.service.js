import mongoose from "mongoose";
import { getTenantModel } from "../../tenant/models/tenant.model.js";
import { getProductModel } from "../../products/models/product.model.js";
import { getTenantProductModel } from "../models/tenantProduct.model.js";
import { getUserProductModel } from "../../userProduct/models/userProduct.model.js";
import { getMembershipModel } from "../../membership/models/membership.model.js";
import { getUserModel } from "../../users/models/user.model.js";
import {
  normalizeProductDto,
  invalidateTenantContextCaches,
} from "../../products/services/product.service.js";
import {
  resolveTenantSubscription,
  isSubscriptionActive,
} from "../../plans/services/subscription.service.js";
import { syncTenantUsage } from "../../plans/services/usage.service.js";
import { provisionTenantForProducts } from "../../../../shared/services/provisioning/provisioningOrchestrator.js";
import { getRedis } from "../../../../config/redis/redis.js";

const createHttpError = (message, statusCode, code = null) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
};

const findTenantOwnerEmail = async (tenantId) => {
  const Membership = getMembershipModel();
  const User = getUserModel();

  const firstMember = await Membership.findOne({ tenantId, isActive: true })
    .sort({ createdAt: 1, _id: 1 })
    .select("userId")
    .lean();

  if (!firstMember?.userId) return null;
  const user = await User.findById(firstMember.userId).select("email").lean();
  return user?.email || null;
};

/**
 * Lists all catalog products merged with the tenant's assignment state,
 * active user counts, and authoritative subscription usage/limit summary.
 * Zero hardcoded product codes.
 */
export const getTenantProductsOverview = async (
  tenantId,
  { onlyEnabled = false, search = "", status = "all" } = {}
) => {
  const Tenant = getTenantModel();
  const Product = getProductModel();
  const TenantProduct = getTenantProductModel();
  const UserProduct = getUserProductModel();

  const tenant = await Tenant.findById(tenantId).select("_id name isActive").lean();
  if (!tenant) {
    throw createHttpError("Tenant not found", 404, "TENANT_NOT_FOUND");
  }

  const tenantObjectId = new mongoose.Types.ObjectId(tenantId);

  const [subscription, catalogDocs, tenantProductDocs, activeUserCounts] =
    await Promise.all([
      resolveTenantSubscription(tenantObjectId),
      Product.find(onlyEnabled ? { isActive: true } : {})
        .sort({ displayOrder: 1, name: 1 })
        .lean(),
      TenantProduct.find({ tenantId: tenantObjectId }).lean(),
      UserProduct.aggregate([
        { $match: { tenantId: tenantObjectId, isActive: true } },
        { $group: { _id: "$productId", count: { $sum: 1 } } },
      ]),
    ]);

  const assignmentByProductId = new Map(
    tenantProductDocs.map((tp) => [tp.productId.toString(), tp])
  );
  const userCountByProductId = new Map(
    activeUserCounts.map((row) => [row._id.toString(), row.count])
  );

  const currentProducts = tenantProductDocs.filter((tp) => tp.isEnabled).length;
  const plan = subscription?.planId || null;
  const maxProducts = plan?.maxProducts ?? 0;

  let products = catalogDocs.map((doc) => {
    const dto = normalizeProductDto(doc);
    const assignment = assignmentByProductId.get(dto._id) || null;
    const isEnabled = Boolean(assignment?.isEnabled);
    const activeUserCount = userCountByProductId.get(dto._id) || 0;

    let assignmentStatus = "available";
    if (isEnabled) {
      assignmentStatus = "assigned";
    } else if (!dto.isActive) {
      assignmentStatus = "inactive";
    } else if (assignment && assignment.isEnabled === false) {
      assignmentStatus = "disabled";
    }

    return {
      ...dto,
      isEnabled,
      assignmentStatus,
      tenantProductId: assignment?._id ? assignment._id.toString() : null,
      assignedAt: assignment?.assignedAt || assignment?.createdAt || null,
      disabledAt: assignment?.disabledAt || null,
      activeUserCount,
    };
  });

  if (onlyEnabled) {
    products = products.filter((p) => p.isEnabled && p.isActive);
  }

  if (search) {
    const q = search.toLowerCase();
    products = products.filter(
      (p) => p.name.toLowerCase().includes(q) || p.code.toLowerCase().includes(q)
    );
  }

  if (status === "assigned") {
    products = products.filter((p) => p.isEnabled);
  } else if (status === "available") {
    products = products.filter((p) => !p.isEnabled && p.isActive);
  } else if (status === "inactive") {
    products = products.filter((p) => !p.isActive);
  }

  return {
    tenant: {
      _id: tenant._id.toString(),
      name: tenant.name,
      isActive: tenant.isActive,
    },
    summary: {
      currentProducts,
      maxProducts,
      planName: plan?.name || null,
      planCode: plan?.code || null,
      subscriptionStatus: subscription?.status || null,
      subscriptionSource: subscription?.subscriptionSource ?? null,
      trialEndsAt: subscription?.trialEndsAt || null,
      endDate: subscription?.endDate || null,
      isSubscriptionActive: isSubscriptionActive(subscription),
    },
    products,
  };
};

/**
 * Assigns (or re-enables) a product for an existing tenant.
 * - Enforces active product, active subscription, and plan maxProducts limit server-side.
 * - Does NOT automatically grant UserProduct access to every user in the tenant.
 * - Uses DB-configured provisioningProvider + provisioningEnvironment (zero hardcoding).
 * - Uses per-tenant Redis lock to avoid concurrent limit bypass.
 */
export const assignProductToTenant = async ({
  tenantId,
  productId,
  assignedBy = null,
}) => {
  const redis = getRedis();
  const lockKey = `lock:tenantProduct:${tenantId}`;
  let lockAcquired = false;

  try {
    if (redis?.isOpen) {
      const lock = await redis.set(lockKey, "1", { NX: true, EX: 15 });
      if (!lock) {
        throw createHttpError(
          "Another product update is in progress for this tenant. Please retry.",
          409,
          "CONCURRENT_UPDATE"
        );
      }
      lockAcquired = true;
    }

    const Tenant = getTenantModel();
    const Product = getProductModel();
    const TenantProduct = getTenantProductModel();

    const tenantObjectId = new mongoose.Types.ObjectId(tenantId);
    const productObjectId = new mongoose.Types.ObjectId(productId);

    const [tenant, productDoc, existing] = await Promise.all([
      Tenant.findById(tenantObjectId).lean(),
      Product.findById(productObjectId).lean(),
      TenantProduct.findOne({ tenantId: tenantObjectId, productId: productObjectId }).lean(),
    ]);

    if (!tenant) {
      throw createHttpError("Tenant not found", 404, "TENANT_NOT_FOUND");
    }
    if (!productDoc) {
      throw createHttpError("Product not found", 404, "PRODUCT_NOT_FOUND");
    }

    const product = normalizeProductDto(productDoc);
    if (!product.isActive) {
      throw createHttpError(
        `Product '${product.name}' is inactive and cannot be assigned.`,
        400,
        "PRODUCT_INACTIVE"
      );
    }

    // Idempotent return if already enabled
    if (existing?.isEnabled) {
      return {
        alreadyAssigned: true,
        tenantProductId: existing._id.toString(),
        product,
        isEnabled: true,
        provisioningStatus: "skipped",
        provisioningMessage: "Product is already enabled for this tenant.",
      };
    }

    // Enforce active subscription and server-side maxProducts limit
    const subscription = await resolveTenantSubscription(tenantObjectId);
    if (!subscription || !isSubscriptionActive(subscription)) {
      throw createHttpError(
        `Cannot assign product: tenant subscription is ${subscription?.status || "missing"}.`,
        403,
        "SUBSCRIPTION_EXPIRED"
      );
    }

    const plan = subscription.planId;
    const maxProducts = plan?.maxProducts ?? 0;
    const currentEnabled = await TenantProduct.countDocuments({
      tenantId: tenantObjectId,
      isEnabled: true,
    });

    if (maxProducts > 0 && currentEnabled >= maxProducts) {
      throw createHttpError(
        `Product limit reached: plan '${plan.name}' allows at most ${maxProducts} active product(s) (${currentEnabled} already assigned).`,
        409,
        "PRODUCT_LIMIT_REACHED"
      );
    }

    const now = new Date();
    const updated = await TenantProduct.findOneAndUpdate(
      { tenantId: tenantObjectId, productId: productObjectId },
      {
        $set: {
          isEnabled: true,
          assignedAt: now,
          assignedBy: assignedBy ? new mongoose.Types.ObjectId(assignedBy) : null,
          disabledAt: null,
          disabledBy: null,
        },
        $setOnInsert: {
          config: {},
        },
      },
      { upsert: true, new: true }
    );

    await syncTenantUsage(tenantObjectId);
    await invalidateTenantContextCaches(tenantId);

    // Environment-aware idempotent external provisioning (QA / DEV / PROD per product)
    let provisioningStatus = "skipped";
    let provisioningMessage = "Product does not require external tenant provisioning.";

    if (product.requiresTenantProvisioning) {
      const ownerEmail = await findTenantOwnerEmail(tenantObjectId);
      try {
        const results = await provisionTenantForProducts([product], {
          tenantId: tenant._id.toString(),
          storeName: tenant.name,
          email: ownerEmail,
        });
        const outcome = results[0];
        if (outcome?.ok) {
          provisioningStatus = "success";
          provisioningMessage = `Provisioned in ${product.provisioningProvider}:${product.provisioningEnvironment}.`;
        } else {
          provisioningStatus = "failed";
          provisioningMessage =
            outcome?.message ||
            `Provisioning failed in ${product.provisioningProvider}:${product.provisioningEnvironment}. Retry task queued.`;
        }
      } catch (err) {
        provisioningStatus = "failed";
        provisioningMessage =
          err.message ||
          `Provisioning failed in ${product.provisioningProvider}:${product.provisioningEnvironment}. Retry task queued.`;
      }
    }

    return {
      alreadyAssigned: false,
      tenantProductId: updated._id.toString(),
      product,
      isEnabled: true,
      assignedAt: updated.assignedAt,
      provisioningStatus,
      provisioningMessage,
    };
  } finally {
    if (lockAcquired && redis?.isOpen) {
      await redis.del(lockKey).catch(() => {});
    }
  }
};

/**
 * Safely disables a product assignment for an existing tenant.
 * - Sets TenantProduct.isEnabled = false (preserves audit history & config).
 * - Soft-disables UserProduct.isActive = false (preserves saved appRoles & history).
 * - NEVER deletes external FoodERP franchises, outlets, orders, or financial data.
 */
export const removeProductFromTenant = async ({
  tenantId,
  productId,
  disabledBy = null,
}) => {
  const TenantProduct = getTenantProductModel();
  const UserProduct = getUserProductModel();

  const tenantObjectId = new mongoose.Types.ObjectId(tenantId);
  const productObjectId = new mongoose.Types.ObjectId(productId);

  const existing = await TenantProduct.findOne({
    tenantId: tenantObjectId,
    productId: productObjectId,
  });

  if (!existing) {
    throw createHttpError(
      "Product assignment not found for this tenant.",
      404,
      "ASSIGNMENT_NOT_FOUND"
    );
  }

  if (!existing.isEnabled) {
    return {
      productId: productId.toString(),
      isEnabled: false,
      affectedUsersCount: 0,
      alreadyDisabled: true,
    };
  }

  existing.isEnabled = false;
  existing.disabledAt = new Date();
  existing.disabledBy = disabledBy ? new mongoose.Types.ObjectId(disabledBy) : null;
  await existing.save();

  const userUpdateResult = await UserProduct.updateMany(
    { tenantId: tenantObjectId, productId: productObjectId, isActive: true },
    { $set: { isActive: false } }
  );

  await syncTenantUsage(tenantObjectId);
  await invalidateTenantContextCaches(tenantId);

  return {
    productId: productId.toString(),
    isEnabled: false,
    disabledAt: existing.disabledAt,
    affectedUsersCount: userUpdateResult.modifiedCount ?? 0,
    alreadyDisabled: false,
  };
};

/**
 * Retries idempotent external provisioning for an already-assigned product.
 */
export const retryTenantProductProvision = async ({ tenantId, productId }) => {
  const Tenant = getTenantModel();
  const Product = getProductModel();
  const TenantProduct = getTenantProductModel();

  const tenantObjectId = new mongoose.Types.ObjectId(tenantId);
  const productObjectId = new mongoose.Types.ObjectId(productId);

  const [tenant, productDoc, assignment] = await Promise.all([
    Tenant.findById(tenantObjectId).lean(),
    Product.findById(productObjectId).lean(),
    TenantProduct.findOne({
      tenantId: tenantObjectId,
      productId: productObjectId,
      isEnabled: true,
    }).lean(),
  ]);

  if (!tenant) throw createHttpError("Tenant not found", 404, "TENANT_NOT_FOUND");
  if (!productDoc) throw createHttpError("Product not found", 404, "PRODUCT_NOT_FOUND");
  if (!assignment) {
    throw createHttpError(
      "Product is not currently enabled for this tenant.",
      400,
      "PRODUCT_NOT_ASSIGNED"
    );
  }

  const product = normalizeProductDto(productDoc);
  if (!product.requiresTenantProvisioning) {
    return {
      provisioningStatus: "skipped",
      provisioningMessage: "Product does not require external tenant provisioning.",
    };
  }

  const ownerEmail = await findTenantOwnerEmail(tenantObjectId);
  const results = await provisionTenantForProducts([product], {
    tenantId: tenant._id.toString(),
    storeName: tenant.name,
    email: ownerEmail,
  });
  const outcome = results[0];

  if (outcome?.ok) {
    return {
      provisioningStatus: "success",
      provisioningMessage: `Provisioned in ${product.provisioningProvider}:${product.provisioningEnvironment}.`,
    };
  }

  return {
    provisioningStatus: "failed",
    provisioningMessage:
      outcome?.message ||
      `Provisioning failed in ${product.provisioningProvider}:${product.provisioningEnvironment}.`,
  };
};
