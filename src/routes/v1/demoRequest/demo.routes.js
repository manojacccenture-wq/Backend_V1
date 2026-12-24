import express from "express";
import * as demoController from "../../../modules/demoRequest/controller_v1/demo.controller.js";
import { authorize } from "../../../shared/middleware/authorizeMiddleware/authorize.middleware.js";
import { accessAuthMiddleware } from "../../../modules/auth/middleware/access.middleware.js";
import { contextMiddleware } from "../../../modules/auth/middleware/context.middleware.js";
import { requireSuperAdmin } from "../../../shared/middleware/requireSuperAdmin.middleware.js";

const router = express.Router();

// ================================
// DEMO REQUEST
// ================================
router.post("/demo-request", demoController.handleDemoRequest);
router.get("/", accessAuthMiddleware, contextMiddleware, requireSuperAdmin, demoController.getDemoRequests);
router.post("/:id/approve", accessAuthMiddleware, contextMiddleware, requireSuperAdmin, demoController.approveDemoRequest);
router.post("/:id/reject", accessAuthMiddleware, contextMiddleware, requireSuperAdmin, demoController.rejectDemoRequest);
router.delete("/:id", accessAuthMiddleware, contextMiddleware, requireSuperAdmin, demoController.deleteDemoRequest);

export default router;