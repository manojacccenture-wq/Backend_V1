import mongoose from "mongoose";
import { buildUserContext_Business_Role } from "../services/buildUserContext_Business_Role.service.js";
import { getTenantModel } from "../../global/tenant/models/tenant.model.js";

/**
 * Bridge Context Middleware
 * 
 * Optimized to use tenant-aware caching via buildUserContext_Business_Role.
 * Enforces strict tenant isolation while allowing verified Super Admins to operate
 * within an explicitly requested active tenant context.
 */
export const contextMiddleware = async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const requestedTenantId =
      req.headers["x-tenant-id"] || req.query.tenantId || req.params?.tenantId || null;

    // Validate tenantId format if provided
    if (requestedTenantId && !mongoose.Types.ObjectId.isValid(requestedTenantId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid tenant ID format",
      });
    }

    // 1. Try to build tenant context based on user's active membership
    let context = await buildUserContext_Business_Role(userId, requestedTenantId);

    // 2. If no direct membership in requestedTenantId, check if caller is genuinely a Super Admin
    if (!context && requestedTenantId) {
      // Independently verify if the caller has a global Super Admin membership (tenantId: null)
      const globalContext = await buildUserContext_Business_Role(userId, null);

      if (globalContext?.isSuperAdmin) {
        // Independently verify the tenant exists and is active
        const Tenant = getTenantModel();
        const tenant = await Tenant.findOne({
          _id: new mongoose.Types.ObjectId(requestedTenantId),
          isActive: true,
        }).lean();

        if (!tenant) {
          return res.status(404).json({
            success: false,
            message: "Tenant not found or inactive",
          });
        }

        // Verified Super Admin acting within validated active tenant scope
        context = {
          ...globalContext,
          tenantId: tenant._id.toString(),
          tenantName: tenant.name,
        };
      } else {
        // Non-Super Admin attempting to access an unauthorized tenant -> strictly forbidden
        return res.status(403).json({
          success: false,
          message: "Access Denied: No active membership found for this tenant",
        });
      }
    }

    // 3. Allow empty context if no tenant provided (e.g. global Super Admin route)
    if (!context) {
      req.context = { isSuperAdmin: false, tenantId: null };
      return next();
    }

    // 4. Populate permissions and set up Request Context
    req.user.permissions = context.permissions || [];
    req.context = {
      role: context.role,
      roleIds: context.businessRole ? [context.businessRole._id] : (context.roleIds || []),
      tenantId: context.tenantId || null,
      isSuperAdmin: !!context.isSuperAdmin,
    };

    next();
  } catch (err) {
    console.error("[contextMiddleware] Error:", err);
    res.status(500).json({
      success: false,
      message: "Security Context Initialization Failed",
    });
  }
};
