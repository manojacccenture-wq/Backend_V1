import { asyncHandler } from "../../../shared/utils/asyncHandler/asyncHandler.js";
import { getDemoRequestModel } from "../models/demoRequest.model.js";
import { sendDemoRequestNotifications, sendTrialActivation } from "../services/demoEmail.service.js";
import { z } from "zod";
import { getBusinessRoleModel } from "../../businessRole/models/businessRole.model.js";
import { seedPresetBusinessRoles } from "../../businessRole/services/businessRole.service.js";

import { createTenantService } from "../../global/tenant/services/tenant.service.js";
import { createSharedTenantSetup } from "../../global/tenant/services/sharedTenantSetup.service.js";
import { getTenantProductModel } from "../../global/tenantProduct/models/tenantProduct.model.js";
import { getUserProductModel } from "../../global/userProduct/models/userProduct.model.js";
import { getEligibleTrialProducts } from "../../global/products/services/product.service.js";
import { resolveTenantSubscription } from "../../global/plans/services/subscription.service.js";
import { syncTenantUsage } from "../../global/plans/services/usage.service.js";
import {
  provisionTenantForProducts,
  provisionUserForProduct,
} from "../../../shared/services/provisioning/provisioningOrchestrator.js";
import { getUserModel } from "../../global/users/models/user.model.js";
import { getMembershipModel } from "../../global/membership/models/membership.model.js";
import { deleteTenantCascade } from "../../global/tenant/services/deleteTenantCascade.service.js";
import { getTenantModel } from "../../global/tenant/models/tenant.model.js";

const demoRequestSchema = z.object({
  fullName: z.string().min(2, "Full name must be at least 2 characters"),
  workEmail: z.string().email("Invalid work email address").transform(val => val.toLowerCase()),
  companyName: z.string().min(2, "Company name must be at least 2 characters"),
  phoneNumber: z.string().optional(),
  useCase: z.string().optional(),
});

export const handleDemoRequest = asyncHandler(async (req, res) => {
  // Validate request body
  const validationResult = demoRequestSchema.safeParse(req.body);
  if (!validationResult.success) {
    const errorMsg = validationResult.error.issues.map(e => e.message).join(", ");
    throw new Error(`Validation Error: ${errorMsg}`);
  }

  const { fullName, workEmail, companyName, phoneNumber, useCase } = validationResult.data;

  const DemoRequest = getDemoRequestModel();

  // Check if a DemoRequest already exists for the given workEmail
  const existingRequest = await DemoRequest.findOne({ workEmail: workEmail.toLowerCase(), status: { $in: ["pending", "activated"] } });

  if (existingRequest) {
    throw new Error("A request for this work email is already being processed.");
  }

  // Create the new DemoRequest
  const newDemoRequest = new DemoRequest({
    fullName,
    workEmail,
    companyName,
    phoneNumber,
    useCase,
  });

  // Save the document
  await newDemoRequest.save();

  // Await email notifications before responding so Vercel serverless does not
  // freeze the execution container mid-SMTP handshake. Failures are logged and
  // do not prevent demo request creation from succeeding.
  try {
    await sendDemoRequestNotifications(newDemoRequest);
  } catch (err) {
    console.error("Critical error in email dispatch process:", {
      operation: "demo_request_notifications",
      code: err?.code || null,
      command: err?.command || null,
      message: err?.message || String(err),
    });
  }

  // Return a 201 JSend response
  res.status(201).json({
    status: "success",
    data: newDemoRequest,
  });
});

export const getDemoRequests = asyncHandler(async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 10;
  const skip = (page - 1) * limit;

  const DemoRequest = getDemoRequestModel();

  const [requests, total] = await Promise.all([
    DemoRequest.find().sort({ createdAt: -1 }).skip(skip).limit(limit),
    DemoRequest.countDocuments(),
  ]);

  res.status(200).json({
    status: "success",
    data: {
      requests,
      pagination: {
        total,
        page,
        pages: Math.ceil(total / limit),
      },
    },
  });
});

export const approveDemoRequest = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const DemoRequest = getDemoRequestModel();
  const BusinessRole = getBusinessRoleModel();


  // Atomic Update (Note: using findOneAndUpdate avoids the pre-save hook that prevents status change)
  // const request = await DemoRequest.findOneAndUpdate(
  //   { _id: id, status: "pending" },
  //   { $set: { status: "activated" } },
  //   { new: true }
  // );

  const request = await DemoRequest.findById(id);

  if (!request || request.status !== "pending") {
    throw new Error("Demo request not found or is not pending.");
  }
  // if (!request) {
  //   throw new Error("Demo request not found or is not pending.");
  // }

  // 🔥 Fetch Tenant Admin BusinessRole (pre-seeded per tenant)
  // We need to first create the tenant, then assign the BusinessRole.
  // The createTenantService creates the tenant + membership.
  // We pass businessRoleId as null here, then update after seeding.
  // For demo flow, we use createTenantService which creates tenant + user + membership.
  // The BusinessRole will be assigned after sharedTenantSetup seeds preset BusinessRoles.
  const tempPassword = Math.random().toString(36).slice(-8) + "A1!";
  let result = await createTenantService({
    tenantName: request.companyName,
    email: request.workEmail,
    password: tempPassword,
    businessRoleId: null, // Will be assigned after preset BusinessRoles are seeded
    subscriptionSource: "DEMO_TRIAL",
    sourceId: request._id,
    assignedBy: req.user?.userId || null,
    isTrial: true,
  });

  // 🔥 CREATE SHARED DB DEFAULT DATA (seeds preset BusinessRoles)
  await createSharedTenantSetup({
    tenantId: result.tenant._id,
  });

  // 🔥 SEED PRESET BUSINESS ROLES
  await seedPresetBusinessRoles(result.tenant._id);

  // 🔥 ASSIGN TENANT ADMIN BUSINESS ROLE
  const tenantAdminBusinessRole = await BusinessRole.findOne({
    tenantId: result.tenant._id,
    name: "Tenant Admin",
  });

  if (tenantAdminBusinessRole) {
    const Membership = (await import("../../global/membership/models/membership.model.js")).getMembershipModel();
    await Membership.updateOne(
      { userId: result.user._id, tenantId: result.tenant._id },
      { $set: { businessRoleId: tenantAdminBusinessRole._id } }
    );
  }

  // ── DB-driven trial product assignment (capped by plan.maxProducts) ────────
  const subscription = await resolveTenantSubscription(result.tenant._id);
  const maxProducts = subscription?.planId?.maxProducts ?? 2;
  const eligibleProducts = await getEligibleTrialProducts(maxProducts);

  const TenantProduct = getTenantProductModel();
  const UserProduct = getUserProductModel();

  for (const prod of eligibleProducts) {
    await TenantProduct.findOneAndUpdate(
      { tenantId: result.tenant._id, productId: prod._id },
      { tenantId: result.tenant._id, productId: prod._id, isEnabled: true },
      { upsert: true, new: true }
    );

    await UserProduct.findOneAndUpdate(
      { userId: result.user._id, tenantId: result.tenant._id, productId: prod._id },
      { userId: result.user._id, tenantId: result.tenant._id, productId: prod._id, isActive: true },
      { upsert: true, new: true }
    );
  }

  await syncTenantUsage(result.tenant._id);

  // ── Environment-aware external provisioning (QA / DEV / PROD per product) ──
  await provisionTenantForProducts(eligibleProducts, {
    tenantId: result.tenant._id.toString(),
    storeName: request.companyName,
    email: request.workEmail,
  });

  for (const prod of eligibleProducts) {
    if (prod.requiresTenantProvisioning && prod.requiresAppRole) {
      await provisionUserForProduct(prod, {
        email: request.workEmail,
        name: request.fullName,
        tenantId: result.tenant._id.toString(),
        appRole: "Tenant Admin",
      });
    }
  }

  // 🔥 SEND ACTIVATION EMAIL
  await sendTrialActivation({
    companyName: request.companyName,
    email: request.workEmail,
    password: tempPassword,
  });



  // ATOMIC STATUS UPDATE — persist explicit Tenant/Admin ObjectIds and unset TTL deleteAt
  // so MongoDB never auto-deletes the originating DemoRequest referenced by TenantSubscription.sourceId
  const updatedRequest = await DemoRequest.findOneAndUpdate(
    {
      _id: id,
      status: "pending",
    },
    {
      $set: {
        status: "activated",
        tenantId: result.tenant._id,
        approvedBy: req.user?.userId || null,
      },
      $unset: {
        deleteAt: "",
      },
    },
    {
      new: true,
    }
  );

  res.status(200).json({
    status: "success",
    data: updatedRequest || request,
  });
});

export const rejectDemoRequest = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const DemoRequest = getDemoRequestModel();

  const request = await DemoRequest.findOneAndUpdate(
    { _id: id, status: "pending" },
    { $set: { status: "rejected" } },
    { new: true }
  );

  if (!request) {
    throw new Error("Demo request not found or is not pending.");
  }

  res.status(200).json({
    status: "success",
    data: request,
  });
});

export const deleteDemoRequest = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const DemoRequest = getDemoRequestModel();
  const User = getUserModel();
  const Membership = getMembershipModel();
  const Tenant = getTenantModel();

  // 1. Find the DemoRequest
  const demoRequest = await DemoRequest.findById(id);
  if (!demoRequest) {
    throw new Error("Demo request not found.");
  }

  // 2. Only activated requests have an associated tenant
  if (demoRequest.status !== "activated") {
    throw new Error("Only activated demo requests with an associated tenant can be deleted.");
  }

  // 3. Resolve tenant strictly by explicit ObjectId reference (never by name or email)
  let targetTenantId = demoRequest.tenantId || null;
  if (!targetTenantId) {
    const { getTenantSubscriptionModel } = await import("../../global/plans/models/tenantSubscription.model.js");
    const TenantSubscription = getTenantSubscriptionModel();
    const linkedSub = await TenantSubscription.findOne({
      sourceModel: "DemoRequest",
      sourceId: demoRequest._id,
    })
      .select("tenantId")
      .lean();
    targetTenantId = linkedSub?.tenantId || null;
  }

  if (!targetTenantId) {
    const err = new Error(
      "Cannot delete tenant for this DemoRequest: no linked tenantId reference exists. Verify the tenant manually by ID."
    );
    err.statusCode = 409;
    throw err;
  }

  const tenant = await Tenant.findById(targetTenantId).select("_id name").lean();
  if (!tenant) {
    await DemoRequest.findByIdAndDelete(id);
    return res.status(200).json({
      status: "success",
      data: {
        message: "Demo request cleaned up (linked tenant no longer exists).",
        deletedCompany: demoRequest.companyName,
        deletedEmail: demoRequest.workEmail,
      },
    });
  }

  // 4. Perform full cascade deletion using the verified Tenant._id
  const summary = await deleteTenantCascade(tenant._id);

  // 5. Delete the DemoRequest record permanently
  await DemoRequest.findByIdAndDelete(id);

  res.status(200).json({
    status: "success",
    data: {
      message: "Demo request and associated tenant deleted successfully.",
      deletedCompany: demoRequest.companyName,
      deletedEmail: demoRequest.workEmail,
      cascade: summary,
    },
  });
});
