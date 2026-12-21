import { asyncHandler } from "../../../../shared/utils/asyncHandler/asyncHandler.js";
import { generateLaunchToken, validateLaunchToken } from "../../services/launch.service.js";

/**
 * Controller to generate a short-lived launch token for SSO.
 */
export const getLaunchToken = asyncHandler(async (req, res) => {
  const userId = req.user.userId;
  const email = req.user.email;
  const tenantId = req.headers["x-tenant-id"] || null;
  const productId = req.headers["x-product-id"] || null;
  const roleId = req.headers["x-role"] || null;
  const returnUrl = req.query.returnUrl || "";

  if (!userId || !email) {
    return res.status(401).json({ error: "Invalid user session" });
  }
  
  if (!productId) {
    return res.status(400).json({ error: "x-product-id header is required" });
  }

  // Resolve product: frontend sends product CODE (e.g. "ANAS_KITCHEN"),
  // but UserProduct.productId expects a MongoDB ObjectId.
  const { getProductModel } = await import("../../../global/products/models/product.model.js");
  const { getUserProductModel } = await import("../../../global/userProduct/models/userProduct.model.js");
  const Product = getProductModel();
  const UserProduct = getUserProductModel();

  const productDoc = await Product.findOne({ code: productId }).select("_id");
  if (!productDoc) {
    return res.status(400).json({ error: `Product not found for code: ${productId}` });
  }
  const productObjectId = productDoc._id;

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
    const userProduct = await UserProduct.findOne({ userId, tenantId, productId: productObjectId });
    if (userProduct && userProduct.appRole) {
      appRole = userProduct.appRole;
    }
  }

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

  res.status(200).json({
    token,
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
