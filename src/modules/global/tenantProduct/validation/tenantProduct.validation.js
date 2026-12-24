import mongoose from "mongoose";
import { z } from "zod";

const objectIdSchema = z
  .string()
  .trim()
  .refine((val) => mongoose.Types.ObjectId.isValid(val), "Invalid ObjectId format");

export const tenantIdParamSchema = z.object({
  tenantId: objectIdSchema,
});

export const tenantProductParamsSchema = z.object({
  tenantId: objectIdSchema,
  productId: objectIdSchema,
});

export const assignTenantProductSchema = z.object({
  productId: objectIdSchema,
});

export const listTenantProductsQuerySchema = z.object({
  onlyEnabled: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .optional()
    .transform((val) => val === true || val === "true"),
  search: z.string().trim().max(100).optional().default(""),
  status: z
    .enum(["all", "assigned", "available", "inactive"])
    .optional()
    .default("all"),
});
