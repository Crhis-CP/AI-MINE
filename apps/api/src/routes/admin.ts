// /api/admin/*: queries are GET, creation POST, edits PATCH, business commands POST.
// Every route goes through adminHandler (session + CSRF); manual changes are audited in the modules.
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { actorOf, requireOwner, requireCapability, readOwnerAudit } from "@amp/backend/admin/auth";

import { registerSelectionCalibration } from "./selection-calibration.ts";
import { withSelectionTool, importSelectBenchRun, listSelectBenchRuns, selectBenchRun } from "@amp/backend/admin/selectbench";
import {
  modelsOverview,
  switchModel,
  listModelConnections,
  createModelConnection,
  updateModelConnection,
  disableModelConnection,
  requestModelConnectionProbe,
  readModelConnectionProbe,
  assignRegisteredModel,
  queueModelConnectionProbe,
  type ModelRegistryGuards,
} from "@amp/backend/admin/models";

import {
  previewWithdrawal,
  actWithdrawal,
  contentChain,
  previewPublicationDateCorrection,
  correctPublicationDate,
  detachFromFact,
  mergeStories,
  overrideFields,
  rerun,
  searchContent,
  setSeoIndexed,
  setVisibility,
  undoStoryMergeAsAdmin,
} from "@amp/backend/admin/content";
import { banFeedbackEmail, banSource, eraseFeedback, feedbackScreenshot, listFeedback, unbanSource, updateFeedback } from "@amp/backend/admin/feedback";
import { releaseReceipt, resolveDelivery, runsOverview } from "@amp/backend/admin/runs";
import {
  routes as contracts,
  AdminNavigationCounts,
  ReceiptReconciliationResponse,
  ReceiptReleaseResponse,
  SourceRecord,
  SourceCreateRequest,
  SourceCreateResponse,
  SourceDetailResponse,
  SourceArchiveRequest,
  SourceArchiveResponse,
  WithdrawalPreviewRequest,
  WithdrawalPreviewResponse,
  WithdrawalActionRequest,
  WithdrawalActionResponse,
  AutoUpdateActionRequest,
  AutoUpdateActionResponse,
  AutoUpdateResponse,
  LaneControlActionRequest,
  LaneControlsResponse,
  MonthlyUsageList,
  MonthlyUsageEntry,
  UsageMonth,
} from "@amp/contracts/http/private";
import {
  listBudgets,
  listTargets,
  setTargetEnabled,
  listTargetScopes,
  setTargetScope,
  updateBudget,
  listLaneControls,
  changeOwnerLaneControls,
  monthlyUsageReports,
} from "@amp/backend/admin/settings";
import { changeAutoUpdate, readAutoUpdate } from "@amp/backend/operations/lane-controls";
import {
  archiveSource,
  createSource,
  fetchNow,
  listSources,
  requestSourcePreview,
  sourcePreviewState,
  sourceDetail,
  updateSource,
} from "@amp/backend/admin/sources";
import { sql } from "@amp/backend/db";
import { serverModules } from "@amp/backend/modules";
import { sendProblem } from "../http/respond.ts";
import { adminHandler } from "./admin-auth.ts";
import { managedReports, requestManagedReport } from "@amp/backend/reports/compose";

const AuditQuery = z.object({ subject: z.string().optional(), action: z.string().optional(), page: z.coerce.number().int().positive().default(1) });

type Q = Record<string, string | undefined>;
const q = (req: FastifyRequest) => req.query as Q;
const body = <T = Record<string, unknown>>(req: FastifyRequest) => (req.body ?? {}) as T;
const param = (req: FastifyRequest, name: string) => (req.params as Record<string, string>)[name]!;
/** The request id of a repeat-safe command. A missing header is a bad request, never the text "undefined" shared by every such call. */
function requestKey(req: FastifyRequest) {
  const key = req.headers["idempotency-key"];
  if (typeof key !== "string" || !/^[\w-]{8,80}$/.test(key)) throw Object.assign(new Error("请刷新页面后重新提交。"), { statusCode: 400 });
  return key;
}
const notFound = (req: FastifyRequest, reply: FastifyReply) => sendProblem(req, reply, { status: 404, code: "not_found", detail: "Not found." });
const orNotFound = <T>(req: FastifyRequest, reply: FastifyReply, value: T | null) => (value === null || value === undefined ? notFound(req, reply) : value);
const page = (req: FastifyRequest) => Math.max(1, Number(q(req).page) || 1);

const modelGuards: ModelRegistryGuards = {
  manage: (principal, db) => requireCapability(principal, "models.manage", db),
  owner: (principal, db) => requireOwner(principal, db),
};

export function registerAdmin(app: FastifyInstance) {
  registerSelectionCalibration(app);
  app.get(
    contracts.adminReports.url,
    contracts.adminReports,
    adminHandler(async (req, _reply, admin) => managedReports(req.query, admin)),
  );
  app.post(
    contracts.reconcileNewsReport.url,
    contracts.reconcileNewsReport,
    adminHandler(async (req, reply, admin) =>
      orNotFound(req, reply, await requestManagedReport(req.params, req.body, admin, String(req.headers["idempotency-key"] ?? ""))),
    ),
  );
  app.get(
    contracts.modelRegistry.url,
    contracts.modelRegistry,
    adminHandler(async (_req, _reply, admin) => listModelConnections(admin, modelGuards)),
  );
  app.post(
    contracts.createModelConnection.url,
    contracts.createModelConnection,
    adminHandler(async (req, _reply, admin) => createModelConnection(req.body, admin, modelGuards)),
  );
  app.put(
    contracts.updateModelConnection.url,
    contracts.updateModelConnection,
    adminHandler(async (req, _reply, admin) => updateModelConnection(param(req, "id"), req.body, admin, modelGuards)),
  );
  app.post(
    contracts.disableModelConnection.url,
    contracts.disableModelConnection,
    adminHandler(async (req, _reply, admin) => disableModelConnection(param(req, "id"), req.body, admin, modelGuards)),
  );
  app.post(
    contracts.probeModelConnection.url,
    contracts.probeModelConnection,
    adminHandler(async (req, _reply, admin) => {
      const test = await requestModelConnectionProbe(param(req, "id"), req.body, admin, modelGuards);
      await queueModelConnectionProbe(test);
      return test;
    }),
  );
  app.get(
    contracts.modelConnectionProbe.url,
    contracts.modelConnectionProbe,
    adminHandler(async (req, _reply, admin) => readModelConnectionProbe(param(req, "id"), admin, modelGuards)),
  );
  app.post(
    contracts.assignRegisteredModel.url,
    contracts.assignRegisteredModel,
    adminHandler(async (req, _reply, admin) => assignRegisteredModel(param(req, "capability"), req.body, admin, modelGuards)),
  );

  app.get(
    contracts.usageMonthlyList.url,
    contracts.usageMonthlyList,
    adminHandler(async (req, reply) => {
      try {
        return MonthlyUsageList.parse({ items: await monthlyUsageReports() });
      } catch {
        return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "月度用量历史暂时无法读取" });
      }
    }),
  );
  app.get(
    contracts.usageMonthlyDetail.url,
    contracts.usageMonthlyDetail,
    adminHandler(async (req, reply) => {
      const month = UsageMonth.safeParse(param(req, "month"));
      if (!month.success) return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: "请使用有效的年月" });
      try {
        const result = (await monthlyUsageReports(month.data))[0];
        return result ? MonthlyUsageEntry.parse(result) : notFound(req, reply);
      } catch {
        return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "月度用量报告暂时无法读取" });
      }
    }),
  );
  app.get(
    contracts.laneControls.url,
    contracts.laneControls,
    adminHandler(async (req, reply) => {
      try {
        return LaneControlsResponse.parse(await listLaneControls());
      } catch {
        return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "运行控制状态暂时不可用" });
      }
    }),
  );
  app.post(
    contracts.laneControlAction.url,
    {
      ...contracts.laneControlAction,
      errorHandler(error, req, reply) {
        if (error.statusCode === 400) return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: "请核对暂停范围、原因、期限与当前版本" });
        req.log.error({ err: error }, "runtime control action failed");
        return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "运行控制暂时不可用，请稍后再试" });
      },
    },
    adminHandler(async (req, reply, admin) => {
      const parsed = LaneControlActionRequest.safeParse(req.body);
      if (!parsed.success) return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: "请核对暂停范围、原因、期限与当前版本" });
      return LaneControlsResponse.parse(await changeOwnerLaneControls(parsed.data, actorOf(admin), (tx) => requireOwner(admin, tx)));
    }),
  );
  const autoUpdateUnavailable = { status: 503, code: "temporarily_unavailable", detail: "自动更新的状态暂时读不到，请稍后再试" } as const;
  const autoUpdateReason = { status: 400, code: "invalid_request", detail: "请写原因，最多 500 个字" } as const;
  app.get(
    contracts.autoUpdate.url,
    contracts.autoUpdate,
    adminHandler(async (req, reply) => {
      try {
        return AutoUpdateResponse.parse({ update: await readAutoUpdate() });
      } catch {
        return sendProblem(req, reply, autoUpdateUnavailable);
      }
    }),
  );
  app.post(
    contracts.autoUpdateAction.url,
    {
      ...contracts.autoUpdateAction,
      errorHandler(error, req, reply) {
        if (error.statusCode === 400) return sendProblem(req, reply, autoUpdateReason);
        req.log.error({ err: error }, "auto-update action failed");
        return sendProblem(req, reply, { ...autoUpdateUnavailable, detail: "这次操作没有成功，请刷新后再试" });
      },
    },
    adminHandler(async (req, reply, admin) => {
      const parsed = AutoUpdateActionRequest.safeParse(req.body);
      if (!parsed.success) return sendProblem(req, reply, autoUpdateReason);
      return AutoUpdateActionResponse.parse(await changeAutoUpdate(parsed.data, actorOf(admin), (tx) => requireOwner(admin, tx)));
    }),
  );
  // Sources (F18)
  app.get(
    "/api/admin/sources",
    adminHandler(async (req) => {
      const f = q(req);
      return listSources({
        q: f.q,
        kind: f.kind,
        health: f.health,
        mode: f.mode,
        enabled: f.enabled as "true" | "false" | undefined,
        archived: f.archived as "true" | "false" | undefined,
        page: page(req),
      });
    }),
  );
  app.post(
    contracts.createSource.url,
    { schema: { operationId: contracts.createSource.schema.operationId, response: contracts.createSource.schema.response } },
    adminHandler(async (req, reply, admin) => {
      await requireOwner(admin);
      const parsed = SourceCreateRequest.safeParse(body(req));
      if (!parsed.success) return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: "请填写有效的信源、许可范围和附件许可。" });
      const result = await createSource(parsed.data, actorOf(admin), { principal: admin });
      return SourceCreateResponse.parse(JSON.parse(JSON.stringify(result.created ? { ...result, source: sourceWire(result.source) } : result)));
    }),
  );
  app.post(
    "/api/admin/sources/preview",
    adminHandler(async (req, _reply, admin) => {
      await requireOwner(admin);
      const input = body<{ id: string; config?: Record<string, unknown> }>(req);
      return requestSourcePreview(input.id, input, actorOf(admin), { principal: admin });
    }),
  );
  app.post(
    contracts.archiveSource.url,
    { schema: { operationId: contracts.archiveSource.schema.operationId, response: contracts.archiveSource.schema.response } },
    adminHandler(async (req, reply, admin) => {
      await requireOwner(admin);
      const input = SourceArchiveRequest.safeParse(body(req));
      if (!input.success) return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: "请核对信源版本、归档原因和归档确认。" });
      const source = await archiveSource(param(req, "id"), input.data, actorOf(admin), admin);
      return source === null ? notFound(req, reply) : SourceArchiveResponse.parse(JSON.parse(JSON.stringify({ source: sourceWire(source.source) })));
    }),
  );
  app.get(
    contracts.sourceDetail.url,
    { schema: contracts.sourceDetail.schema },
    adminHandler(async (req, reply) => {
      const result = await sourceDetail(param(req, "id"));
      return orNotFound(
        req,
        reply,
        result === null ? null : SourceDetailResponse.parse(JSON.parse(JSON.stringify({ ...result, source: sourceWire(result.source) }))),
      );
    }),
  );
  app.patch(
    "/api/admin/sources/:id",
    adminHandler(async (req, reply, admin) => {
      await requireOwner(admin);
      const b = body<{ patch: unknown; version: string; reason?: string }>(req);
      return orNotFound(req, reply, await updateSource(param(req, "id"), b, actorOf(admin), admin));
    }),
  );
  app.get(
    "/api/admin/sources/:id/preview",
    adminHandler(async (req) => sourcePreviewState(param(req, "id"))),
  );
  app.post(
    "/api/admin/sources/:id/preview",
    adminHandler(async (req, _reply, admin) => {
      await requireOwner(admin);
      return requestSourcePreview(param(req, "id"), body(req) as never, actorOf(admin), { principal: admin });
    }),
  );
  app.post(
    "/api/admin/sources/:id/fetch",
    adminHandler(async (req, reply, admin) => {
      await requireOwner(admin);
      return orNotFound(req, reply, await fetchNow(param(req, "id"), actorOf(admin), admin));
    }),
  );

  app.post(
    contracts.previewWithdrawal.url,
    { schema: { operationId: contracts.previewWithdrawal.schema.operationId, response: contracts.previewWithdrawal.schema.response } },
    adminHandler(async (req, reply) => {
      const input = WithdrawalPreviewRequest.safeParse(body(req));
      if (!input.success) return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: "请核对下架对象、业务线及刊期。" });
      return WithdrawalPreviewResponse.parse(await previewWithdrawal(input.data.target));
    }),
  );
  app.post(
    contracts.actWithdrawal.url,
    { schema: { operationId: contracts.actWithdrawal.schema.operationId, response: contracts.actWithdrawal.schema.response } },
    adminHandler(async (req, reply, admin) => {
      const input = WithdrawalActionRequest.safeParse(body(req));
      if (!input.success) return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: "请核对影响范围、操作原因和要恢复的下架记录。" });
      return WithdrawalActionResponse.parse(await actWithdrawal(input.data, actorOf(admin)));
    }),
  );

  // Content and events (F19)
  app.get(
    "/api/admin/content",
    adminHandler(async (req) => ({ rows: await searchContent(q(req).q ?? "") })),
  );
  app.get(
    "/api/admin/content/:id",
    adminHandler(async (req, reply) => orNotFound(req, reply, await contentChain(param(req, "id")))),
  );
  app.post(
    "/api/admin/content/:id/visibility",
    adminHandler(async (req, _reply, admin) => setVisibility(param(req, "id"), body(req) as never, actorOf(admin))),
  );
  app.post(
    "/api/admin/content/:id/seo",
    adminHandler(async (req, reply, admin) => orNotFound(req, reply, await setSeoIndexed(param(req, "id"), body(req) as never, actorOf(admin)))),
  );
  app.post(
    "/api/admin/content/:id/override",
    adminHandler(async (req, _reply, admin) => overrideFields(param(req, "id"), body(req) as never, actorOf(admin))),
  );
  app.post(
    contracts.adminContentRerun.url,
    { schema: contracts.adminContentRerun.schema },
    adminHandler(async (req, reply, admin) => {
      const input = contracts.adminContentRerun.schema.body.parse(req.body);
      return orNotFound(req, reply, await rerun(param(req, "id"), input.step, requestKey(req), actorOf(admin), input));
    }),
  );
  app.post(
    contracts.adminDatePreview.url,
    { schema: contracts.adminDatePreview.schema },
    adminHandler(async (req, reply) => orNotFound(req, reply, await previewPublicationDateCorrection(param(req, "id"), req.body))),
  );
  app.post(
    contracts.adminDateCorrection.url,
    { schema: contracts.adminDateCorrection.schema },
    adminHandler(async (req, reply, admin) =>
      orNotFound(req, reply, await correctPublicationDate(param(req, "id"), req.body, requestKey(req), actorOf(admin))),
    ),
  );
  app.post(
    "/api/admin/content/:id/detach",
    adminHandler(async (req, _reply, admin) => detachFromFact(param(req, "id"), String(body(req).reason ?? ""), actorOf(admin))),
  );
  app.post(
    "/api/admin/stories/merge",
    adminHandler(async (req, _reply, admin) => {
      const b = body<{ from: number; into: number; reason: string }>(req);
      return mergeStories(Number(b.from), Number(b.into), b.reason, actorOf(admin));
    }),
  );
  app.post(
    "/api/admin/stories/merges/:id/undo",
    adminHandler(async (req, reply, admin) =>
      orNotFound(req, reply, await undoStoryMergeAsAdmin(param(req, "id"), String(body(req).reason ?? ""), actorOf(admin))),
    ),
  );

  // Feedback
  app.get(
    "/api/admin/feedback",
    adminHandler(async (req) => listFeedback({ status: q(req).status, q: q(req).q, page: page(req) })),
  );
  app.patch(
    "/api/admin/feedback/:id",
    adminHandler(async (req, reply, admin) => orNotFound(req, reply, await updateFeedback(Number(param(req, "id")), body(req) as never, actorOf(admin)))),
  );
  app.post(
    "/api/admin/feedback/:id/erase",
    adminHandler(async (req, reply, admin) =>
      orNotFound(req, reply, await eraseFeedback(Number(param(req, "id")), String(body(req).reason ?? ""), actorOf(admin))),
    ),
  );
  app.get(
    "/api/admin/feedback/:id/screenshot",
    adminHandler(async (req, reply) => {
      const file = await feedbackScreenshot(Number(param(req, "id")));
      const data = file ? await readFile(file).catch(() => null) : null;
      if (!data) return notFound(req, reply);
      const ext = file!.split(".").pop();
      return reply.type(ext === "jpeg" || ext === "jpg" ? "image/jpeg" : `image/${ext}`).send(data);
    }),
  );
  app.post(
    contracts.adminFeedbackBan.url,
    { schema: contracts.adminFeedbackBan.schema },
    adminHandler(async (req, reply, admin) => {
      const b = body<{ sourceHash: string; reason: string; expiresAt?: string | null }>(req);
      await banSource(b.sourceHash, b.reason, actorOf(admin), b.expiresAt);
      return reply.code(204).send();
    }),
  );
  app.post(
    contracts.adminFeedbackEmailBan.url,
    { schema: contracts.adminFeedbackEmailBan.schema },
    adminHandler(async (req, reply, admin) =>
      orNotFound(req, reply, await banFeedbackEmail(Number(param(req, "id")), String(body(req).reason ?? ""), actorOf(admin))),
    ),
  );
  app.delete(
    "/api/admin/feedback-bans/:hash",
    adminHandler(async (req, reply, admin) => {
      await unbanSource(param(req, "hash"), actorOf(admin));
      return reply.code(204).send();
    }),
  );

  // Runs (F20)
  app.get(
    contracts.receiptReview.url,
    { schema: contracts.receiptReview.schema },
    adminHandler(async () => ReceiptReconciliationResponse.parse(JSON.parse(JSON.stringify(await runsOverview())))),
  );
  app.post(
    contracts.releaseReceipt.url,
    { schema: { operationId: contracts.releaseReceipt.schema.operationId, response: contracts.releaseReceipt.schema.response } },
    adminHandler(async (req, reply, admin) => {
      const result = await releaseReceipt(Number(param(req, "id")), body(req), actorOf(admin), admin);
      return orNotFound(req, reply, result === null ? null : ReceiptReleaseResponse.parse(result));
    }),
  );
  app.post(
    "/api/admin/deliveries/:id/resolve",
    adminHandler(async (req, reply, admin) => orNotFound(req, reply, await resolveDelivery(Number(param(req, "id")), body(req) as never, actorOf(admin)))),
  );
  app.post(
    "/api/admin/processing/requeue",
    adminHandler(async (req, reply) =>
      sendProblem(req, reply, {
        status: 403,
        code: "forbidden",
        detail: "批量重放不在后台操作范围内。请在具体内容的诊断页核对失败步骤并重试。",
      }),
    ),
  );

  // Settings
  app.get(
    contracts.notifyTargetScopes.url,
    contracts.notifyTargetScopes,
    adminHandler(async () => listTargetScopes()),
  );
  app.put(
    contracts.notifyTargetScopeUpdate.url,
    contracts.notifyTargetScopeUpdate,
    adminHandler(async (req, reply, admin) =>
      orNotFound(req, reply, await setTargetScope(param(req, "key"), req.body, admin, String(req.headers["idempotency-key"] ?? ""))),
    ),
  );
  app.get(
    "/api/admin/settings",
    adminHandler(async () => ({ targets: await listTargets(), budgets: await listBudgets() })),
  );
  app.post(
    "/api/admin/notify-targets/:key",
    adminHandler(async (req, reply, admin) => {
      await requireOwner(admin);
      const b = body<{ enabled: boolean; reason: string }>(req);
      return orNotFound(req, reply, await setTargetEnabled(param(req, "key"), !!b.enabled, b.reason, actorOf(admin), admin));
    }),
  );
  app.put(
    "/api/admin/budgets/:service",
    adminHandler(async (req, _reply, admin) => {
      await requireOwner(admin);
      return updateBudget(param(req, "service"), body(req) as never, actorOf(admin), admin);
    }),
  );

  // Models and evaluation (F20)
  app.get(
    "/api/admin/models",
    adminHandler(async (req) => modelsOverview(Math.min(90, Number(q(req).days) || 7))),
  );
  app.post(
    "/api/admin/models/:capability",
    adminHandler(async (req, _reply, admin) => {
      await requireCapability(admin, "models.manage");
      const b = body<{ model: string | null; reason: string }>(req);
      return switchModel(param(req, "capability"), b.model ?? null, String(b.reason ?? ""), actorOf(admin));
    }),
  );

  // SelectBench
  app.get(
    "/api/admin/selectbench",
    adminHandler(async (_req, _reply, principal) => withSelectionTool(principal, async (tx) => ({ runs: await listSelectBenchRuns(tx) }))),
  );
  app.get(
    "/api/admin/selectbench/:id",
    adminHandler(async (req, reply, principal) =>
      withSelectionTool(principal, async (tx) => {
        const f = q(req);
        return orNotFound(
          req,
          reply,
          await selectBenchRun(param(req, "id"), { model: f.model, outcome: f.outcome, stratum: f.stratum, disagree: f.disagree === "1" }, tx),
        );
      }),
    ),
  );
  app.post(
    "/api/admin/selectbench/import",
    adminHandler(async (req, _reply, admin) => {
      const b = body<{ label: string; report: unknown }>(req);
      return withSelectionTool(admin, (tx) => importSelectBenchRun(b.report, String(b.label || "导入的对比运行"), actorOf(admin), tx));
    }),
  );

  // Attention counts for the navigation.
  app.get(
    "/api/admin/nav-counts",
    adminHandler(async (req, reply) => {
      const [c] = await sql<Record<string, number>[]>`
      SELECT (SELECT count(*)::int FROM feedback WHERE status = 'new') AS feedback,
             (SELECT count(*)::int FROM sources WHERE enabled AND health = 'failing') AS sources,
             (SELECT count(*)::int FROM receipts WHERE status = 'unknown') + (SELECT count(*)::int FROM deliveries WHERE status = 'unknown') AS runs`;
      try {
        const counts = new Map(Object.entries(c!));
        for (const module of serverModules())
          for (const [key, read] of Object.entries(module.admin?.counts ?? {})) {
            if (counts.has(key)) throw Error("Duplicate administrative count");
            counts.set(AdminNavigationCounts.keyType.parse(key), AdminNavigationCounts.valueType.parse(await read()));
          }
        return Object.fromEntries(counts);
      } catch {
        return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "后台统计暂时无法完整读取，请稍后重试。" });
      }
    }),
  );

  // Audit trail
  app.get(
    "/api/admin/audit",
    adminHandler(async (req, reply, admin) => {
      const parsed = AuditQuery.safeParse(req.query);
      if (!parsed.success) return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: "审计筛选必须使用单个文本值和正整数页码。" });
      const f = parsed.data;
      const rows = await readOwnerAudit(admin, f);
      return { page: f.page, rows };
    }),
  );
}

/** Internal storage columns do not become HTTP fields implicitly when another module adds one. */
function sourceWire(source: Record<string, unknown>) {
  return Object.fromEntries(Object.keys(SourceRecord.shape).map((key) => [key, source[key]]));
}
