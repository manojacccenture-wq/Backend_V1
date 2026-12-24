import { asyncHandler } from "../../../../shared/utils/asyncHandler/asyncHandler.js";
import { generateLaunchToken, validateLaunchToken } from "../../services/launch.service.js";
import { resolveProductLaunchUrl } from "../../../../shared/utils/productUrl.utils.js";
import { normalizeProductDto } from "../../../global/products/services/product.service.js";

/**
 * Controller to resolve product launch behavior dynamically from MongoDB.
 * - launchMode === "sso" (e.g. ANAS_KITCHEN): mints a 60s single-use Redis token
 *   and returns `{ launchMode: "sso", launchType, token, expiresIn: 60 }`.
 * - launchMode === "direct_tenant" | "direct" (e.g. STREET_VENDOR): enforces the
 *   exact same entitlement & assignment checks, validates the target URL/origin,
 *   and returns `{ launchMode, launchType, launchUrl, expiresIn: null }` without
 *   creating an unused Redis token.
 */
export const getLaunchToken = asyncHandler(async (req, res) => {
  const userId = req.user.userId;
  const email = req.user.email;
  const tenantId = req.headers["x-tenant-id"] || null;
  const productCode = req.headers["x-product-id"] || null;
  const roleId = req.headers["x-role"] || null;
  const returnUrl = req.query.returnUrl || "";

  if (!userId || !email) {
    return res.status(401).json({ error: "Invalid user session" });
  }

  if (!productCode) {
    return res.status(400).json({ error: "x-product-id header is required" });
  }

  // Resolve active product from MongoDB (single source of truth)
  const { getProductModel } = await import("../../../global/products/models/product.model.js");
  const { getUserProductModel } = await import("../../../global/userProduct/models/userProduct.model.js");
  const Product = getProductModel();
  const UserProduct = getUserProductModel();

  const rawProductDoc = await Product.findOne({ code: String(productCode).trim().toUpperCase() }).lean();
  if (!rawProductDoc) {
    return res.status(400).json({ error: `Product not found for code: ${productCode}` });
  }

  const productDoc = normalizeProductDto(rawProductDoc);
  if (!productDoc.isActive) {
    return res.status(403).json({
      success: false,
      code: "PRODUCT_INACTIVE",
      error: "This product is currently inactive.",
    });
  }
  const productObjectId = rawProductDoc._id;

  // ── Authoritative Subscription & Entitlement Enforcement ─────
  if (tenantId) {
    const { validateTenantProductEntitlement } = await import("../../../global/plans/services/subscription.service.js");
    const entitlement = await validateTenantProductEntitlement(tenantId, productObjectId);
    if (!entitlement.allowed) {
      return res.status(403).json({
        success: false,
        code: entitlement.code || "SUBSCRIPTION_EXPIRED",
        error: entitlement.reason || "Subscription access denied"
      });
    }
  }

  let appRole = null;
  if (tenantId) {
    const userProduct = await UserProduct.findOne({
      userId,
      tenantId,
      productId: productObjectId,
      isActive: true,
    });
    if (!userProduct) {
      return res.status(403).json({
        success: false,
        code: "PRODUCT_NOT_ASSIGNED",
        error: "You do not have access to this product in the active workspace.",
      });
    }
    if (userProduct.appRole) {
      appRole = userProduct.appRole;
    }
  }

  // ── Direct / Direct-Tenant launch (no SSO launch token minted) ─────
  if (productDoc.launchMode === "direct_tenant" || productDoc.launchMode === "direct") {
    const launchUrl = resolveProductLaunchUrl({
      product: productDoc,
      tenantId,
    });

    return res.status(200).json({
      launchMode: productDoc.launchMode,
      launchType: productDoc.launchType,
      launchUrl,
      expiresIn: null,
    });
  }

  // ── Default SSO launch (backward compatible with ANAS_KITCHEN) ─────
  const payload = {
    userId,
    email,
    tenantId,
    productId: productObjectId.toString(),
    roleId,
    appRole,
    ip: req.ip,
    userAgent: req.headers["user-agent"]
  };

  const token = await generateLaunchToken(payload);

  const launchUrl = productDoc.url
    ? resolveProductLaunchUrl({
        product: productDoc,
        tenantId,
        token,
        returnUrl: returnUrl || null,
      })
    : null;

  return res.status(200).json({
    launchMode: "sso",
    launchType: productDoc.launchType,
    token,
    launchUrl,
    expiresIn: 60
  });
});

/**
 * Controller to validate a launch token. Used strictly server-to-server.
 */
export const postValidateLaunchToken = asyncHandler(async (req, res) => {
  const apiKey = req.headers["x-internal-api-key"];
  const internalKey = process.env.INTERNAL_API_KEY;

  if (!internalKey || !apiKey || apiKey !== internalKey) {
    console.warn("[SSO validate-launch-token] Rejected: invalid internal API key", {
      hasInternalKey: Boolean(internalKey),
      hasApiKeyHeader: Boolean(apiKey),
    });
    return res.status(401).json({ error: "Unauthorized access. Invalid internal API key." });
  }

  const { token } = req.body;

  if (!token) {
    return res.status(400).json({ error: "Token is required in the body." });
  }

  const payload = await validateLaunchToken(token);

  if (!payload) {
    console.warn("[SSO validate-launch-token] Token invalid, expired, or already used");
    return res.status(400).json({ error: "Token invalid, expired, or already used." });
  }

  // ── Authoritative Server-to-Server Subscription Re-verification ──
  if (payload.tenantId) {
    const { validateTenantProductEntitlement } = await import("../../../global/plans/services/subscription.service.js");
    const entitlement = await validateTenantProductEntitlement(payload.tenantId, payload.productId);
    if (!entitlement.allowed) {
      return res.status(403).json({
        isValid: false,
        code: entitlement.code || "SUBSCRIPTION_EXPIRED",
        error: entitlement.reason || "Tenant subscription has expired or is inactive."
      });
    }
  }

  res.status(200).json({
    isValid: true,
    identity: payload
  });
});
