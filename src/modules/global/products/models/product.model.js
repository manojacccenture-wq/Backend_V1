import mongoose from "mongoose";
import { getGlobalDB } from "../../../../config/db/db.js";

const productSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },

    code: {
      type: String,
      required: true,
      unique: true, // Stable uppercase identifier (e.g. ANAS_KITCHEN, STREET_VENDOR)
      uppercase: true,
      trim: true,
    },

    description: {
      type: String,
      default: "",
      trim: true,
    },

    url: {
      type: String,
      required: false,
      default: "",
      trim: true,
    },

    launchType: {
      type: String,
      enum: ["redirect", "iframe", "new_tab"],
      default: "redirect",
    },

    launchMode: {
      type: String,
      enum: ["sso", "direct_tenant", "direct"],
      default: "sso",
    },

    launchPathTemplate: {
      type: String,
      default: null,
      trim: true,
    },

    requiresAppRole: {
      type: Boolean,
      default: true,
    },

    requiresTenantProvisioning: {
      type: Boolean,
      default: true,
    },

    provisioningProvider: {
      type: String,
      enum: ["FOODERP", null],
      default: "FOODERP",
    },

    provisioningEnvironment: {
      type: String,
      enum: ["DEV", "QA", "PROD", null],
      default: "QA",
    },

    isDefaultForTrial: {
      type: Boolean,
      default: false,
    },

    isExternal: {
      type: Boolean,
      default: true,
    },

    displayOrder: {
      type: Number,
      default: 0,
    },

    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true }
);

export const getProductModel = () => {
  const db = getGlobalDB();
  return db.models.Product || db.model("Product", productSchema);
};