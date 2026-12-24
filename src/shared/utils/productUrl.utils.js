/**
 * Reusable URL validation and launch URL resolution helpers.
 * Prevents open redirects, protocol injection (javascript:, data:), and
 * protocol-relative path attacks (//evil.com).
 */

const createUrlError = (message) => {
  const err = new Error(message);
  err.statusCode = 400;
  err.code = "INVALID_PRODUCT_URL";
  return err;
};

/**
 * Validates and normalizes a product base URL (http: or https: only).
 * Strips trailing slashes so relative path templates join cleanly.
 */
export const normalizeBaseUrl = (rawUrl) => {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) return "";

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createUrlError("Product URL must be a valid absolute http or https URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw createUrlError("Product URL protocol must be http or https.");
  }

  return trimmed.replace(/\/+$/, "");
};

/**
 * Validates a relative launchPathTemplate (e.g. "/street-vendor/{tenantId}").
 * Returns null if empty/unset.
 */
export const validateLaunchPathTemplate = (template) => {
  if (template === null || template === undefined) return null;
  const trimmed = String(template).trim();
  if (!trimmed) return null;

  if (!trimmed.startsWith("/")) {
    throw createUrlError("Launch path template must start with '/'.");
  }
  if (trimmed.startsWith("//") || trimmed.includes("\\")) {
    throw createUrlError("Launch path template cannot be protocol-relative or contain backslashes.");
  }
  if (/\s/.test(trimmed) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    throw createUrlError("Launch path template must be a relative path without scheme or whitespace.");
  }

  return trimmed;
};

/**
 * Resolves the safe launch URL for a product based strictly on its database
 * configuration (`url`, `launchMode`, `launchPathTemplate`).
 *
 * @param {Object} params
 * @param {Object} params.product
 * @param {string|null} params.tenantId
 * @param {string|null} params.token - Required only for launchMode === "sso"
 * @param {string|null} params.returnUrl - Optional returnUrl for SSO mode
 * @returns {string}
 */
export const resolveProductLaunchUrl = ({
  product,
  tenantId = null,
  token = null,
  returnUrl = null,
}) => {
  const normalizedBase = normalizeBaseUrl(product?.url);
  if (!normalizedBase) {
    throw createUrlError(
      `Product '${product?.code || "UNKNOWN"}' is not configured with a destination URL in the platform database.`
    );
  }

  const baseObj = new URL(normalizedBase);
  const launchMode = product?.launchMode || "sso";
  const template = validateLaunchPathTemplate(product?.launchPathTemplate);

  if (launchMode === "sso") {
    const launchUrl = new URL(normalizedBase);
    let basePath = launchUrl.pathname.replace(/\/+$/, "");

    if (template) {
      const rendered = template.replace(/\{tenantId\}/g, encodeURIComponent(String(tenantId || "")));
      const dashboardIdx = basePath.indexOf("/dashboard");
      if (dashboardIdx !== -1) basePath = basePath.slice(0, dashboardIdx);
      launchUrl.pathname = `${basePath}${rendered}`;
    } else if (!basePath.endsWith("/sso")) {
      const dashboardIdx = basePath.indexOf("/dashboard");
      if (dashboardIdx !== -1) basePath = basePath.slice(0, dashboardIdx);
      launchUrl.pathname = `${basePath}/sso`;
    }

    if (token) launchUrl.searchParams.set("code", token);
    if (returnUrl) launchUrl.searchParams.set("returnUrl", returnUrl);

    if (launchUrl.origin !== baseObj.origin) {
      throw createUrlError("Resolved SSO launch URL origin does not match configured product base URL.");
    }
    return launchUrl.toString();
  }

  if (launchMode === "direct_tenant") {
    if (!tenantId) {
      throw createUrlError("Tenant context is required to launch this product.");
    }

    const pathTemplate = template || "/{tenantId}";
    const renderedPath = pathTemplate.replace(
      /\{tenantId\}/g,
      encodeURIComponent(String(tenantId))
    );
    const launchUrl = new URL(`${normalizedBase}${renderedPath}`);

    if (launchUrl.origin !== baseObj.origin) {
      throw createUrlError("Resolved launch URL origin does not match configured product base URL.");
    }
    return launchUrl.toString();
  }

  if (launchMode === "direct") {
    const launchUrl = new URL(`${normalizedBase}${template || ""}`);
    if (launchUrl.origin !== baseObj.origin) {
      throw createUrlError("Resolved launch URL origin does not match configured product base URL.");
    }
    return launchUrl.toString();
  }

  throw createUrlError(`Unsupported launchMode '${launchMode}'.`);
};
