import type { FastifyInstance } from "fastify";
import { routes } from "@amp/contracts/http/private";
import { adminHandler } from "@amp/backend/admin/http";
import { sendProblem } from "@amp/backend/http";
import { opsOverview } from "@amp/backend/admin/overview";

/** 运维总览 (TASK-0775): any signed-in operator (owner or admin) may read it; it holds counts and plain words only. */
export function registerOpsOverview(app: FastifyInstance) {
  app.get(
    routes.adminOpsOverview.url,
    routes.adminOpsOverview,
    adminHandler(async (req, reply) => {
      try {
        return await opsOverview();
      } catch (error) {
        req.log.error({ err: error }, "ops overview failed");
        return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "运维总览暂时无法读取，请稍后重试。", retryAfter: 30 });
      }
    }),
  );
}
