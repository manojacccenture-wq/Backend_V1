import https from "https";
import http from "http";
import { getIntegrationTaskModel } from "./integrationTask.model.js";
import { resolveProvisioningConfig } from "../provisioning/provisioningConfig.js";

const safeFetch = (url, options) => {
  return new Promise((resolve, reject) => {
    const isDev = process.env.NODE_ENV !== "production";
    const parsedUrl = new URL(url);
    const transport = parsedUrl.protocol === "https:" ? https : http;
    const reqOptions = {
      method: options.method,
      headers: options.headers,
      rejectUnauthorized: isDev ? false : true,
      timeout: 15000,
    };

    const req = transport.request(url, reqOptions, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        let parsed = {};
        try {
          parsed = JSON.parse(data);
        } catch {
          // Non-JSON body handled via status code
        }
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          statusText: res.statusMessage,
          json: async () => parsed,
        });
      });
    });

    req.on("timeout", () => {
      req.destroy(new Error("Provisioning request timed out"));
    });
    req.on("error", (e) => reject(e));
    if (options.body) req.write(options.body);
    req.end();
  });
};

export const recordIntegrationFailure = async (
  type,
  payload,
  errorMsg,
  { provider = "FOODERP", environment = "QA" } = {}
) => {
  try {
    const IntegrationTask = getIntegrationTaskModel();
    await IntegrationTask.create({
      type,
      provider,
      environment,
      payload,
      status: "FAILED",
      lastError: errorMsg,
      nextRetryAt: new Date(Date.now() + 60000),
    });
  } catch (e) {
    console.error("[Provisioning] Failed to record integration task:", e.message);
  }
};

const getHeadersForTarget = (apiKey) => ({
  "Content-Type": "application/json",
  "x-internal-api-key": apiKey,
});

/**
 * Environment-aware FoodERP adapter primitives.
 * Callers supply a resolved `{ provider, environment, baseUrl, apiKey }` target
 * from `provisioningConfig.js`. Never logs API keys.
 */
export const provisionFranchiseAtTarget = async (
  target,
  { tenantId, storeName, email }
) => {
  if (!target?.baseUrl || !target?.apiKey) {
    const err = new Error("Invalid provisioning target configuration.");
    err.code = "PROVISIONING_CONFIG_ERROR";
    err.statusCode = 500;
    throw err;
  }

  const endpoint = `${target.baseUrl}/api/sso/provision-franchise`;
  const response = await safeFetch(endpoint, {
    method: "POST",
    headers: getHeadersForTarget(target.apiKey),
    body: JSON.stringify({ tenantId, storeName, email }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = `[FoodERP:${target.environment}] Franchise provision failed (${response.status}): ${data.error || data.message || response.statusText}`;
    console.warn(msg);
    const err = new Error(msg);
    err.statusCode = response.status === 401 || response.status === 403 ? 502 : 502;
    err.code = "PROVISIONING_FAILED";
    throw err;
  }

  return data;
};

export const provisionUserAtTarget = async (
  target,
  { email, name = null, tenantId = null, appRole = null }
) => {
  if (!target?.baseUrl || !target?.apiKey) {
    const err = new Error("Invalid provisioning target configuration.");
    err.code = "PROVISIONING_CONFIG_ERROR";
    err.statusCode = 500;
    throw err;
  }

  // Step 1: Create FoodERP user via /api/sso/provision
  const response = await safeFetch(`${target.baseUrl}/api/sso/provision`, {
    method: "POST",
    headers: getHeadersForTarget(target.apiKey),
    body: JSON.stringify({ email, name }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = `[FoodERP:${target.environment}] User provision failed (${response.status}): ${data.error || data.message || response.statusText}`;
    console.warn(msg);
    throw new Error(msg);
  }

  // Step 2: Create FranchiseeUsers + OperationalRole via /api/sso/provision-user
  if (tenantId && appRole) {
    const roleResponse = await safeFetch(`${target.baseUrl}/api/sso/provision-user`, {
      method: "POST",
      headers: getHeadersForTarget(target.apiKey),
      body: JSON.stringify({ email, userId: email, tenantId, name, role: appRole }),
    });
    const roleData = await roleResponse.json().catch(() => ({}));
    if (!roleResponse.ok) {
      console.warn(
        `[FoodERP:${target.environment}] FranchiseeUsers provision warning: ${roleData.error || roleResponse.statusText}`
      );
    }
  }

  return data;
};

export const deprovisionUserAtTarget = async (
  target,
  { tenantId, userId, email = null }
) => {
  if (!target?.baseUrl || !target?.apiKey) {
    throw new Error("Invalid provisioning target configuration.");
  }

  const response = await safeFetch(`${target.baseUrl}/api/sso/deprovision`, {
    method: "POST",
    headers: getHeadersForTarget(target.apiKey),
    body: JSON.stringify({ tenantId, userId, email }),
  });
  return response.ok;
};

export const deprovisionFranchiseAtTarget = async (target, { tenantId }) => {
  if (!target?.baseUrl || !target?.apiKey) {
    throw new Error("Invalid provisioning target configuration.");
  }

  const response = await safeFetch(`${target.baseUrl}/api/sso/deprovision-franchise`, {
    method: "POST",
    headers: getHeadersForTarget(target.apiKey),
    body: JSON.stringify({ tenantId }),
  });
  return response.ok;
};

// ── Backward-compatible wrappers (strictly pinned to FOODERP:QA) ────────────
// Existing ANAS_KITCHEN callers keep identical behavior and never call DEV/PROD.

export const provisionFoodERPTenant = async (
  tenantId,
  storeName,
  email,
  isRetry = false,
  targetOverride = null
) => {
  const target = targetOverride || resolveProvisioningConfig("FOODERP", "QA");
  try {
    await provisionFranchiseAtTarget(target, { tenantId, storeName, email });
    return true;
  } catch (error) {
    if (!isRetry) {
      await recordIntegrationFailure(
        "PROVISION_TENANT",
        { tenantId, storeName, email },
        error.message,
        { provider: target.provider, environment: target.environment }
      );
    }
    throw error;
  }
};

export const provisionFoodERPUser = async (
  email,
  name = null,
  tenantId = null,
  appRole = null,
  isRetry = false,
  targetOverride = null
) => {
  const target = targetOverride || resolveProvisioningConfig("FOODERP", "QA");
  try {
    return await provisionUserAtTarget(target, { email, name, tenantId, appRole });
  } catch (error) {
    if (!isRetry) {
      await recordIntegrationFailure(
        "PROVISION_USER",
        { email, name, tenantId, msaasRole: appRole },
        error.message,
        { provider: target.provider, environment: target.environment }
      );
    }
    throw error;
  }
};

export const updateFoodERPRole = async () => {
  // Deprecated: MSAAS no longer syncs operational roles via this hook.
  return true;
};

export const deprovisionFoodERPUser = async (
  tenantId,
  userId,
  email = null,
  isRetry = false,
  targetOverride = null
) => {
  const target = targetOverride || resolveProvisioningConfig("FOODERP", "QA");
  try {
    const ok = await deprovisionUserAtTarget(target, { tenantId, userId, email });
    if (!ok && !isRetry) {
      await recordIntegrationFailure(
        "DEPROVISION_USER",
        { tenantId, userId, email },
        "Deprovision user returned non-2xx",
        { provider: target.provider, environment: target.environment }
      );
    }
    return ok;
  } catch (error) {
    if (!isRetry) {
      await recordIntegrationFailure(
        "DEPROVISION_USER",
        { tenantId, userId, email },
        error.message,
        { provider: target.provider, environment: target.environment }
      );
    }
    return false;
  }
};

export const deprovisionFoodERPTenant = async (
  tenantId,
  isRetry = false,
  targetOverride = null
) => {
  const target = targetOverride || resolveProvisioningConfig("FOODERP", "QA");
  try {
    const ok = await deprovisionFranchiseAtTarget(target, { tenantId });
    if (!ok && !isRetry) {
      await recordIntegrationFailure(
        "DEPROVISION_TENANT",
        { tenantId },
        "Deprovision tenant returned non-2xx",
        { provider: target.provider, environment: target.environment }
      );
    }
    return ok;
  } catch (error) {
    if (!isRetry) {
      await recordIntegrationFailure(
        "DEPROVISION_TENANT",
        { tenantId },
        error.message,
        { provider: target.provider, environment: target.environment }
      );
    }
    return false;
  }
};
