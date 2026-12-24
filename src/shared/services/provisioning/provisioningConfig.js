/**
 * Centralized environment-aware provisioning configuration registry.
 *
 * Strictly separates infrastructure-level URLs and credentials per
 * (provider, environment). ZERO cross-environment fallback is allowed:
 *  - DEV  reads ONLY FOODERP_DEV_BACKEND_URL  + FOODERP_DEV_INTERNAL_API_KEY
 *  - QA   reads ONLY FOODERP_QA_BACKEND_URL   (or legacy FOODERP_BACKEND_URL)
 *                  + FOODERP_QA_INTERNAL_API_KEY (or legacy INTERNAL_API_KEY)
 *  - PROD reads ONLY FOODERP_PROD_BACKEND_URL + FOODERP_PROD_INTERNAL_API_KEY
 *
 * Missing or invalid config always throws PROVISIONING_CONFIG_ERROR (fail closed).
 * Never logs or exposes API keys.
 */

export const SUPPORTED_PROVIDERS = Object.freeze(["FOODERP"]);
export const SUPPORTED_ENVIRONMENTS = Object.freeze(["DEV", "QA", "PROD"]);

const createConfigError = (message) => {
  const err = new Error(message);
  err.code = "PROVISIONING_CONFIG_ERROR";
  err.statusCode = 500;
  return err;
};

const normalizeServiceUrl = (rawUrl, envLabel, provider, environment) => {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    throw createConfigError(
      `Missing provisioning URL (${envLabel}) for ${provider}:${environment}.`
    );
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createConfigError(
      `Invalid provisioning URL (${envLabel}) for ${provider}:${environment}.`
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw createConfigError(
      `Unsupported provisioning URL protocol (${envLabel}) for ${provider}:${environment}.`
    );
  }

  return trimmed.replace(/\/+$/, "");
};

const normalizeApiKey = (rawKey, envLabel, provider, environment) => {
  const trimmed = typeof rawKey === "string" ? rawKey.trim() : "";
  if (!trimmed) {
    throw createConfigError(
      `Missing provisioning API key (${envLabel}) for ${provider}:${environment}.`
    );
  }
  return trimmed;
};

/**
 * Resolves the exact backend target for a (provider, environment) pair.
 * Never falls back from one environment to another.
 *
 * @param {string} provider - e.g. "FOODERP"
 * @param {string} environment - "DEV" | "QA" | "PROD"
 * @returns {{ provider: string, environment: string, baseUrl: string, apiKey: string }}
 */
export const resolveProvisioningConfig = (provider, environment) => {
  const normProvider = typeof provider === "string" ? provider.trim().toUpperCase() : "";
  const normEnv = typeof environment === "string" ? environment.trim().toUpperCase() : "";

  if (!SUPPORTED_PROVIDERS.includes(normProvider)) {
    throw createConfigError(
      `Unsupported provisioning provider "${provider || ""}". Allowed: ${SUPPORTED_PROVIDERS.join(", ")}.`
    );
  }

  if (!SUPPORTED_ENVIRONMENTS.includes(normEnv)) {
    throw createConfigError(
      `Unsupported provisioning environment "${environment || ""}" for ${normProvider}. Allowed: ${SUPPORTED_ENVIRONMENTS.join(", ")}.`
    );
  }

  if (normProvider === "FOODERP") {
    if (normEnv === "DEV") {
      return {
        provider: normProvider,
        environment: normEnv,
        baseUrl: normalizeServiceUrl(
          process.env.FOODERP_DEV_BACKEND_URL,
          "FOODERP_DEV_BACKEND_URL",
          normProvider,
          normEnv
        ),
        apiKey: normalizeApiKey(
          process.env.FOODERP_DEV_INTERNAL_API_KEY,
          "FOODERP_DEV_INTERNAL_API_KEY",
          normProvider,
          normEnv
        ),
      };
    }

    if (normEnv === "QA") {
      return {
        provider: normProvider,
        environment: normEnv,
        baseUrl: normalizeServiceUrl(
          process.env.FOODERP_QA_BACKEND_URL || process.env.FOODERP_BACKEND_URL,
          "FOODERP_QA_BACKEND_URL / FOODERP_BACKEND_URL",
          normProvider,
          normEnv
        ),
        apiKey: normalizeApiKey(
          process.env.FOODERP_QA_INTERNAL_API_KEY || process.env.INTERNAL_API_KEY,
          "FOODERP_QA_INTERNAL_API_KEY / INTERNAL_API_KEY",
          normProvider,
          normEnv
        ),
      };
    }

    if (normEnv === "PROD") {
      return {
        provider: normProvider,
        environment: normEnv,
        baseUrl: normalizeServiceUrl(
          process.env.FOODERP_PROD_BACKEND_URL,
          "FOODERP_PROD_BACKEND_URL",
          normProvider,
          normEnv
        ),
        apiKey: normalizeApiKey(
          process.env.FOODERP_PROD_INTERNAL_API_KEY,
          "FOODERP_PROD_INTERNAL_API_KEY",
          normProvider,
          normEnv
        ),
      };
    }
  }

  throw createConfigError(`No provisioning configuration handler for ${normProvider}:${normEnv}.`);
};
