import crypto from "crypto";
import { requireRedis } from "../../../config/redis/redis.js";

const TOKEN_PREFIX = "launch_token:";
const TOKEN_TTL_SECONDS = 60;

/**
 * Generates a one-time launch token and stores it in Redis.
 * @param {Object} payload The contextual payload to store with the token
 * @returns {string} The secure 64-character hex token
 */
export const generateLaunchToken = async (payload) => {
  const token = crypto.randomBytes(32).toString("hex");
  const redis = requireRedis();
  
  const tokenPayload = {
    ...payload,
    issuedAt: Date.now(),
    expiresAt: Date.now() + (TOKEN_TTL_SECONDS * 1000)
  };

  // Store in Redis with EX (expire in seconds)
  await redis.set(`${TOKEN_PREFIX}${token}`, JSON.stringify(tokenPayload), {
    EX: TOKEN_TTL_SECONDS
  });

  return token;
};

/**
 * Validates a launch token. If valid, deletes it immediately to ensure single-use.
 * @param {string} token The token to validate
 * @returns {Object|null} The payload if valid, or null if invalid/expired
 */
export const validateLaunchToken = async (token) => {
  const redis = requireRedis();
  const key = `${TOKEN_PREFIX}${token}`;

  // Atomic GETDEL guarantees single-use even under concurrent exchange requests.
  const payloadString = await redis.getDel(key);

  if (!payloadString) {
    return null;
  }

  try {
    return JSON.parse(payloadString);
  } catch (error) {
    return null;
  }
};
