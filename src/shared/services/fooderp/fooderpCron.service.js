import { getIntegrationTaskModel } from "./integrationTask.model.js";
import { resolveProvisioningConfig } from "../provisioning/provisioningConfig.js";
import {
  provisionFoodERPTenant,
  provisionFoodERPUser,
  updateFoodERPRole,
  deprovisionFoodERPTenant,
  deprovisionFoodERPUser,
} from "./fooderpProvisioning.service.js";

export const startFoodERPIntegrationCron = () => {
  setInterval(async () => {
    try {
      const IntegrationTask = getIntegrationTaskModel();
      const tasks = await IntegrationTask.find({
        status: { $ne: "COMPLETED" },
        nextRetryAt: { $lte: new Date() },
        retries: { $lt: 5 },
      });

      for (const task of tasks) {
        let success = false;
        let lastErr = null;
        // Legacy tasks without provider/environment default strictly to FOODERP:QA.
        const provider = task.provider || "FOODERP";
        const environment = task.environment || "QA";

        try {
          const target = resolveProvisioningConfig(provider, environment);

          if (task.type === "PROVISION_TENANT") {
            success = await provisionFoodERPTenant(
              task.payload.tenantId,
              task.payload.storeName,
              task.payload.email,
              true,
              target
            );
          } else if (task.type === "PROVISION_USER") {
            const res = await provisionFoodERPUser(
              task.payload.email,
              task.payload.name,
              task.payload.tenantId,
              task.payload.msaasRole,
              true,
              target
            );
            success = Boolean(res);
          } else if (task.type === "UPDATE_ROLE") {
            success = await updateFoodERPRole(
              task.payload.tenantId,
              task.payload.userId,
              task.payload.msaasRole,
              true
            );
          } else if (task.type === "DEPROVISION_TENANT") {
            success = await deprovisionFoodERPTenant(task.payload.tenantId, true, target);
          } else if (task.type === "DEPROVISION_USER") {
            success = await deprovisionFoodERPUser(
              task.payload.tenantId,
              task.payload.userId,
              task.payload.email || null,
              true,
              target
            );
          }
        } catch (e) {
          success = false;
          lastErr = e.message;
        }

        if (success) {
          task.status = "COMPLETED";
          task.lastError = null;
        } else {
          task.retries += 1;
          task.status = "FAILED";
          if (lastErr) task.lastError = lastErr;
          task.nextRetryAt = new Date(
            Date.now() + Math.pow(2, task.retries) * 60000
          );
        }
        await task.save();
      }
    } catch (e) {
      console.error("[CRON] FoodERP retry cron error:", e.message);
    }
  }, 5 * 60 * 1000);
};
