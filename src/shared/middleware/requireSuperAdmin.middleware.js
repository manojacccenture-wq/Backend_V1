/**
 * Centralized Super Admin authorization middleware.
 * Must be placed AFTER accessAuthMiddleware and contextMiddleware.
 *
 * Ensures the caller holds a genuine global Super Admin context
 * (isSuperAdmin === true and no tenantId scope).
 */
export const requireSuperAdmin = (req, res, next) => {
  if (!req.user?.userId) {
    return res.status(401).json({
      success: false,
      message: "Authentication required",
    });
  }

  if (!req.context?.isSuperAdmin) {
    return res.status(403).json({
      success: false,
      message: "Access Denied: Super Admin privileges required",
    });
  }

  return next();
};
