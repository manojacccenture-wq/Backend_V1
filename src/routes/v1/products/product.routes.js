import express from "express";
import { accessAuthMiddleware } from "../../../modules/auth/middleware/access.middleware.js";
import { contextMiddleware } from "../../../modules/auth/middleware/context.middleware.js";
import { requireSuperAdmin } from "../../../shared/middleware/requireSuperAdmin.middleware.js";
import {
  listActiveProductsController,
  listAdminProductsController,
  getProductByIdController,
  createProductController,
  updateProductController,
  toggleProductStatusController,
} from "../../../modules/global/products/controller/v1/product.controller.js";

const router = express.Router();

// All product endpoints require authentication (no anonymous access).
router.use(accessAuthMiddleware);

// Active product catalog (used by tenant creation & assignment views)
router.get("/", listActiveProductsController);

// Super Admin-only catalog management endpoints
router.get("/admin", contextMiddleware, requireSuperAdmin, listAdminProductsController);
router.get("/:id", contextMiddleware, requireSuperAdmin, getProductByIdController);
router.post("/", contextMiddleware, requireSuperAdmin, createProductController);
router.put("/:id", contextMiddleware, requireSuperAdmin, updateProductController);
router.patch("/:id/status", contextMiddleware, requireSuperAdmin, toggleProductStatusController);

export default router;
