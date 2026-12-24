import { updateFoodERPRole } from "../../../../shared/services/fooderp/fooderpProvisioning.service.js";
import {
  provisionUserForProduct,
  deprovisionUserForProducts,
} from "../../../../shared/services/provisioning/provisioningOrchestrator.js";
import {
  invalidateUserTenantContextCache,
  normalizeProductDto,
} from "../../products/services/product.service.js";
import { getProductModel } from "../../products/models/product.model.js";
import { getUserModel } from "../models/user.model.js";
import { getMembershipModel } from "../../membership/models/membership.model.js";
import { hashPassword } from "../../../../shared/services/hashPassword/hash.service.js";
import { getBusinessRoleModel } from "../../../businessRole/models/businessRole.model.js";
import { getTenantProductModel } from "../../tenantProduct/models/tenantProduct.model.js";
import { getUserProductModel } from "../../userProduct/models/userProduct.model.js";

// ✅ Email regex
const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ✅ Password regex (min 8, upper, lower, number)
const passwordRegex =
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/;


export const createTenantUser = async (email, password, tenantId, roleId = null, businessRoleId = null, productAssignments = [], session) => {

  const User = getUserModel();
  const Membership = getMembershipModel();
  const TenantProduct = getTenantProductModel();
  const UserProduct = getUserProductModel();

  //  1. VALIDATIONS

  if (!email || !password) {
    throw new Error("Email and password are required");
  }

  if (!emailRegex.test(email)) {
    throw new Error("Invalid email format");
  }

  if (!passwordRegex.test(password)) {
    throw new Error(
      "Password must be at least 8 characters, include uppercase, lowercase, and a number"
    );
  }

  email = email.trim().toLowerCase();

  // Validate businessRoleId if provided
  if (businessRoleId) {
    const BusinessRole = getBusinessRoleModel();
    const role = await BusinessRole.findOne({ _id: businessRoleId, tenantId }).session(session);
    if (!role) {
      throw new Error("Invalid Business Role or Role does not belong to this tenant");
    }
  }

  let user = await User.findOne({ email }).session(session);

  //  CREATE USER IF NOT EXISTS
  if (!user) {
    const hashedPassword = await hashPassword(password);

    const users = await User.create(
      [
        {
          email,
          password: hashedPassword,
        },
      ],
      { session }
    );

    user = users[0];
  }


  // 🔥 MUST include session
  const existingMembership = await Membership.findOne({
    userId: user._id,
    tenantId,
  }).session(session);


  if (existingMembership) {
    throw new Error("User already exists in this tenant");
  }

  await Membership.create(
    [
      {
        userId: user._id,
        tenantId,
        roleId,
        businessRoleId,
      },
    ],
    { session }
  );

  if (productAssignments && productAssignments.length > 0) {
    // Determine if it's an array of strings (old format) or objects (new format)
    const isOldFormat = typeof productAssignments[0] === 'string';
    const productIds = isOldFormat ? productAssignments : productAssignments.map(p => p.productId);

    const validTenantProducts = await TenantProduct.find({
      tenantId,
      productId: { $in: productIds },
      isEnabled: true,
    }).session(session);

    if (validTenantProducts.length !== productIds.length) {
      throw new Error("One or more invalid products for this workspace");
    }

    const userProductsToInsert = productAssignments.map((assignment) => {
      const pId = typeof assignment === 'string' ? assignment : assignment.productId;
      const appRole = typeof assignment === 'string' ? null : (assignment.appRole || null);
      
      return {
        userId: user._id,
        tenantId,
        productId: pId,
        isActive: true,
        appRole: appRole
      };
    });

    await UserProduct.insertMany(userProductsToInsert, { session });
  }

  // ── Environment-aware user provisioning for products requiring an appRole ──
  if (productAssignments && productAssignments.length > 0) {
    const Product = getProductModel();
    const roleAssignments = productAssignments.filter(
      (a) => typeof a === "object" && a !== null && a.appRole
    );
    for (const assignment of roleAssignments) {
      const prodDoc = await Product.findById(assignment.productId).lean();
      const prodDto = normalizeProductDto(prodDoc);
      if (prodDto?.requiresTenantProvisioning && prodDto?.requiresAppRole) {
        try {
          await provisionUserForProduct(prodDto, {
            email: user.email,
            name: null,
            tenantId,
            appRole: assignment.appRole,
          });
        } catch (err) {
          console.error(
            `[Provisioning:${prodDto.provisioningEnvironment}] User provisioning failed for ${user.email}: ${err.message}`
          );
          // Non-fatal: user is created in MSAAS; retry task recorded in IntegrationTask
        }
      }
    }
  }

  return user;
};

export const createUserIfNotExists = async (email, password, session) => {

  if (!email || !password) {
    throw new Error("Email and password are required");
  }

  if (!emailRegex.test(email)) {
    throw new Error("Invalid email format");
  }

  if (!passwordRegex.test(password)) {
    throw new Error(
      "Password must be at least 8 characters, include uppercase, lowercase, and a number"
    );
  }

  const User = getUserModel();

  email = email.trim().toLowerCase();

  let user = await User.findOne({ email }).session(session);

  if (!user) {
    const hashedPassword = await hashPassword(password);

    const users = await User.create(
      [{ email, password: hashedPassword }],
      { session }
    );
    
    
    user = users[0];
  }

  return user;
};

export const createMembership = async (userId, tenantId, roleId, session) => {
  const Membership = getMembershipModel();

  const existingMembership = await Membership.findOne({
    userId,
    tenantId,
  }).session(session);

  if (existingMembership) {
    throw new Error("User already exists in this tenant");
  }

  await Membership.create(
    [{ userId, tenantId, roleId }],
    { session }
  );
};

export const createPlatformUser = async (email, password) => {
  const User = getUserModel();

  const existingUser = await User.findOne({ email });

  if (existingUser) {
    throw new Error("User already exists");
  }

  const hashedPassword = await hashPassword(password);

  return User.create({
    email,
    password: hashedPassword,
    isPlatformUser: true, // optional flag
  });
};

export const getTenantUsers = async ({ tenantId, page = 1, limit = 10 }) => {
  const Membership = getMembershipModel();

  const skip = (page - 1) * limit;

  const [members, total] = await Promise.all([
    Membership.find({ tenantId })
      .populate("userId", "email isActive")
      .populate("roleId", "name")
      .populate("businessRoleId", "name")
      .skip(skip)
      .limit(limit)
      .lean(),

    Membership.countDocuments({ tenantId }),
  ]);

  const UserProduct = getUserProductModel();
  const userProducts = await UserProduct.find({ tenantId, isActive: true }).lean();

  const mappedMembers = members.map(m => {
    const userProductsForUser = userProducts.filter(up => up.userId.toString() === m.userId._id.toString());
    const productsForUser = userProductsForUser.map(up => up.productId.toString());
    const appRolesForUser = userProductsForUser.map(up => up.appRole || null);
      
    return {
      ...m,
      productIds: productsForUser,
      appRoles: appRolesForUser
    };
  });

  return {
    data: mappedMembers,
    total,
    page,
    pages: Math.ceil(total / limit),
  };
};

export const updateUser = async (userId, tenantId, data) => {
  const User = getUserModel();
  const Membership = getMembershipModel();

  // 1. Update User core fields
  const userUpdates = {};
  if (data.email) userUpdates.email = data.email;
  if (data.password) {
    userUpdates.password = await hashPassword(data.password);
  }

  if (Object.keys(userUpdates).length > 0) {
    await User.findByIdAndUpdate(userId, userUpdates, { new: true });
  }

  // 2. Update Membership fields (e.g. businessRoleId)
  if (data.businessRoleId) {
    const BusinessRole = getBusinessRoleModel();
    const role = await BusinessRole.findOne({ _id: data.businessRoleId, tenantId });
    if (!role) {
      throw new Error("Invalid Business Role or Role does not belong to this tenant");
    }

    await Membership.findOneAndUpdate(
      { userId, tenantId },
      { businessRoleId: data.businessRoleId },
      { new: true }
    );

    // 🔥 Sync FoodERP role assignment if integration is configured (non-fatal)
    try {
      await updateFoodERPRole(tenantId.toString(), userId.toString(), role.name);
    } catch (err) {
      console.error(`[FoodERP] Role update sync failed for user ${userId}:`, err.message);
    }
  }

  // 3. Update UserProduct assignments (soft-toggle to preserve historical rows & appRoles)
  if (data.productAssignments !== undefined || data.productIds !== undefined) {
    const assignments = data.productAssignments || data.productIds;
    const UserProduct = getUserProductModel();
    const TenantProduct = getTenantProductModel();

    const enabledTenantProducts = await TenantProduct.find({
      tenantId,
      isEnabled: true,
    })
      .select("productId")
      .lean();
    const enabledProductIdSet = new Set(
      enabledTenantProducts.map((tp) => tp.productId.toString())
    );

    const normalizedAssignments = (assignments || []).map((assignment) => {
      const pId = typeof assignment === "string" ? assignment : assignment.productId;
      const appRole = typeof assignment === "string" ? null : (assignment.appRole || null);
      return { productId: pId.toString(), appRole };
    });

    // Validate all requested products are enabled for this tenant
    for (const item of normalizedAssignments) {
      if (!enabledProductIdSet.has(item.productId)) {
        throw new Error("One or more invalid products for this workspace");
      }
    }

    const requestedIds = new Set(normalizedAssignments.map((a) => a.productId));

    // Soft-disable omitted assignments ONLY among currently enabled tenant products
    // so disabled historical TenantProduct rows keep their saved appRoles intact.
    const toDisable = [...enabledProductIdSet].filter((pid) => !requestedIds.has(pid));
    if (toDisable.length > 0) {
      await UserProduct.updateMany(
        { userId, tenantId, productId: { $in: toDisable }, isActive: true },
        { $set: { isActive: false } }
      );
    }

    // Upsert requested assignments as active
    for (const item of normalizedAssignments) {
      await UserProduct.findOneAndUpdate(
        { userId, tenantId, productId: item.productId },
        { $set: { isActive: true, appRole: item.appRole } },
        { upsert: true, new: true }
      );
    }

    // Ensure updated product assignments reflect immediately in /me & UI
    await invalidateUserTenantContextCache(userId, tenantId);
  }

  return { success: true };
};

export const deleteTenantUser = async (userId, tenantId) => {
  const Membership = getMembershipModel();
  const User = getUserModel();
  const UserProduct = getUserProductModel();
  const Product = getProductModel();

  // Look up email & assigned products before deletion
  const [userDoc, userProducts] = await Promise.all([
    User.findById(userId).select("email").lean(),
    UserProduct.find({ userId, tenantId }).select("productId").lean(),
  ]);
  const email = userDoc?.email || null;
  const productIds = userProducts.map((up) => up.productId);
  const products = productIds.length > 0
    ? (await Product.find({ _id: { $in: productIds } }).lean()).map(normalizeProductDto)
    : [];

  await Membership.deleteOne({ userId, tenantId });
  await UserProduct.deleteMany({ userId, tenantId });
  await invalidateUserTenantContextCache(userId, tenantId);

  // Environment-aware deprovision across the user's assigned product environments
  if (products.length > 0) {
    await deprovisionUserForProducts(products, { tenantId, userId, email });
  }

  return { success: true };
};
