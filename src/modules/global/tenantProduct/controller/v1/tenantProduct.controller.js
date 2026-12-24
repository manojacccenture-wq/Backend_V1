import { asyncHandler } from "../../../../../shared/utils/asyncHandler/asyncHandler.js";
import {
  getTenantProductsOverview,
  assignProductToTenant,
  removeProductFromTenant,
  retryTenantProductProvision,
} from "../../services/tenantProduct.service.js";
import {
  tenantIdParamSchema,
  tenantProductParamsSchema,
  assignTenantProductSchema,
  listTenantProductsQuerySchema,
} from "../../validation/tenantProduct.validation.js";

export const getTenantProductsController = asyncHandler(async (req, res) => {
  const { tenantId } = tenantIdParamSchema.parse(req.params);
  const query = listTenantProductsQuerySchema.parse(req.query);

  // Enforce strict authorization: Super Admin may inspect any tenant;
  // Tenant users may ONLY read enabled products for their own active tenant.
  const isSuperAdmin = Boolean(req.context?.isSuperAdmin);
  const isSameTenant = req.context?.tenantId?.toString() === tenantId;

  if (!isSuperAdmin && !(isSameTenant && query.onlyEnabled)) {
    return res.status(403).json({
      success: false,
      message: "Access Denied: Super Admin privileges required.",
    });
  }

  const data = await getTenantProductsOverview(tenantId, query);
  res.status(200).json({
    success: true,
    data,
  });
});

export const assignTenantProductController = asyncHandler(async (req, res) => {
  const { tenantId } = tenantIdParamSchema.parse(req.params);
  const { productId } = assignTenantProductSchema.parse(req.body);

  const result = await assignProductToTenant({
    tenantId,
    productId,
    assignedBy: req.user?.userId || null,
  });

  res.status(result.alreadyAssigned ? 200 : 201).json({
    success: true,
    data: result,
  });
});

export const removeTenantProductController = asyncHandler(async (req, res) => {
  const { tenantId, productId } = tenantProductParamsSchema.parse(req.params);

  const result = await removeProductFromTenant({
    tenantId,
    productId,
    disabledBy: req.user?.userId || null,
  });

  res.status(200).json({
    success: true,
    data: result,
  });
});

export const retryTenantProductProvisionController = asyncHandler(async (req, res) => {
  const { tenantId, productId } = tenantProductParamsSchema.parse(req.params);

  const result = await retryTenantProductProvision({
    tenantId,
    productId,
  });

  res.status(200).json({
    success: true,
    data: result,
  });
});
