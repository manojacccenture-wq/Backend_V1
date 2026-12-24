
import { asyncHandler } from "../../../../../shared/utils/asyncHandler/asyncHandler.js";
import { assignPlanToTenant, getTenantSubscription } from "../../services/subscription.service.js";
import { syncTenantUsage } from "../../services/usage.service.js";

export const assignSubscriptionController = asyncHandler(async (req, res) => {
  const { tenantId, planId, isTrial = false, trialDays, endDate = null } = req.body;
  
  if (!tenantId || !planId) {
    const err = new Error("tenantId and planId are required");
    err.statusCode = 400;
    throw err;
  }

  if (isTrial) {
    const err = new Error(
      "DEMO_TRIAL subscriptions can only be created through Demo Request approval with a valid DemoRequest ID."
    );
    err.statusCode = 400;
    throw err;
  }

  const assignedBy = req.user.userId;

  const subscription = await assignPlanToTenant({
    tenantId,
    planId,
    assignedBy,
    isTrial: false,
    trialDays: 0,
    endDate,
    subscriptionSource: "PAID",
    sourceId: null,
  });

  res.status(200).json({
    status: "success",
    data: subscription,
  });
});

export const getSubscriptionController = asyncHandler(async (req, res) => {
  // If tenantId is in params (Super Admin), use that. Otherwise use context tenantId (Tenant Admin)
  const tenantId = req.params.tenantId || req.context?.tenantId;

  if (!tenantId) {
    throw new Error("Tenant ID is required");
  }

  // Ensure usage is synced before returning
  await syncTenantUsage(tenantId);
  const subscription = await getTenantSubscription(tenantId);

  res.status(200).json({
    status: "success",
    data: subscription,
  });
});
