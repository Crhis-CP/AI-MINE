import type { FastifyInstance } from "fastify";
import { AdminSiteInformation, routes as adminRoutes } from "@amp/contracts/http/private";
import { routes, SiteInformation } from "@amp/contracts/http/public";
import { adminHandler } from "@amp/backend/admin/http";
import { loadSiteInformation, readManagedSiteInformation, saveSiteInformation } from "@amp/backend/publication/site-information";
import { protectedSiteInformation } from "@amp/backend/site/protected-information";
import { sendJsonWithEtag, sendProblem } from "../http/respond.ts";
export function registerSiteInformation(app: FastifyInstance) {
  app.get(routes.siteInformation.url, routes.siteInformation, async (req, reply) => {
    try {
      return sendJsonWithEtag(req, reply, SiteInformation.parse(await loadSiteInformation()), {
        etagPrefix: "site-information",
        cacheControl: "public, max-age=0, must-revalidate",
      });
    } catch {
      return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "网站资料暂时不可用，请稍后重试。" });
    }
  });
}

export function registerAdminSiteInformation(app: FastifyInstance) {
  app.get(
    adminRoutes.adminSiteInformation.url,
    adminRoutes.adminSiteInformation,
    adminHandler(async (req, reply, principal) => {
      try {
        return AdminSiteInformation.parse({ information: await readManagedSiteInformation(principal), protected: protectedSiteInformation() });
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode === 403) throw error;
        return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "网站资料暂时无法读取，请稍后重试。" });
      }
    }),
  );
  app.put(
    adminRoutes.saveSiteInformation.url,
    adminRoutes.saveSiteInformation,
    adminHandler(async (req, _reply, principal) =>
      SiteInformation.parse(await saveSiteInformation(principal, req.body, String(req.headers["idempotency-key"] ?? ""))),
    ),
  );
}
