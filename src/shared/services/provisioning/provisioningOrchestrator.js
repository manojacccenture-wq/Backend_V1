import { resolveProvisioningConfig } from "./provisioningConfig.js";
import {
  provisionFranchiseAtTarget,
  provisionUserAtTarget,
  deprovisionUserAtTarget,
  deprovisionFranchiseAtTarget,
  recordIntegrationFailure,
} from "../fooderp/fooderpProvisioning.service.js";

/**
 * Deduplicates product provisioning targets by `${provider}:${environment}`
 * so multiple products sharing the same backend environment trigger only one
 * idempotent franchise provisioning call.
 *
 * @param {Array<Object>} products
 * @returns {Array<{ provider: string, environment: string }>}
 */
export const extractUniqueProvisioningTargets = (products = []) => {
  const seen = new Set();
  const targets = [];

  for (const product of products) {
    if (!product || !product.requiresTenantProvisioning) continue;

    const provider = typeof product.provisioningProvider === "string"
      ? product.provisioningProvider.trim().toUpperCase()
      : "";
    const environment = typeof product.provisioningEnvironment === "string"
      ? product.provisioningEnvironment.trim().toUpperCase()
      : "";

    const key = `${provider}:${environment}`;
    if (seen.has(key)) continue;
    seen.add(key);

    targets.push({ provider, environment });
  }

  return targets;
};

/**
 * Provisions a tenant/franchise across every unique (provider, environment)
 * declared by the assigned products. Fails explicitly if any target fails,
 * and records an IntegrationTask scoped to that exact (provider, environment).
 *
 * @returns {Promise<Array<{ provider: string, environment: string, ok: boolean, message?: string }>>}
 */
export const provisionTenantForProducts = async (
  products,
  { tenantId, storeName, email }
) => {
  const targets = extractUniqueProvisioningTargets(products);
  const results = [];

  for (const target of targets) {
    let config;
    try {
      config = resolveProvisioningConfig(target.provider, target.environment);
      const outcome = await provisionFranchiseAtTarget(config, {
        tenantId,
        storeName,
        email,
      });
      results.push({
        provider: config.provider,
        environment: config.environment,
        ok: true,
        franchiseId: outcome?.franchiseId || tenantId,
      });
    } catch (error) {
      await recordIntegrationFailure("PROVISION_TENANT", {
        tenantId,
        storeName,
        email,
      }, error.message, {
        provider: target.provider || "FOODERP",
        environment: target.environment || "UNKNOWN",
      });

      const wrapped = new Error(
        `Provisioning failed for ${target.provider}:${target.environment}: ${error.message}`
      );
      wrapped.code = error.code || "PROVISIONING_FAILED";
      wrapped.statusCode = error.statusCode || 502;
      wrapped.provider = target.provider;
      wrapped.environment = target.environment;
      throw wrapped;
    }
  }

  return results;
};

/**
 * Provisions a single user inside the target environment configured on `product`.
 * Never falls back across environments.
 */
export const provisionUserForProduct = async (
  product,
  { email, name = null, tenantId = null, appRole = null }
) => {
  if (!product || !product.requiresTenantProvisioning) {
    return { skipped: true };
  }

  const provider = product.provisioningProvider;
  const environment = product.provisioningEnvironment;

  try {
    const config = resolveProvisioningConfig(provider, environment);
    return await provisionUserAtTarget(config, {
      email,
      name,
      tenantId,
      appRole,
    });
  } catch (error) {
    await recordIntegrationFailure("PROVISION_USER", {
      email,
      name,
      tenantId,
      msaasRole: appRole,
    }, error.message, {
      provider: provider || "FOODERP",
      environment: environment || "UNKNOWN",
    });
    throw error;
  }
};

/**
 * Deprovisions a user across all unique targets declared by the given products.
 */
export const deprovisionUserForProducts = async (
  products,
  { tenantId, userId, email = null }
) => {
  const targets = extractUniqueProvisioningTargets(products);
  const results = [];

  for (const target of targets) {
    try {
      const config = resolveProvisioningConfig(target.provider, target.environment);
      const ok = await deprovisionUserAtTarget(config, { tenantId, userId, email });
      results.push({ ...target, ok });
    } catch (error) {
      await recordIntegrationFailure("DEPROVISION_USER", { tenantId, userId, email }, error.message, target);
      results.push({ ...target, ok: false, error: error.message });
    }
  }

  return results;
};

/**
 * Deprovisions a tenant across all unique targets declared by the given products.
 */
export const deprovisionTenantForProducts = async (products, { tenantId }) => {
  const targets = extractUniqueProvisioningTargets(products);
  const results = [];

  for (const target of targets) {
    try {
      const config = resolveProvisioningConfig(target.provider, target.environment);
      const ok = await deprovisionFranchiseAtTarget(config, { tenantId });
      results.push({ ...target, ok });
    } catch (error) {
      await recordIntegrationFailure("DEPROVISION_TENANT", { tenantId }, error.message, target);
      results.push({ ...target, ok: false, error: error.message });
    }
  }

  return results;
};
