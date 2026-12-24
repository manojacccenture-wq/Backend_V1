import { getTenantModel } from "../models/tenant.model.js";

export const getTenants = async ({
  page = 1,
  limit = 10,
  search = "",
  dataMode,
  sortBy = "createdAt",
  isActive,
  order,
}) => {
  const Tenant = getTenantModel();

  const skip = (page - 1) * limit;

  // Build match query (never classify subscription origin by name)
  const query = {};

  if (search) {
    query.name = { $regex: search, $options: "i" };
  }

  if (dataMode) {
    query.dataMode = dataMode;
  }

  if (typeof isActive !== "undefined") {
    query.isActive = isActive === "true" || isActive === true;
  }

  const allowedSortFields = new Set(["name", "dataMode", "isActive", "createdAt", "_id"]);
  const safeSortBy = allowedSortFields.has(sortBy) ? sortBy : "_id";
  const sort = {
    [safeSortBy]: order === "asc" ? 1 : -1,
  };

  const [tenants, total] = await Promise.all([
    Tenant.aggregate([
      { $match: query },
      { $sort: sort },
      { $skip: skip },
      { $limit: limit },
      {
        $lookup: {
          from: "tenantsubscriptions",
          localField: "_id",
          foreignField: "tenantId",
          as: "subscription",
        },
      },
      { $unwind: { path: "$subscription", preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: "plans",
          localField: "subscription.planId",
          foreignField: "_id",
          as: "plan",
        },
      },
      { $unwind: { path: "$plan", preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: "memberships",
          let: { tid: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$tenantId", "$$tid"] },
                    { $eq: ["$isActive", true] },
                  ],
                },
              },
            },
            { $count: "count" },
          ],
          as: "memberCount",
        },
      },
      {
        $project: {
          name: 1,
          dataMode: 1,
          dbName: 1,
          isActive: 1,
          createdAt: 1,
          subscriptionSource: { $ifNull: ["$subscription.subscriptionSource", null] },
          sourceModel: { $ifNull: ["$subscription.sourceModel", null] },
          sourceId: { $ifNull: ["$subscription.sourceId", null] },
          subscriptionStatus: { $ifNull: ["$subscription.status", null] },
          trialEndsAt: { $ifNull: ["$subscription.trialEndsAt", null] },
          endDate: { $ifNull: ["$subscription.endDate", null] },
          planName: { $ifNull: ["$plan.name", null] },
          planCode: { $ifNull: ["$plan.code", null] },
          activeUsers: {
            $ifNull: [{ $arrayElemAt: ["$memberCount.count", 0] }, 0],
          },
        },
      },
    ]),
    Tenant.countDocuments(query),
  ]);

  return {
    data: tenants,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  };
};
