import { z } from "zod";
import {
  SUPPORTED_ENVIRONMENTS,
  SUPPORTED_PROVIDERS,
} from "../../../../shared/services/provisioning/provisioningConfig.js";

const httpUrlSchema = z
  .string()
  .trim()
  .refine((val) => {
    if (!val) return true;
    try {
      const parsed = new URL(val);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "Must be a valid http:// or https:// URL")
  .transform((val) => val.replace(/\/+$/, ""));

const launchPathTemplateSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined || val === null) return null;
    const trimmed = val.trim();
    return trimmed === "" ? null : trimmed;
  })
  .refine((val) => {
    if (val === null) return true;
    if (!val.startsWith("/")) return false;
    if (val.startsWith("//") || val.includes("\\")) return false;
    if (/\s/.test(val) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(val)) return false;
    return true;
  }, "Launch path template must be a relative path starting with a single '/' (no '//', scheme, or spaces)");

const baseProductFields = {
  name: z.string().trim().min(2, "Product name must be at least 2 characters").max(100),
  description: z.string().trim().max(500).optional().default(""),
  url: httpUrlSchema.optional().default(""),
  launchType: z.enum(["redirect", "iframe", "new_tab"]).optional().default("redirect"),
  launchMode: z.enum(["sso", "direct_tenant", "direct"]).optional().default("sso"),
  launchPathTemplate: launchPathTemplateSchema,
  requiresAppRole: z.boolean(),
  requiresTenantProvisioning: z.boolean().optional().default(true),
  provisioningProvider: z.enum([...SUPPORTED_PROVIDERS]).nullable().optional().default(null),
  provisioningEnvironment: z.enum([...SUPPORTED_ENVIRONMENTS]).nullable().optional().default(null),
  isDefaultForTrial: z.boolean().optional().default(false),
  isExternal: z.boolean().optional().default(true),
  displayOrder: z.coerce.number().int().min(0).max(9999).optional().default(0),
  isActive: z.boolean().optional().default(true),
};

const enforceProvisioningPair = (data, ctx) => {
  if (data.requiresTenantProvisioning === true) {
    if (!data.provisioningProvider) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["provisioningProvider"],
        message: "Provisioning provider is required when tenant provisioning is enabled",
      });
    }
    if (!data.provisioningEnvironment) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["provisioningEnvironment"],
        message: "Provisioning environment (DEV, QA, or PROD) is required when tenant provisioning is enabled",
      });
    }
  }
};

export const createProductSchema = z
  .object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9_]{2,50}$/, "Code must be 2–50 uppercase letters, numbers, or underscores"),
    ...baseProductFields,
  })
  .superRefine(enforceProvisioningPair);

export const updateProductSchema = z
  .object({
    name: baseProductFields.name.optional(),
    description: z.string().trim().max(500).optional(),
    url: httpUrlSchema.optional(),
    launchType: z.enum(["redirect", "iframe", "new_tab"]).optional(),
    launchMode: z.enum(["sso", "direct_tenant", "direct"]).optional(),
    launchPathTemplate: launchPathTemplateSchema,
    requiresAppRole: z.boolean().optional(),
    requiresTenantProvisioning: z.boolean().optional(),
    provisioningProvider: z.enum([...SUPPORTED_PROVIDERS]).nullable().optional(),
    provisioningEnvironment: z.enum([...SUPPORTED_ENVIRONMENTS]).nullable().optional(),
    isDefaultForTrial: z.boolean().optional(),
    isExternal: z.boolean().optional(),
    displayOrder: z.coerce.number().int().min(0).max(9999).optional(),
  })
  .superRefine((data, ctx) => {
    // Only validate provisioning pair if explicitly toggling requiresTenantProvisioning on
    if (data.requiresTenantProvisioning === true) {
      enforceProvisioningPair(data, ctx);
    }
  });

export const toggleProductStatusSchema = z.object({
  isActive: z.boolean(),
});

export const listAdminProductsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(10),
  search: z.string().trim().optional().default(""),
  includeInactive: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((val) => {
      if (typeof val === "boolean") return val;
      if (val === "false" || val === "0") return false;
      return true;
    }),
});
