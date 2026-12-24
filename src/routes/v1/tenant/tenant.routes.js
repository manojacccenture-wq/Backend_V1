import express from "express";
import { createTenantController, getTenantsController, getTenantUsersController, deleteTenantController } from "../../../modules/global/tenant/controller/v1/tenant.controller.js";
import { createUser, updateUser, deleteUser } from "../../../modules/global/users/controller/v1/user.controller.js";
import {
  getTenantProductsController,
  assignTenantProductController,
  removeTenantProductController,
  retryTenantProductProvisionController,
} from "../../../modules/global/tenantProduct/controller/v1/tenantProduct.controller.js";
import { accessAuthMiddleware } from "../../../modules/auth/middleware/access.middleware.js";
import { contextMiddleware } from "../../../modules/auth/middleware/context.middleware.js";
import { requireSuperAdmin } from "../../../shared/middleware/requireSuperAdmin.middleware.js";

const router = express.Router();

// Tenant & User Management (Super Admin only)
router.post("/create-with-admin", accessAuthMiddleware, contextMiddleware, requireSuperAdmin, createTenantController);
router.get("/", accessAuthMiddleware, contextMiddleware, requireSuperAdmin, getTenantsController);

// Tenant Product Management (assign/remove/retry = Super Admin only; read onlyEnabled allowed within tenant)
router.get("/:tenantId/products", accessAuthMiddleware, contextMiddleware, getTenantProductsController);
router.post("/:tenantId/products", accessAuthMiddleware, contextMiddleware, requireSuperAdmin, assignTenantProductController);
router.delete("/:tenantId/products/:productId", accessAuthMiddleware, contextMiddleware, requireSuperAdmin, removeTenantProductController);
router.post("/:tenantId/products/:productId/retry-provision", accessAuthMiddleware, contextMiddleware, requireSuperAdmin, retryTenantProductProvisionController);

// User Management under Tenant context
router.get("/:tenantId/users", accessAuthMiddleware, contextMiddleware, getTenantUsersController);
router.post("/:tenantId/users", accessAuthMiddleware, contextMiddleware, createUser);
router.put("/:tenantId/users/:id", accessAuthMiddleware, contextMiddleware, updateUser);
router.delete("/:tenantId/users/:id", accessAuthMiddleware, contextMiddleware, deleteUser);

// Delete Tenant (Superadmin only)
router.delete("/:tenantId", accessAuthMiddleware, contextMiddleware, requireSuperAdmin, deleteTenantController);

export default router;