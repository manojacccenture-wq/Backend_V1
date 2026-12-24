import mongoose from "mongoose";
import { getGlobalDB } from "../../../../config/db/db.js";

const tenantSubscriptionSchema = new mongoose.Schema(
  {
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tenant",
      required: true,
      unique: true, // One active subscription per tenant
    },
    planId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Plan",
      required: true,
    },
    status: {
      type: String,
      enum: ["trial", "active", "expired", "cancelled"],
      default: "trial",
    },
    startDate: {
      type: Date,
      default: Date.now,
    },
    endDate: {
      type: Date, // null means indefinite
      default: null,
    },
    trialEndsAt: {
      type: Date,
      default: null,
    },
    usageSnapshot: {
      currentUsers: { type: Number, default: 0 },
      currentProducts: { type: Number, default: 0 },
    },
    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null, // Authenticated Super Admin User._id responsible for creation/assignment
    },
    subscriptionSource: {
      type: String,
      enum: ["MANUAL", "DEMO_TRIAL", "PAID"],
      default: null, // null = legacy / unverified (never inferred from tenant name or email)
    },
    sourceModel: {
      type: String,
      enum: ["DemoRequest"], // extend with "PaymentTransaction" / "Order" when payment records exist
      default: null,
    },
    sourceId: {
      type: mongoose.Schema.Types.ObjectId,
      refPath: "sourceModel",
      default: null,
    },
    notes: {
      type: String,
      trim: true,
    },
  },
  { timestamps: true }
);

// Prevent a single DemoRequest from spawning duplicate subscriptions
tenantSubscriptionSchema.index(
  { sourceModel: 1, sourceId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      sourceModel: "DemoRequest",
      sourceId: { $type: "objectId" },
    },
  }
);

// Enforce ID-based origin integrity across subscriptionSource / sourceModel / sourceId
tenantSubscriptionSchema.pre("validate", function () {
  if (this.subscriptionSource === "DEMO_TRIAL") {
    if (this.sourceModel !== "DemoRequest" || !this.sourceId) {
      throw new Error(
        "DEMO_TRIAL subscriptions require sourceModel='DemoRequest' and a valid sourceId ObjectId."
      );
    }
  } else if (this.subscriptionSource === "MANUAL") {
    if (this.sourceModel !== null || this.sourceId !== null) {
      throw new Error(
        "MANUAL subscriptions must not set sourceModel or sourceId (use assignedBy for the creator User._id)."
      );
    }
  } else if (this.subscriptionSource === "PAID") {
    if (this.sourceId && !this.sourceModel) {
      throw new Error("sourceModel is required when sourceId is provided.");
    }
  } else if (this.sourceId && !this.sourceModel) {
    throw new Error("sourceModel is required when sourceId is provided.");
  }
});

export const getTenantSubscriptionModel = () => {
  const db = getGlobalDB();
  if (!db) throw new Error("Global DB not initialized");

  return db.models.TenantSubscription || db.model("TenantSubscription", tenantSubscriptionSchema);
};
