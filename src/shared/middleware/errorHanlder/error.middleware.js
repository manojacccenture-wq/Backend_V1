import { ZodError } from "zod";

const isProd = process.env.NODE_ENV === "production";

export const errorMiddleware = (err, req, res, next) => {

  let statusCode = err.statusCode || 500;
  let message = err.message || "Internal server error";

  // 🔥 ZOD VALIDATION ERROR (supports Zod v3 `errors` and Zod v4 `issues`)
  if (err instanceof ZodError) {
    statusCode = 400;
    const issues = err.issues || err.errors || [];
    return res.status(statusCode).json({
      success: false,
      message: issues[0]?.message || "Validation failed",
      errors: issues.map((e) => ({
        field: e.path[0],
        message: e.message,
      })),
    });
  }


  // 🔥 Normalize common errors
  if (err.name === "TokenExpiredError") {
    statusCode = 401;
    message = "Access token expired";
  }

  if (err.name === "JsonWebTokenError") {
    statusCode = 401;
    message = "Invalid token";
  }

  if (err.name === "CastError") {
    statusCode = 400;
    message = "Invalid ID format";
  }

  // Log unexpected server errors and service unavailability without leaking
  // request bodies, passwords, tokens, or cookies.
  if (statusCode >= 500) {
    console.error("[HTTP Error]", JSON.stringify({
      method: req.method,
      path: req.originalUrl || req.url,
      statusCode,
      code: err.code || null,
      name: err.name || "Error",
      message: err.message || "Internal server error",
      stack: err.stack,
    }));
  }

  // 🔒 PROD safe response
  if (isProd && statusCode === 500) {
    message = "Internal server error";
  }

  

  return res.status(statusCode).json({
    success: false,
    message,
    ...(isProd ? {} : { stack: err.stack }),
  });
};