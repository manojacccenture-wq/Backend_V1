import mongoose from "mongoose";
import { getMembershipModel } from "../../global/membership/models/membership.model.js";
import { getRedis } from "../../../config/redis/redis.js";
import { normalizeProductDto } from "../../global/products/services/product.service.js";

// ❌ REMOVED: import { getCompiledPermissions } from "../../iam/services/policy.service.js";

/**
 * Build a Tenant-Aware Security Context
 * 
 * Migrated to use Business Roles for direct capability mapping.
 * Redis cache reads and writes are non-fatal to ensure high availability.
 */
export const buildUserContext_Business_Role = async (userId, tenantId = null) => {
  const redis = getRedis();

  // 1. CHECK TENANT-AWARE CACHE (non-fatal if Redis read fails)
  const cacheKey = `ctx:${userId}:${tenantId || "global"}`;
  try {
    if (redis?.isOpen) {
      const cached = await redis.get(cacheKey);
      if (cached) {
        return JSON.parse(cached); // Fast return if cached
      }
    }
  } catch (cacheErr) {
    console.warn(`[buildUserContext_Business_Role] Cache read error for ${cacheKey}:`, cacheErr.message);
  }

  const Membership = getMembershipModel();
  const userObjectId = new mongoose.Types.ObjectId(userId);
  const tenantObjectId =
    tenantId && mongoose.Types.ObjectId.isValid(tenantId)
      ? new mongoose.Types.ObjectId(tenantId)
      : null;

  const result = await Membership.aggregate([
    {
      $match: {
        userId: userObjectId,
        isActive: true,
        ...(tenantObjectId ? { tenantId: tenantObjectId } : {}), 
      },
    },
    {
      $sort: { tenantId: 1 }
    },
    // 🔗 Populate Business Role (Replaced legacy IAM roles)
    {
      $lookup: {
        from: "businessroles", // Matches the collection name in your DB
        localField: "businessRoleId",
        foreignField: "_id",
        as: "businessRole",
      },
    },
    // Use preserveNullAndEmptyArrays just in case a user hasn't been migrated yet
    { $unwind: { path: "$businessRole", preserveNullAndEmptyArrays: true } }, 
    
    // 🔗 Get user products (active only)
    {
      $lookup: {
        from: "userproducts",
        let: { userId: "$userId", tenantId: "$tenantId" },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$userId", "$$userId"] },
                  { $eq: ["$tenantId", "$$tenantId"] },
                  { $eq: ["$isActive", true] },
                ],
              },
            },
          },
        ],
        as: "userProducts",
      },
    },
    // 🔗 Cross-check tenant-level enablement so removed products disappear immediately
    {
      $lookup: {
        from: "tenantproducts",
        let: { tenantId: "$tenantId" },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$tenantId", "$$tenantId"] },
                  { $eq: ["$isEnabled", true] },
                ],
              },
            },
          },
          { $project: { productId: 1 } },
        ],
        as: "enabledTenantProducts",
      },
    },
    // 🔗 Get actual product details (intersection: user active ∩ tenant enabled ∩ catalog active)
    {
      $lookup: {
        from: "products",
        let: {
          userProductIds: "$userProducts.productId",
          tenantProductIds: "$enabledTenantProducts.productId",
        },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $in: ["$_id", "$$userProductIds"] },
                  { $in: ["$_id", "$$tenantProductIds"] },
                  { $eq: ["$isActive", true] },
                ],
              },
            },
          },
          {
            $project: {
              code: 1,
              name: 1,
              description: 1,
              url: 1,
              launchType: 1,
              launchMode: 1,
              launchPathTemplate: 1,
              requiresAppRole: 1,
              requiresTenantProvisioning: 1,
              provisioningProvider: 1,
              provisioningEnvironment: 1,
              isDefaultForTrial: 1,
              isExternal: 1,
              displayOrder: 1,
              isActive: 1,
            },
          },
          { $sort: { displayOrder: 1, name: 1 } },
        ],
        as: "products",
      },
    },
    // ✅ Final shape
    {
      $project: {
        tenantId: 1,
        businessRole: 1, // Extracting the business role object
        products: 1,
      },
    }
  ]);

  const membership = result[0] || null;

  if (membership) {
    // 🔥 Directly extract capabilities from the Business Role document
    const permissions = membership.businessRole?.capabilities || [];
    const isSuperAdmin = !membership.tenantId;

    membership.products = (membership.products || []).map(normalizeProductDto);
    membership.permissions = permissions;
    membership.isSuperAdmin = isSuperAdmin;

    // Caches for 1 hour (3600 seconds) - non-fatal if Redis write fails
    try {
      if (redis?.isOpen) {
        await redis.set(cacheKey, JSON.stringify(membership), { EX: 3600 });
      }
    } catch (cacheErr) {
      console.warn(`[buildUserContext_Business_Role] Cache write error for ${cacheKey}:`, cacheErr.message);
    }
  }

  return membership;
};

/**
 * Utility to fetch all workspaces (memberships + products) for a user
 */
export const getUserWorkspaces = async (userId) => {
  const Membership = getMembershipModel();
  const userObjectId = new mongoose.Types.ObjectId(userId);

  const rows = await Membership.aggregate([
    {
      $match: {
        userId: userObjectId,
        isActive: true,
      },
    },
    {
      $sort: { tenantId: 1 }
    },
    // 🔗 Populate Tenant
    {
      $lookup: {
        from: "tenants",
        localField: "tenantId",
        foreignField: "_id",
        as: "tenant",
      },
    },
    { $unwind: { path: "$tenant", preserveNullAndEmptyArrays: true } },
    // 🔗 Populate Business Role
    {
      $lookup: {
        from: "businessroles",
        localField: "businessRoleId",
        foreignField: "_id",
        as: "businessRole",
      },
    },
    { $unwind: { path: "$businessRole", preserveNullAndEmptyArrays: true } },
    // 🔗 Get user products (active only)
    {
      $lookup: {
        from: "userproducts",
        let: { userId: "$userId", tenantId: "$tenantId" },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$userId", "$$userId"] },
                  { $eq: ["$tenantId", "$$tenantId"] },
                  { $eq: ["$isActive", true] },
                ],
              },
            },
          },
        ],
        as: "userProducts",
      },
    },
    // 🔗 Cross-check tenant-level enablement so removed products disappear immediately
    {
      $lookup: {
        from: "tenantproducts",
        let: { tenantId: "$tenantId" },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$tenantId", "$$tenantId"] },
                  { $eq: ["$isEnabled", true] },
                ],
              },
            },
          },
          { $project: { productId: 1 } },
        ],
        as: "enabledTenantProducts",
      },
    },
    // 🔗 Get actual product details (intersection: user active ∩ tenant enabled ∩ catalog active)
    {
      $lookup: {
        from: "products",
        let: {
          userProductIds: "$userProducts.productId",
          tenantProductIds: "$enabledTenantProducts.productId",
        },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $in: ["$_id", "$$userProductIds"] },
                  { $in: ["$_id", "$$tenantProductIds"] },
                  { $eq: ["$isActive", true] },
                ],
              },
            },
          },
          {
            $project: {
              code: 1,
              name: 1,
              description: 1,
              url: 1,
              launchType: 1,
              launchMode: 1,
              launchPathTemplate: 1,
              requiresAppRole: 1,
              requiresTenantProvisioning: 1,
              provisioningProvider: 1,
              provisioningEnvironment: 1,
              isDefaultForTrial: 1,
              isExternal: 1,
              displayOrder: 1,
              isActive: 1,
            },
          },
          { $sort: { displayOrder: 1, name: 1 } },
        ],
        as: "products",
      },
    },
    // ✅ Final shape
    {
      $project: {
        tenantId: 1,
        tenantName: "$tenant.name",
        businessRole: 1,
        products: 1,
      },
    }
  ]);
  return rows.map((row) => ({
    ...row,
    products: (row.products || []).map(normalizeProductDto),
  }));
};
