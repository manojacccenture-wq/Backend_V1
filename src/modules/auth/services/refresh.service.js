import jwt from "jsonwebtoken";
import crypto from "crypto";

import { generateAccessToken, generateRefreshToken, hashToken } from "../authUtils/token.utils.js";
import { requireRedis } from "../../../config/redis/redis.js";

const createHttpError = (message, statusCode) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

export const generateSessionId = () => {
  return crypto.randomBytes(32).toString("hex"); // 64-char secure id
};

export const refreshTokenService = async (token) => {

  if (!token) {
    throw createHttpError("No refresh token", 401);
  }

  const decoded = jwt.verify(token, process.env.JWT_REFRESH_SECRET);
  

  if (decoded.type !== "refresh") {
    throw createHttpError("Invalid token type", 401);
  }

  
  
  const { userId, sessionId } = decoded;

  const redis = requireRedis();
  const key = `refresh:${userId}:${sessionId}`;
  


  const sessionData = await redis.get(key);
  

  let session;
  let currentSessionId = sessionId;
  let activeKey = key;

  if (!sessionData) {
    // Generate new session ID and object if not found
    currentSessionId = generateSessionId();
    activeKey = `refresh:${userId}:${currentSessionId}`;
    session = {
      createdAt: Date.now(),
    };
  } else {
    session = JSON.parse(sessionData);

    // 🔐 Validate token
    if (session.token !== hashToken(token)) {
      // await redis.del(key);
      throw createHttpError("Token reuse detected", 401);
    }
  }

  // 🔥 ROTATE TOKEN
  const newAccessToken = generateAccessToken(decoded);

  const newRefreshToken = generateRefreshToken(decoded, currentSessionId);

  // update stored token
  session.token = hashToken(newRefreshToken);

  await redis.set(activeKey, JSON.stringify(session), {
    EX: 60 * 60 * 24 * 7,
  });

  return {
    accessToken: newAccessToken,
    refreshToken: newRefreshToken,
  };
};