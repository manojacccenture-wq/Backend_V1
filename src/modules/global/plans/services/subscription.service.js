import { getTenantSubscriptionModel } from "../models/tenantSubscription.model.js";
import { getPlanModel } from "../models/plans.model.js";
import { getTenantProductModel } from "../../tenantProduct/models/tenantProduct.model.js";
import { ensureDefaultTrialPlan } from "./plan.service.js";

/**
 * Checks whether a given subscription document is active and unexpired.
 * @param {Object} subscription Populated subscription document
 * @returns {boolean}
 */
export const isSubscriptionActive = (subscription) => {
  if (!subscription) return false;
  const now = new Date();

  if (subscription.status === "active") {
    // MANUAL active subscriptions never auto-expire unless an explicit endDate is set
    if (subscription.endDate && now > new Date(subscription.endDate)) {
      return false;
    }
    return true;
  }

  if (subscription.status === "trial") {
    // Safety guard: MANUAL tenants never expire via trial logic
    if (subscription.subscriptionSource === "MANUAL") {
      return true;
    }
    if (subscription.trialEndsAt && now >= new Date(subscription.trialEndsAt)) {
      return false;
    }
    return true;
  }

  return false;
};

/**
 * Authoritatively resolves tenant subscription and persists transitions (e.g. trial -> expired).
 * @param {string|ObjectId} tenantId 
 * @returns {Promise<Object>} Populated Mongoose subscription document
 */
export const resolveTenantSubscription = async (tenantId) => {
  const TenantSubscription = getTenantSubscriptionModel();
  let subscription = await TenantSubscription.findOne({ tenantId }).populate("planId");

  if (!subscription) {
    // Legacy/missing subscription fallback: do NOT invent a DEMO_TRIAL or fake sourceId
    await initializeTenantBilling(tenantId, null, {
      subscriptionSource: null,
      isTrial: false,
    });
    subscription = await TenantSubscription.findOne({ tenantId }).populate("planId");
  }

  if (!subscription) return null;

  const now = new Date();
  let needsSave = false;

  // Auto-transition expired trials (never auto-expire MANUAL subscriptions)
  if (
    subscription.status === "trial" &&
    subscription.subscriptionSource !== "MANUAL" &&
    subscription.trialEndsAt &&
    now >= new Date(subscription.trialEndsAt)
  ) {
    subscription.status = "expired";
    needsSave = true;
  } else if (
    subscription.status === "active" &&
    subscription.endDate &&
    now > new Date(subscription.endDate)
  ) {
    subscription.status = "expired";
    needsSave = true;
  }

  if (needsSave) {
    await subscription.save();
  }

  return subscription;
};

/**
 * Validates whether a tenant is entitled to launch/access a specific product.
 * Enforces subscription status (trial active, active paid) and tenant product enablement.
 */
export const validateTenantProductEntitlement = async (tenantId, productId) => {
  const subscription = await resolveTenantSubscription(tenantId);
  if (!subscription) {
    return {
      allowed: false,
      code: "NO_SUBSCRIPTION",
      reason: "No subscription found for this workspace. Please subscribe to a plan in Billing."
    };
  }

  if (!isSubscriptionActive(subscription)) {
    const isTrialExpired = subscription.trialEndsAt && new Date() >= new Date(subscription.trialEndsAt);
    return {
      allowed: false,
      code: "SUBSCRIPTION_EXPIRED",
      reason: isTrialExpired
        ? "Your trial has expired. Please upgrade your plan in Billing to continue accessing products."
        : `Your workspace subscription is ${subscription.status}. Please update your plan in Billing to continue.`,
      subscription: subscription.toObject ? subscription.toObject() : subscription
    };
  }

  // Verify that the product is enabled for the tenant
  if (productId) {
    const TenantProduct = getTenantProductModel();
    const tenantProduct = await TenantProduct.findOne({
      tenantId,
      productId,
      isEnabled: true
    });

    if (!tenantProduct) {
      return {
        allowed: false,
        code: "PRODUCT_NOT_ENTITLED",
        reason: "This product is not enabled for your workspace.",
        subscription: subscription.toObject ? subscription.toObject() : subscription
      };
    }
  }

  return {
    allowed: true,
    subscription: subscription.toObject ? subscription.toObject() : subscription
  };
};

const resolveServerSourceModel = (subscriptionSource, sourceId) => {
  if (subscriptionSource === "DEMO_TRIAL") {
    if (!sourceId) {
      const err = new Error(
        "DEMO_TRIAL subscriptions require a valid originating DemoRequest sourceId."
      );
      err.statusCode = 400;
      throw err;
    }
    return { sourceModel: "DemoRequest", sourceId };
  }
  if (subscriptionSource === "MANUAL") {
    return { sourceModel: null, sourceId: null };
  }
  if (subscriptionSource === "PAID") {
    // No PaymentTransaction/Order collection exists yet; never invent fake IDs.
    return { sourceModel: null, sourceId: null };
  }
  if (subscriptionSource === null || subscriptionSource === undefined) {
    return { sourceModel: null, sourceId: null };
  }
  const err = new Error(`Unsupported subscriptionSource "${subscriptionSource}".`);
  err.statusCode = 400;
  throw err;
};

export const assignPlanToTenant = async (
  {
    tenantId,
    planId,
    assignedBy = null,
    isTrial = false,
    trialDays = 14,
    endDate = null,
    subscriptionSource = null,
    sourceId = null,
  },
  session = null
) => {
  const TenantSubscription = getTenantSubscriptionModel();
  const Plan = getPlanModel();

  const plan = await Plan.findById(planId).session(session);
  if (!plan) throw new Error("Plan not found");

  const resolvedSource = resolveServerSourceModel(subscriptionSource, sourceId);

  const now = new Date();
  let trialEndsAt = null;
  let resolvedEndDate = endDate ? new Date(endDate) : null;
  let status = "active";

  if (isTrial && subscriptionSource !== "MANUAL") {
    const days = trialDays || plan.trialDays || 14;
    trialEndsAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    status = "trial";
    resolvedEndDate = null;
  }

  // Upsert subscription with explicit endDate/trialEndsAt and ID-based origin
  const subscription = await TenantSubscription.findOneAndUpdate(
    { tenantId },
    {
      $set: {
        planId,
        status,
        startDate: now,
        endDate: resolvedEndDate,
        trialEndsAt,
        assignedBy,
        subscriptionSource: subscriptionSource ?? null,
        sourceModel: resolvedSource.sourceModel,
        sourceId: resolvedSource.sourceId,
      },
    },
    { new: true, upsert: true, runValidators: true, session }
  );

  return subscription;
};

export const initializeTenantBilling = async (
  tenantId,
  session = null,
  optionsOrIsTrial = true
) => {
  const defaultPlan = await ensureDefaultTrialPlan();

  // Backward-compatible signature: accepts either boolean or options object
  const opts =
    typeof optionsOrIsTrial === "object" && optionsOrIsTrial !== null
      ? optionsOrIsTrial
      : { isTrial: Boolean(optionsOrIsTrial), subscriptionSource: null };

  const isTrial = Boolean(opts.isTrial);
  const subscriptionSource = opts.subscriptionSource ?? null;

  return await assignPlanToTenant(
    {
      tenantId,
      planId: defaultPlan._id,
      assignedBy: opts.assignedBy ?? null,
      isTrial,
      trialDays: isTrial ? (opts.trialDays ?? defaultPlan.trialDays) : 0,
      endDate: opts.endDate ?? null,
      subscriptionSource,
      sourceId: opts.sourceId ?? null,
    },
    session
  );
};

export const getTenantSubscription = async (tenantId) => {
  const subscription = await resolveTenantSubscription(tenantId);
  return subscription ? (subscription.toObject ? subscription.toObject() : subscription) : null;
};

export const updateUsageSnapshot = async (tenantId, currentUsers, currentProducts) => {
  const TenantSubscription = getTenantSubscriptionModel();
  return await TenantSubscription.findOneAndUpdate(
    { tenantId },
    {
      $set: {
        "usageSnapshot.currentUsers": currentUsers,
        "usageSnapshot.currentProducts": currentProducts,
      }
    },
    { new: true }
  );
};

export const validateSubscriptionLimits = async (tenantId) => {
  const subscription = await resolveTenantSubscription(tenantId);
  if (!subscription) return { allowed: false, reason: "No active subscription found" };

  if (!isSubscriptionActive(subscription)) {
    return { allowed: false, reason: `Subscription is ${subscription.status}` };
  }

  const plan = subscription.planId;
  const { currentUsers, currentProducts } = subscription.usageSnapshot;

  if (plan.maxUsers > 0 && currentUsers >= plan.maxUsers) {
    return { allowed: false, reason: "User limit reached for current plan" };
  }

  if (plan.maxProducts > 0 && currentProducts >= plan.maxProducts) {
    return { allowed: false, reason: "Product limit reached for current plan" };
  }

  return { allowed: true };
};
