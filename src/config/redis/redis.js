import { createClient } from "redis";

let redisClient = null;
let connectPromise = null;

const createRedisUnavailableError = (reason) => {
  const err = new Error(`Redis is unavailable: ${reason}`);
  err.statusCode = 503;
  err.code = "REDIS_UNAVAILABLE";
  return err;
};

/**
 * Validates REDIS_URL without ever logging credentials or the full URL.
 */
const getValidatedRedisUrl = () => {
  const raw = process.env.REDIS_URL;
  if (!raw || typeof raw !== "string" || raw.trim() === "") {
    return { ok: false, reason: "REDIS_URL environment variable is missing" };
  }

  let url = raw.trim();
  // Strip accidental surrounding quotes from env dashboard input.
  if (
    (url.startsWith('"') && url.endsWith('"')) ||
    (url.startsWith("'") && url.endsWith("'"))
  ) {
    url = url.slice(1, -1).trim();
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
      return {
        ok: false,
        reason: `Unsupported REDIS_URL protocol "${parsed.protocol}" (expected redis: or rediss:)`,
      };
    }
    return { ok: true, url, protocol: parsed.protocol, host: parsed.hostname };
  } catch {
    return {
      ok: false,
      reason: "REDIS_URL is not a valid URL (expected redis:// or rediss:// format)",
    };
  }
};

export const isRedisConnected = () => Boolean(redisClient?.isOpen);

export const connectRedis = async () => {
  if (redisClient?.isOpen) {
    return redisClient;
  }

  if (connectPromise) {
    return connectPromise;
  }

  const validation = getValidatedRedisUrl();
  if (!validation.ok) {
    redisClient = null;
    console.error("[Redis] Configuration error:", {
      reason: validation.reason,
      configured: Boolean(process.env.REDIS_URL),
    });
    return null;
  }

  connectPromise = (async () => {
    const client = createClient({
      url: validation.url,
      socket: {
        connectTimeout: 5000,
        reconnectStrategy: (retries) => {
          if (retries >= 3) {
            return new Error("Redis max reconnection attempts reached");
          }
          return Math.min(retries * 200, 1000);
        },
      },
    });

    client.on("connect", () => {
      console.log("[Redis] Connected", {
        protocol: validation.protocol,
        host: validation.host,
      });
    });

    client.on("error", (err) => {
      console.error("[Redis] Runtime error:", {
        code: err?.code || null,
        message: err?.message || String(err),
      });
    });

    try {
      await client.connect();
      redisClient = client;
      return redisClient;
    } catch (error) {
      redisClient = null;
      try {
        if (client.isOpen) await client.quit();
      } catch {
        // Ignore cleanup errors
      }
      console.error("[Redis] Connection failed:", {
        protocol: validation.protocol,
        host: validation.host,
        code: error?.code || null,
        message: error?.message || String(error),
      });
      return null;
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
};

export const getRedis = () => redisClient;

export const requireRedis = () => {
  if (!redisClient || !redisClient.isOpen) {
    const validation = getValidatedRedisUrl();
    throw createRedisUnavailableError(
      validation.ok ? "client not connected" : validation.reason
    );
  }
  return redisClient;
};