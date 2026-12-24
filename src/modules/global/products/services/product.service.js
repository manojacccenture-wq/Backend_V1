import mongoose from "mongoose";
import { getProductModel } from "../models/product.model.js";
import { getRedis } from "../../../../config/redis/redis.js";
import {
  normalizeBaseUrl,
  validateLaunchPathTemplate,
} from "../../../../shared/utils/productUrl.utils.js";

const createHttpError = (message, statusCode, code = null) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
};

/**
 * Guarantees a consistent, safe ProductDTO across every API response and
 * auth context payload — notably ensuring `requiresAppRole` is ALWAYS a
 * strict boolean (never undefined/null).
 */
export const normalizeProductDto = (doc) => {
  if (!doc) return null;
  const plain = typeof doc.toObject === "function" ? doc.toObject() : doc;
  const requiresTenantProvisioning =
    typeof plain.requiresTenantProvisioning === "boolean"
      ? plain.requiresTenantProvisioning
      : true;

  return {
    _id: plain._id?.toString ? plain._id.toString() : plain._id,
    name: plain.name,
    code: plain.code,
    description: plain.description ?? "",
    url: plain.url ?? "",
    launchType: plain.launchType || "redirect",
    launchMode: plain.launchMode || "sso",
    launchPathTemplate: plain.launchPathTemplate ?? null,
    requiresAppRole:
      typeof plain.requiresAppRole === "boolean" ? plain.requiresAppRole : true,
    requiresTenantProvisioning,
    provisioningProvider: requiresTenantProvisioning
      ? plain.provisioningProvider || null
      : null,
    provisioningEnvironment: requiresTenantProvisioning
      ? plain.provisioningEnvironment || null
      : null,
    isDefaultForTrial: Boolean(plain.isDefaultForTrial),
    isExternal: typeof plain.isExternal === "boolean" ? plain.isExternal : true,
    displayOrder: Number.isFinite(plain.displayOrder) ? plain.displayOrder : 0,
    isActive: typeof plain.isActive === "boolean" ? plain.isActive : true,
    createdAt: plain.createdAt || null,
    updatedAt: plain.updatedAt || null,
  };
};

/**
 * Invalidates all cached user security contexts (`ctx:*`) in Redis so product
 * catalog updates (URLs, active status, launchMode, requiresAppRole) take
 * effect immediately without waiting for the 1-hour TTL.
 */
export const invalidateAllContextCaches = async () => {
  try {
    const redis = getRedis();
    if (!redis?.isOpen) return 0;

    const keys = await redis.keys("ctx:*");
    if (!keys || keys.length === 0) return 0;

    await redis.del(keys);
    return keys.length;
  } catch (err) {
    console.warn("[Products] Redis ctx:* invalidation warning:", err.message);
    return 0;
  }
};

export const invalidateUserTenantContextCache = async (userId, tenantId) => {
  try {
    const redis = getRedis();
    if (!redis?.isOpen) return;

    const keys = [`ctx:${userId}:${tenantId || "global"}`];
    await redis.del(keys);
  } catch (err) {
    console.warn("[Products] Redis user context invalidation warning:", err.message);
  }
};

/**
 * Invalidates all cached user security contexts for a specific tenant
 * (`ctx:*:${tenantId}`) using non-blocking Redis SCAN.
 */
export const invalidateTenantContextCaches = async (tenantId) => {
  try {
    const redis = getRedis();
    if (!redis?.isOpen || !tenantId) return 0;

    const pattern = `ctx:*:${tenantId}`;
    const keysToDelete = [];

    for await (const batch of redis.scanIterator({ MATCH: pattern, COUNT: 100 })) {
      if (Array.isArray(batch)) {
        keysToDelete.push(...batch);
      } else if (batch) {
        keysToDelete.push(batch);
      }
    }

    if (keysToDelete.length === 0) return 0;
    await redis.del(keysToDelete);
    return keysToDelete.length;
  } catch (err) {
    console.warn(`[Products] Redis tenant context invalidation warning (${tenantId}):`, err.message);
    return 0;
  }
};

export const listActiveProducts = async () => {
  const Product = getProductModel();
  const docs = await Product.find({ isActive: true })
    .sort({ displayOrder: 1, name: 1 })
    .lean();

  return docs.map(normalizeProductDto);
};

export const listAdminProducts = async ({
  page = 1,
  limit = 10,
  search = "",
  includeInactive = true,
}) => {
  const Product = getProductModel();
  const filter = {};

  if (!includeInactive) {
    filter.isActive = true;
  }
  if (search) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.$or = [
      { name: { $regex: escaped, $options: "i" } },
      { code: { $regex: escaped, $options: "i" } },
      { description: { $regex: escaped, $options: "i" } },
    ];
  }

  const skip = (page - 1) * limit;
  const [docs, total] = await Promise.all([
    Product.find(filter)
      .sort({ displayOrder: 1, createdAt: 1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Product.countDocuments(filter),
  ]);

  return {
    products: docs.map(normalizeProductDto),
    pagination: {
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};

export const getProductById = async (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw createHttpError("Invalid product ID", 400);
  }

  const Product = getProductModel();
  const doc = await Product.findById(id).lean();
  if (!doc) {
    throw createHttpError("Product not found", 404);
  }

  return normalizeProductDto(doc);
};

export const createProduct = async (data) => {
  const Product = getProductModel();
  const code = data.code.trim().toUpperCase();

  const existing = await Product.findOne({ code }).lean();
  if (existing) {
    throw createHttpError(`Product with code '${code}' already exists`, 409, "DUPLICATE_PRODUCT_CODE");
  }

  const normalizedUrl = normalizeBaseUrl(data.url);
  const normalizedTemplate = validateLaunchPathTemplate(data.launchPathTemplate);

  const created = await Product.create({
    name: data.name.trim(),
    code,
    description: data.description ?? "",
    url: normalizedUrl,
    launchType: data.launchType || "redirect",
    launchMode: data.launchMode || "sso",
    launchPathTemplate: normalizedTemplate,
    requiresAppRole: Boolean(data.requiresAppRole),
    requiresTenantProvisioning: Boolean(data.requiresTenantProvisioning),
    provisioningProvider: data.requiresTenantProvisioning ? data.provisioningProvider : null,
    provisioningEnvironment: data.requiresTenantProvisioning ? data.provisioningEnvironment : null,
    isDefaultForTrial: Boolean(data.isDefaultForTrial),
    isExternal: typeof data.isExternal === "boolean" ? data.isExternal : true,
    displayOrder: data.displayOrder ?? 0,
    isActive: typeof data.isActive === "boolean" ? data.isActive : true,
  });

  await invalidateAllContextCaches();
  return normalizeProductDto(created);
};

export const updateProduct = async (id, updates) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw createHttpError("Invalid product ID", 400);
  }

  const Product = getProductModel();
  const existing = await Product.findById(id);
  if (!existing) {
    throw createHttpError("Product not found", 404);
  }

  // `code` is intentionally immutable to protect existing assignments and SSO mappings.
  const nextRequiresProvisioning =
    typeof updates.requiresTenantProvisioning === "boolean"
      ? updates.requiresTenantProvisioning
      : Boolean(existing.requiresTenantProvisioning);

  const nextProvider =
    updates.provisioningProvider !== undefined
      ? updates.provisioningProvider
      : existing.provisioningProvider;
  const nextEnv =
    updates.provisioningEnvironment !== undefined
      ? updates.provisioningEnvironment
      : existing.provisioningEnvironment;

  if (nextRequiresProvisioning && (!nextProvider || !nextEnv)) {
    throw createHttpError(
      "Provisioning provider and environment are required when tenant provisioning is enabled",
      400,
      "INVALID_PROVISIONING_CONFIG"
    );
  }

  if (updates.name !== undefined) existing.name = updates.name.trim();
  if (updates.description !== undefined) existing.description = updates.description;
  if (updates.url !== undefined) existing.url = normalizeBaseUrl(updates.url);
  if (updates.launchType !== undefined) existing.launchType = updates.launchType;
  if (updates.launchMode !== undefined) existing.launchMode = updates.launchMode;
  if (updates.launchPathTemplate !== undefined) {
    existing.launchPathTemplate = validateLaunchPathTemplate(updates.launchPathTemplate);
  }
  if (updates.requiresAppRole !== undefined) {
    existing.requiresAppRole = Boolean(updates.requiresAppRole);
  }
  existing.requiresTenantProvisioning = nextRequiresProvisioning;
  existing.provisioningProvider = nextRequiresProvisioning ? nextProvider : null;
  existing.provisioningEnvironment = nextRequiresProvisioning ? nextEnv : null;
  if (updates.isDefaultForTrial !== undefined) {
    existing.isDefaultForTrial = Boolean(updates.isDefaultForTrial);
  }
  if (updates.isExternal !== undefined) existing.isExternal = Boolean(updates.isExternal);
  if (updates.displayOrder !== undefined) existing.displayOrder = updates.displayOrder;

  await existing.save();
  await invalidateAllContextCaches();

  return normalizeProductDto(existing);
};

export const setProductStatus = async (id, isActive) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw createHttpError("Invalid product ID", 400);
  }

  const Product = getProductModel();
  const updated = await Product.findByIdAndUpdate(
    id,
    { $set: { isActive: Boolean(isActive) } },
    { new: true }
  );

  if (!updated) {
    throw createHttpError("Product not found", 404);
  }

  await invalidateAllContextCaches();
  return normalizeProductDto(updated);
};

/**
 * Returns active trial-eligible products ordered by `displayOrder`, capped at
 * `maxProducts` (0 means unlimited). Used by database-driven demo approval.
 */
export const getEligibleTrialProducts = async (maxProducts = 0) => {
  const Product = getProductModel();
  let query = Product.find({
    isActive: true,
    isDefaultForTrial: true,
  }).sort({ displayOrder: 1, name: 1 });

  if (maxProducts > 0) {
    query = query.limit(maxProducts);
  }

  const docs = await query.lean();
  return docs.map(normalizeProductDto);
};

/**
 * Non-destructive, idempotent product registration via `$setOnInsert`.
 * NEVER overwrites existing products, manually maintained URLs, or assignments.
 */
export const registerProductsIdempotent = async (items = []) => {
  if (!Array.isArray(items) || items.length === 0) {
    return { insertedCount: 0, matchedCount: 0 };
  }

  const Product = getProductModel();
  const ops = items.map((item) => ({
    updateOne: {
      filter: { code: item.code.trim().toUpperCase() },
      update: {
        $setOnInsert: {
          ...item,
          code: item.code.trim().toUpperCase(),
          url: normalizeBaseUrl(item.url),
          launchPathTemplate: validateLaunchPathTemplate(item.launchPathTemplate),
        },
      },
      upsert: true,
    },
  }));

  const result = await Product.bulkWrite(ops, { ordered: false });
  return {
    insertedCount: result.upsertedCount || 0,
    matchedCount: result.matchedCount || 0,
  };
};
