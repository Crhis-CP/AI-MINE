// Run after `npm run build -w @amp/web`. Real production server/router, synthetic HTTP API only.
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { schemas as privateSchemas } from "@amp/contracts/http/private";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { CATEGORY_KEYS } from "@amp/contracts/taxonomy";
import { releaseBoundCache } from "../app/lib/api.server.ts";
import { webEnvironment } from "../runtime-env.ts";
import { fetchWithHost } from "../http-probe.ts";
import { browserExecutable } from "./browser.ts";
import { v3Origin } from "./v3-proxy.ts";

const PRIVATE_HOST = "private.localhost:8443";
const privateHeaders = { Host: PRIVATE_HOST };
let web: ChildProcess;
let origin: string;
let logs = "";
let deadline: number;
let refreshAt: string;
let metaDelayMs = 0;
let metaCalls = 0;
let metaWithoutFilings = false;
let metaFails = false;
let statsFails = false;
/** What /api/site/content-version answers (TASK-0679 R1); null answers 503. */
let contentVersion: { version: string; withdrawalVersion: string } | null = { version: "1", withdrawalVersion: "1" };
/** Every public API path the web server read for a page (loaders send x-amp-ssr), in order. */
const ssrReads: string[] = [];
// Synthetic, obviously fake numbers: the real ones are deployment settings and never live in the repository.
const FILINGS_FIXTURE = { icp: "京ICP备00000000号-1", publicSecurity: { text: "京公网安备00000000000000号", code: "00000000000000" }, newsLicense: null };
/** The desktop header's main navigation (content sections and the “更多” menu), in document order. */
const siteNav = (html: string) => html.slice(html.indexOf("data-site-nav"), html.indexOf("</nav>", html.indexOf("data-site-nav")));
let privatePageFixtures = false;
let usagePriceJourney: { record: ReturnType<typeof privateSchemas.UsagePriceRecord.parse>; saved: unknown[] } | null = null;
let coverageUnavailable = false;
let groupingView: "pending" | "complete" | "failed" | "legacy" = "pending";
let modelJourney: {
  connection: ReturnType<typeof privateSchemas.ModelConnectionRecord.parse> | null;
  route: string;
  revision: number;
  commands: Array<{ path: string; body: Record<string, unknown> }>;
} | null = null;
let reconciliationUnavailable = false;
let poolMode: "ok" | "busy" | "bad" | "missing" | "empty" = "ok";
let timelineMode: "empty" | "ok" | "bad" | "busy" | "missing" | "invalid" = "empty";
let statsSelected = 0;
const timelineCalls: Array<{ path: string; accept: string | undefined; ssr: string | undefined }> = [];
const timeline = publicSchemas.TimelineResponse.parse(
  JSON.parse(readFileSync(new URL("../../../scripts/verify/tests/fixtures/timeline-response.json", import.meta.url), "utf8")),
);
const poolCalls: Array<{ path: string; accept: string | undefined; ssr: string | undefined }> = [];
/** A detail page that renders (the phone footer test reads it). */
const footerItem = {
  id: "footer-page",
  title: "合成详情页",
  summary: "合成摘要",
  reason: null,
  source: { id: "synthetic", name: "合成来源", kind: "web_list", firstParty: true },
  publishedAt: "2026-10-04T02:00:00Z",
  timelineAt: "2026-10-04T02:00:00Z",
  category: null,
  tags: [],
  score: null,
  selected: false,
  channel: "news",
  revision: 1,
  originalTitle: null,
  links: { original: "https://source.invalid/a/1" },
  discoveredAt: "2026-10-04T02:00:00Z",
  story: null,
  readingMode: "summary-only",
  author: null,
  language: "zh-CN",
  body: null,
  outline: [],
  relatedStories: [],
  indexable: false,
  group: null,
  hasTranslation: false,
  bodyLanguage: "zh",
};
let priceMode: "full" | "stale" | "partial" | "empty" | "error" = "full";
let policyMode: "full" | "empty" | "error" | "withdrawn" | "reading_error" | "revision" = "full";
const policyFixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../tests/fixtures/policy-public/${name}.json`, import.meta.url), "utf8"));
function syntheticPrices() {
  const period = { start: "2026-09-11", end: "2026-09-20", label: "合成报价期" };
  const previous = { start: "2026-07-01", end: "2026-07-31", label: "合成跨期基期" };
  const q = (key: string, source: string, value: string | null, percent: string | null, decimals: number | null = null) => ({
    key,
    source,
    title: `合成报价 ${key} · 最后一段`,
    spec: key === "a" ? "合成规格" : null,
    footnote: key === "a" ? 1 : null,
    value,
    unit: "合成单位",
    currency: "CNY",
    decimals,
    period: value ? period : null,
    change: percent ? { percent, previous: { value: "100.0", period: previous } } : null,
  });
  const data = publicSchemas.MetalPrices.parse({
    generatedAt: "2026-10-06T04:00:00Z",
    intro: "合成价格测试导语",
    sources: [
      ["甲", "日"],
      ["乙", "月"],
    ].map(([key, tag]) => ({
      key,
      name: `合成来源${key}`,
      tag,
      status: "fresh" as const,
      latest: { label: "合成报价期", release: { label: "合成发布", url: "https://source.invalid/release", date: null } },
    })),
    latest: [
      { tag: "日", label: "合成新期", stale: false, extras: [{ metals: ["合成乙"], label: "合成旧期", stale: false }] },
      { tag: "月", label: "合成新期", stale: false, extras: [] },
    ],
    metals: [
      { key: "first", name: "合成甲", quotes: [q("a", "甲", "108770.0", "1.0"), q("b", "乙", "64.599999999999994", "-1.6", 2)] },
      { key: "second", name: "合成乙", quotes: [q("c", "甲", "200.0", "0.0"), q("d", "乙", null, null)] },
    ],
    notes: [
      { ref: 1, text: "合成脚注见{link}。", link: { name: "合成许可", url: "https://source.invalid/license" } },
      { ref: null, text: "合成普通说明", link: null },
    ],
    officialLinks: ["甲", "乙"].map((name, i) => ({ name: `合成官方入口${name}`, note: `合成入口说明${name}`, url: `https://source.invalid/official-${i}` })),
  });
  if (priceMode === "stale") {
    data.sources[0]!.status = "stale";
    data.latest[0]!.stale = true;
    // As the API does it: the stale period is the one the daily quotes carry, which is how a quote is known to be behind.
    data.latest[0]!.label = "合成报价期";
  }
  if (priceMode === "empty" || priceMode === "partial") {
    const stopped = new Set(priceMode === "empty" ? data.sources.map((source) => source.key) : ["乙"]);
    const stoppedTags = new Set(data.sources.filter((source) => stopped.has(source.key)).map((source) => source.tag));
    for (const source of data.sources)
      if (stopped.has(source.key)) {
        source.status = "empty";
        source.latest = null;
      }
    for (const latest of data.latest)
      if (stoppedTags.has(latest.tag)) {
        latest.label = null;
        latest.stale = false;
        latest.extras = [];
      }
    for (const metal of data.metals)
      for (const quote of metal.quotes)
        if (stopped.has(quote.source)) {
          quote.value = null;
          quote.period = null;
          quote.change = null;
        }
  }
  return publicSchemas.MetalPrices.parse(data);
}

const siteInformationFixture = publicSchemas.SiteInformation.parse({
  revision: 1,
  updatedAt: "2026-10-09T00:00:00Z",
  about: "合成网站资料介绍",
  contactEmail: null,
  contactPage: null,
  metalLinks: [{ name: "合成官方入口", url: "https://source.invalid/metals", note: "合成说明" }],
});
const protectedSiteFixture = {
  siteUrl: "https://public.preview.test",
  siteUrlOrigin: "runtime",
  icp: { configured: true, origin: "runtime", footerDisplayed: true, aboutDisplayed: false },
  publicSecurity: { configured: false, origin: "not_recorded", footerDisplayed: false, aboutDisplayed: false },
  newsLicense: { configured: false, origin: "not_recorded", footerDisplayed: false, aboutDisplayed: false },
  newsLicenseValidUntil: null,
  newsLicenseDateState: "not_recorded",
  remainingDays: null,
  warningDays: 60,
  productionFilingConfigured: false,
};

const apiCookies: Array<string | undefined> = [];
const privateCookies: Array<string | undefined> = [];
const privateAgents: Array<string | undefined> = [];
const privateCalls: Array<{ path: string; forwarded: string | undefined }> = [];
const protectedApi = async (req: IncomingMessage, res: ServerResponse) => {
  privateCookies.push(req.headers.cookie);
  privateAgents.push(req.headers["user-agent"]);
  privateCalls.push({ path: req.url!, forwarded: req.headers["x-forwarded-host"] as string | undefined });
  res.setHeader("Content-Type", "application/json");
  if (req.url!.split("?", 1)[0] === "/api/auth/options") return res.end(JSON.stringify({ password: false, feishu: true }));
  if (req.url!.startsWith("/api/admin/echo")) return res.end(JSON.stringify({ target: "private", path: req.url, forwarded: req.headers["x-forwarded-host"] }));
  if (privatePageFixtures) {
    if (usagePriceJourney && req.url === "/api/admin/usage-protection")
      return res.end(
        JSON.stringify({
          can_manage: true,
          as_of: "2026-10-23T00:00:00Z",
          indicators: [],
          configuration: null,
          initial_config: null,
          prices: [usagePriceJourney.record],
          breakers: [],
          events: [],
          missing: [],
          pricing_models: [
            {
              key: "fixture",
              label: "合成计价模型",
              service: "fixture-price",
              model: "price-model",
              configuration_hash: "a".repeat(64),
              vision: false,
              registered: false,
              input_cny_per_million: "2",
              output_cny_per_million: "8",
              basis_url: "https://example.invalid/pricing",
            },
          ],
        }),
      );
    if (usagePriceJourney && req.url === "/api/admin/usage-prices" && req.method === "PUT") {
      const chunks = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = privateSchemas.UsagePriceChange.parse(JSON.parse(Buffer.concat(chunks).toString()));
      assert.equal(body.expected_version, usagePriceJourney.record.version);
      usagePriceJourney.saved.push(body.price);
      usagePriceJourney.record = { ...usagePriceJourney.record, price: body.price, version: body.expected_version + 1 };
      return res.end(JSON.stringify(usagePriceJourney.record));
    }
    if (modelJourney && req.method === "POST" && req.url?.startsWith("/api/admin/model-")) {
      const chunks = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      modelJourney.commands.push({ path: req.url, body });
      if (req.url === "/api/admin/model-connections") {
        const { secret, reason, owner_confirmed, supplier_basis, ...config } = privateSchemas.ModelConnectionCreate.parse(body);
        assert.ok(secret && reason && owner_confirmed && supplier_basis);
        modelJourney.connection = privateSchemas.ModelConnectionRecord.parse({
          ...config,
          id: "90f32e1b-398d-4e10-8ab4-748d770e9a07",
          key: "registered:90f32e1b-398d-4e10-8ab4-748d770e9a07",
          revision: 1,
          enabled: true,
          fingerprint: "synthetic-fingerprint",
          configuration_hash: "a".repeat(64),
          test_status: "untested",
          tested_at: null,
          updated_at: new Date().toISOString(),
        });
        return res.end(JSON.stringify(modelJourney.connection));
      }
      if (req.url.endsWith("/test"))
        return res.end(
          JSON.stringify({
            id: "86c944d5-34d3-4164-9943-fcedf7b20785",
            connection_id: modelJourney.connection!.id,
            revision: 1,
            lane: "news",
            status: "queued",
            detail: null,
            receipt_id: null,
            created_at: new Date().toISOString(),
            finished_at: null,
          }),
        );
      if (req.url === "/api/admin/model-routes/structure") {
        const choice = privateSchemas.ModelRouteChange.parse(body);
        assert.equal(choice.expected_revision, modelJourney.revision);
        modelJourney.route = choice.model;
        modelJourney.revision++;
        return res.end(JSON.stringify({ capability: "structure", model: choice.model, revision: modelJourney.revision, unevaluated: true }));
      }
    }
    if (modelJourney && req.url?.startsWith("/api/admin/model-connection-tests/")) {
      modelJourney.connection!.test_status = "passed";
      modelJourney.connection!.tested_at = new Date().toISOString();
      return res.end(
        JSON.stringify({
          id: "86c944d5-34d3-4164-9943-fcedf7b20785",
          connection_id: modelJourney.connection!.id,
          revision: 1,
          lane: "news",
          status: "passed",
          detail: "连接通过",
          receipt_id: "42",
          created_at: new Date().toISOString(),
          finished_at: new Date().toISOString(),
        }),
      );
    }
    if (req.url === "/api/admin/model-connections")
      return res.end(JSON.stringify({ storage: "ready", connections: modelJourney?.connection ? [modelJourney.connection] : [] }));
    if (req.url === "/api/admin/model-fallbacks") return res.end(JSON.stringify({ routes: [], sources: [] }));
    if (req.url === "/api/admin/selectbench/swipe") return res.end(JSON.stringify(swipeDeckFixture));
    if (req.url === "/api/admin/selectbench/control") return res.end(JSON.stringify({ enabled: false, expiresAt: null, revision: 0 }));
    if (req.url === "/api/admin/selectbench/prefilter-audit")
      return res.end(
        JSON.stringify({
          pools: { discarded: 2, kept: 1, unknown: 0 },
          excluded: 1,
          batchSize: 20,
          draw: null,
        }),
      );
    if (req.url === "/api/admin/selectbench/standards") {
      const hash = "ab".repeat(32);
      return res.end(
        JSON.stringify({
          tool: { enabled: false, expiresAt: null, revision: 0 },
          current: {
            standardVersion: "selection-score@09b414c0c5",
            contentHash: hash,
            prefilterVersion: "prefilter@synthetic",
            thresholdVersion: hash,
            // Not the real numbers: the page must show what it is served, never figures of its own.
            thresholds: { T1: 61, T1_5: 63, T2: 67 },
            text: "合成评分标准",
            prefilterText: "合成预筛",
            deploymentConfirmedVersion: null,
            configuredForCurrent: false,
            effectiveAt: null,
            model: { model: "synthetic", configurationHash: null, state: "unknown", reason: null },
          },
          submission: null,
          reviewStatus: "draft",
          records: [],
          calibrations: [],
          checks: { ownerStandardReview: false, ownerHoldout: false, versionsMatch: false, ready: false },
          missing: [],
        }),
      );
    }
    if (req.url === "/api/admin/accounts")
      return res.end(
        JSON.stringify({
          limit: 10,
          accounts: [
            {
              id: 1,
              login_name: "synthetic-owner",
              display_name: "合成管理员",
              role: "owner",
              active: true,
              models_manage: true,
              must_change_password: false,
              revision: 1,
              managed: true,
              last_login_at: null,
            },
          ],
        }),
      );
    if (req.url === "/api/admin/site") return res.end(JSON.stringify({ information: siteInformationFixture, protected: protectedSiteFixture }));
    if (req.url === "/api/admin/visits") return res.end(JSON.stringify(visitOverviewFixture));
    if (req.url === "/api/admin/policies")
      return res.end(
        JSON.stringify({
          total: 2,
          items: [
            {
              id: "pol-fixture-a",
              title: "合成矿业法修正案",
              original_title: "Ley sintética de minería",
              withdrawn: false,
              publishing_paused: true,
              automatic_excluded: false,
              first_public_at: "2026-11-01T00:00:00.000Z",
              updated_at: "2026-11-10T00:00:00.000Z",
            },
            {
              id: "pol-fixture-b",
              title: "合成环保条例",
              original_title: "合成环保条例",
              withdrawn: true,
              publishing_paused: false,
              automatic_excluded: false,
              first_public_at: null,
              updated_at: "2026-11-09T00:00:00.000Z",
            },
          ],
        }),
      );
    if (req.url === "/api/admin/content/grouping-fixture") {
      const at = "2026-10-15T08:00:00Z";
      return res.end(
        JSON.stringify({
          article: {
            id: "grouping-fixture",
            source_id: "source",
            source_name: "合成来源",
            source_kind: "rss",
            tier: "T1",
            participation_mode: "editorial",
            lane: "news",
            url: "https://example.invalid/original",
            title: "合成归组诊断",
            revision: 2,
            body_status: "ok",
            body_chars: 30,
            processing_state: "analyzed",
            grouped_at: at,
            discovered_at: at,
            timeline_at: at,
          },
          grouping:
            groupingView === "legacy"
              ? undefined
              : {
                  materialRevision: 2,
                  inputRevision: groupingView === "pending" ? null : 2,
                  status: groupingView,
                  selectionCandidate: true,
                  addsValue: groupingView === "complete" ? false : null,
                  reason: groupingView === "complete" ? "已报道相同事实，无新增信息" : null,
                  receiptId: null,
                  error: groupingView === "failed" ? "归组答案缺少一个候选，等待修复后重试" : null,
                },
          discoveries: [],
          revisions: [],
          analyses: [{ id: 1, input_revision: 2, relevance: "pass", score: 88, selected: true, receipts: [], created_at: at }],
          publication: null,
          override: null,
          ledger: [],
          membership: [{ fact_id: 1, fact_title: "已有人工归属", role: "report", manual: true, needs_review: true }],
          decisions: [],
          deliveries: [],
          history: [],
          manualRevisions: [],
        }),
      );
    }
    if (req.url?.startsWith("/api/admin/source-targets?"))
      return res.end(
        JSON.stringify({
          page: 1,
          page_size: 50,
          total: 0,
          total_targets: 2,
          total_original_records: 3,
          counts: { unmatched: 1, configured: 1, observed: 0, needs_address: 0 },
          countries: [{ id: "CN", name: "中国" }],
          coverage: [],
          items: [],
          as_of: "2026-10-16T08:00:00Z",
          limitations: [],
        }),
      );
    if (req.url === "/api/admin/source-coverage") {
      if (coverageUnavailable) {
        res.statusCode = 503;
        return res.end(JSON.stringify({ code: "temporarily_unavailable" }));
      }
      return res.end(
        JSON.stringify({
          asOf: "2026-10-16T08:00:00Z",
          matrices: [
            {
              id: "news",
              title: "矿业资讯覆盖",
              explanation: "合成目录与实际采集分开",
              rows: [{ id: "copper", label: "铜" }],
              columns: [{ id: "official", label: "官方" }],
              cells: [{ row: "copper", column: "official", entries: [], configured: 0, observed: 0 }],
            },
          ],
          supplemental: [],
          limitations: [],
        }),
      );
    }
    if (req.url === "/api/admin/me") return res.end(JSON.stringify({ name: "合成管理员", csrf: "test-csrf", dev: false, owner: true, modelsManage: true }));
    if (req.url === "/api/admin/nav-counts") return res.end(JSON.stringify({ sources: 2, feedback: 1, runs: 0 }));
    if (req.url?.startsWith("/api/admin/models?"))
      return res.end(
        JSON.stringify({
          days: Number(new URL(req.url, "http://fixture").searchParams.get("days") || 7),
          capabilities: modelJourney
            ? [
                {
                  key: "structure",
                  label: "整理文章结构",
                  env: "STRUCTURE_MODEL",
                  defaultModel: "default",
                  vision: false,
                  routeRevision: modelJourney.revision,
                  unevaluated: modelJourney.route !== "default",
                  current: { model: modelJourney.route, source: modelJourney.route === "default" ? "default" : "admin" },
                  usage: [],
                },
              ]
            : [],
          choices: [],
          history: [],
          benches: [{ id: "old-bench", label: "旧对比记录" }],
        }),
      );
    if (req.url === "/api/admin/settings") return res.end(JSON.stringify({ targets: [], budgets: [] }));
    if (req.url?.startsWith("/api/admin/audit")) return res.end(JSON.stringify({ page: 1, rows: [] }));
    if (req.url === "/api/admin/runs") {
      if (reconciliationUnavailable) {
        res.statusCode = 503;
        return res.end(JSON.stringify({ detail: "synthetic unavailable" }));
      }
      return res.end(
        JSON.stringify({
          checkedAt: "2026-10-15T00:00:00Z",
          processes: [
            {
              role: "worker",
              pid: 1,
              host: "fixture-host",
              release: "fixture",
              startedAt: "2026-10-15T00:00:00Z",
              at: "2026-10-15T00:00:00Z",
              alive: true,
              private: "NEVER_SERIALIZE_PROCESS",
            },
          ],
          queues: [{ name: "content.analyze", state: "created", n: 2, oldest: "2026-10-15T00:00:00Z", private: "NEVER_SERIALIZE_QUEUE" }],
          timeline: [],
          jobs: [],
          failedJobs: [],
          lagging: [],
          errors: [],
          ingest: [],
          retrying: { count: 0, next: null },
          receipts: {
            counts: { unknown: 1 },
            issues: [
              {
                id: 701,
                status: "unknown",
                service: "fixture",
                model: "demo",
                purpose: "score_article",
                subject: "article:synthetic@1",
                error: "结果待核实",
                attempts: 1,
                updated_at: "2026-10-04T00:00:00.000Z",
                version: `rv1:${"1".repeat(64)}`,
                request: "NEVER_SERIALIZE_RECEIPT",
              },
            ],
          },
          deliveries: [
            {
              id: 702,
              target_key: "合成通知目的地",
              status: "unknown",
              subject_kind: "selected",
              subject_id: "test-material",
              updated_at: "2026-10-04T00:00:00Z",
              response: "合成投递结果未知",
              attempts: 1,
              created_at: "2026-10-04T00:00:00Z",
              private: "NEVER_SERIALIZE_DELIVERY",
            },
          ],
        }),
      );
    }
  }
  res.statusCode = 401;
  res.end(JSON.stringify({ code: "unauthorized" }));
};
const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://api.local");
  if (/^\/api\/(?:admin|auth)(?:\/|$)/.test(url.pathname)) return protectedApi(req, res);
  apiCookies.push(req.headers.cookie);
  if (req.headers["x-amp-ssr"] === "1") ssrReads.push(url.pathname);
  res.setHeader("Content-Type", "application/json");
  if (url.pathname === "/api/site/content-version") {
    res.setHeader("Cache-Control", "no-store");
    if (!contentVersion) {
      res.statusCode = 503;
      return res.end(JSON.stringify({ code: "temporarily_unavailable" }));
    }
    return res.end(JSON.stringify(contentVersion));
  }
  if (url.pathname === "/api/site/policy-threads/thread-fixture") {
    return res.end(
      JSON.stringify(
        publicSchemas.PolicyThread.parse({ id: "thread-fixture", title: "合成政策脉络", summary: null, jurisdictions: [], stages: [], policies: [] }),
      ),
    );
  }
  if (url.pathname.startsWith("/api/site/policies")) {
    const send = (body: unknown, status = 200) => {
      res.statusCode = status;
      return res.end(JSON.stringify(body));
    };
    if (policyMode === "error") return send({ code: "temporarily_unavailable" }, 503);
    if (url.pathname.endsWith("/scope")) return send(policyFixture("scope"));
    if (url.pathname === "/api/site/policies/reports") return send(policyFixture("report-list"));
    if (url.pathname === "/api/site/policies/reports/report-fixture") return send(policyFixture("report"));
    if (url.pathname === "/api/site/policies") {
      const list = policyFixture("list");
      if (policyMode === "empty") {
        list.items = [];
        list.total = 0;
      }
      return send(list);
    }
    if (policyMode === "withdrawn") return send({ code: "not_found" }, 404);
    if (url.pathname.endsWith("/history")) return send(policyFixture("history"));
    if (url.pathname.endsWith("/reading")) {
      if (url.searchParams.get("cursor")?.startsWith("next:") && ["reading_error", "revision"].includes(policyMode))
        return send({ code: "revision_changed" }, policyMode === "revision" ? 409 : 503);
      const page = policyFixture("reading"),
        original = url.searchParams.get("expression_id") === "expression-en";
      if (original) {
        page.expression_id = "expression-en";
        page.document_revision_id = "revision-en";
        page.language = "en";
        page.mode = "original";
        page.blocks[0].text = "Synthetic original clause one";
      }
      const cursor = url.searchParams.get("cursor"),
        binding = `${page.expression_id}:${page.document_revision_id}`;
      if (cursor !== `init:${binding}` && cursor !== `next:${binding}`) return send({ code: "revision_changed" }, 409);
      const next = cursor.startsWith("next:");
      page.blocks = page.blocks.slice(next ? 1 : 0, next ? 2 : 1);
      page.next_cursor = next ? null : `next:${binding}`;
      return send(page);
    }
    const policy = policyFixture(url.pathname.endsWith("/policy-fixture") ? "basic-facts" : "complete");
    if (url.searchParams.get("expression_id") === "expression-en") {
      policy.selected_expression_id = "expression-en";
      policy.reading.expression_id = "expression-en";
      policy.reading.document_revision_id = "revision-en";
      policy.reading.language = "en";
      policy.reading.mode = "original";
    }
    if (policy.reading) policy.reading.next_cursor = `init:${policy.reading.expression_id}:${policy.reading.document_revision_id}`;
    return send(policy);
  }
  if (url.pathname === "/api/site/metal-prices") {
    if (priceMode === "error") {
      res.statusCode = 503;
      return res.end(JSON.stringify({ code: "temporarily_unavailable" }));
    }
    return res.end(JSON.stringify(syntheticPrices()));
  }
  if (url.pathname === "/api/site/information") return res.end(JSON.stringify(siteInformationFixture));
  if (url.pathname === "/api/site/meta") {
    metaCalls++;
    if (metaFails) {
      res.statusCode = 503;
      return res.end(JSON.stringify({ code: "temporarily_unavailable" }));
    }
    const meta = metaWithoutFilings ? { changelogVersion: "2026-09-28T12:00" } : { changelogVersion: "2026-09-28T12:00", filings: FILINGS_FIXTURE };
    const respond = () => res.end(JSON.stringify(meta));
    return metaDelayMs ? setTimeout(respond, metaDelayMs) : respond();
  }
  if (url.pathname === "/api/site/stats") {
    if (statsFails) {
      res.statusCode = 503;
      return res.end(JSON.stringify({ code: "temporarily_unavailable" }));
    }
    return res.end(
      JSON.stringify({
        sources: 0,
        sourceKinds: {},
        heatOnlySources: 0,
        items: statsSelected,
        selected: statsSelected,
        dailies: 0,
        day: { collected: 0, selected: 0 },
      }),
    );
  }
  if (url.pathname === "/api/site/timeline") {
    timelineCalls.push({ path: req.url!, accept: req.headers.accept, ssr: req.headers["x-amp-ssr"] as string | undefined });
    if (["busy", "missing", "invalid"].includes(timelineMode)) {
      res.statusCode = timelineMode === "busy" ? 503 : timelineMode === "missing" ? 404 : 400;
      res.setHeader("Content-Type", "application/problem+json");
      res.setHeader("Retry-After", "17");
      return res.end(JSON.stringify({ code: timelineMode === "invalid" ? "invalid_cursor" : "not_found" }));
    }
    const filters = {
      channel: url.searchParams.get("channel") ?? "all",
      category: url.searchParams.get("category"),
      tag: url.searchParams.get("tag"),
      topic: null,
    };
    res.setHeader("X-Accel-Expires", `@${deadline}`);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=30");
    const cards = timelineMode === "empty" ? [] : timeline.cards;
    return res.end(
      JSON.stringify({
        ...timeline,
        filters,
        cards,
        refreshAt: timelineMode === "bad" ? "invalid-date" : refreshAt,
        hot: null,
        dayCounts: timelineMode === "empty" ? {} : timeline.dayCounts,
      }),
    );
  }
  if (url.pathname === "/api/site/pool") {
    poolCalls.push({ path: req.url!, accept: req.headers.accept, ssr: req.headers["x-amp-ssr"] as string | undefined });
    if (poolMode === "busy" || poolMode === "missing") {
      res.statusCode = poolMode === "busy" ? 503 : 404;
      res.setHeader("Content-Type", "application/problem+json");
      res.setHeader("Retry-After", "17");
      return res.end(JSON.stringify({ code: poolMode === "busy" ? "temporarily_unavailable" : "not_found" }));
    }
    return res.end(
      JSON.stringify({
        filters: { channel: "all", category: null, tag: null, topic: null, q: url.searchParams.get("q"), tab: "time" },
        items: (poolMode === "empty" ? [] : [0]).map(() => ({
          id: "pool-fixture",
          title: "真实列表消费者",
          summary: null,
          reason: null,
          source: { name: "合成来源" },
          publishedAt: null,
          timelineAt: "2026-10-04T00:00:00Z",
          category: null,
          tags: [],
          score: poolMode === "bad" ? "invalid" : null,
          selected: false,
          channel: "news",
        })),
        page: Number(url.searchParams.get("page") || 1),
        pageCount: poolMode === "empty" ? 0 : 3,
        total: poolMode === "empty" ? 0 : 81,
        todayCount: 1,
        freshness: "2026-10-04T00:00:00Z",
        generatedAt: "2026-10-04T00:00:00Z",
      }),
    );
  }
  if (url.pathname === "/api/site/hot") return res.end(JSON.stringify({ entries: [] }));
  if (url.pathname === "/api/site/echo-routing") return res.end(JSON.stringify({ target: "public", path: req.url }));
  if (url.pathname === "/api/site/echo-client") return res.end(JSON.stringify({ forwarded: req.headers["x-forwarded-for"], real: req.headers["x-real-ip"] }));
  if (url.pathname === "/api/site/items/long-lived") return res.end(JSON.stringify({ ...footerItem, id: "long-lived", title: "t" }));
  if (url.pathname === "/api/site/items/footer-page") return res.end(JSON.stringify(footerItem));
  if (url.pathname === "/api/site/stories/merged") {
    // As the API answers a merged story: a 308 to the surviving story's own address (TASK-0714: the web follows it).
    res.statusCode = 308;
    res.setHeader("location", "/api/site/stories/surviving-story");
    return res.end(JSON.stringify({ mergedInto: "surviving-story" }));
  }
  if (url.pathname === "/api/site/stories/surviving-story") return res.end(JSON.stringify({ publicId: "surviving-story", title: "合成事件" }));
  res.statusCode = url.pathname.startsWith("/api/admin/") ? 401 : 404;
  res.end(JSON.stringify({ code: "not_found" }));
});

before(async () => {
  deadline = Math.floor(Date.now() / 1000) + 20;
  refreshAt = new Date((deadline + 5) * 1000).toISOString();
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  web = spawn(process.execPath, [fileURLToPath(new URL("../server.ts", import.meta.url))], {
    env: webEnvironment({
      ...process.env,
      WEB_PORT: "0",
      SITE_URL: process.env.SITE_URL || "http://localhost:3000",
      PRIVATE_HOST: "private.localhost",
      TRUST_PROXY: "false",
      API_BASE_URL: await v3Origin(`http://127.0.0.1:${(api.address() as AddressInfo).port}`),
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`web did not start: ${logs}`)), 15_000);
    web.on("exit", () => {
      clearTimeout(timeout);
      reject(new Error(`web exited: ${logs}`));
    });
    web.stderr!.on("data", (chunk) => {
      logs += String(chunk);
    });
    web.stdout!.on("data", (chunk) => {
      logs += String(chunk);
      const match = logs.match(/"msg":"web started","port":(\d+)/);
      if (match) {
        origin = `http://127.0.0.1:${match[1]}`;
        clearTimeout(timeout);
        resolve();
      }
    });
  });
});

after(async () => {
  if (web && web.exitCode === null) {
    web.kill("SIGTERM");
    await once(web, "exit");
  }
  for (const server of [api]) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("public route subsets produce the same complete navigation data; filters still differ", async () => {
  const answers = await Promise.all(
    ["", "?_routes=root", "?_routes=routes%2Fhome", "?_routes=unknown"].map(async (query) => {
      const res = await fetch(`${origin}/_.data${query}`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("Cache-Control"), "private, no-store");
      assert.equal(res.headers.get("X-Accel-Expires"), "0");
      assert.doesNotMatch(res.headers.get("Cache-Control")!, /stale/);
      const body = await res.text();
      assert.ok(body.includes("public-layout") && body.includes("routes/home"));
      return body;
    }),
  );
  assert.ok(answers.every((body) => body === answers[0]));
  const category = CATEGORY_KEYS.at(-1)!;
  const filtered = await fetch(`${origin}/_.data?category=${category}&_routes=root`);
  const body = await filtered.text();
  assert.ok(body.includes(category));
  assert.notEqual(body, answers[0]);
});

test("old category links (ADR-0031) move to the successor class; company_project stays and filters both", async () => {
  for (const [from, to] of [
    ["/all?category=safety_incident&tag=%E9%93%9C", "/all?category=safety_environment&tag=%E9%93%9C"],
    ["/?category=supply_trade_controls", "/?category=policy_regulation"],
    ["/all?category=esg_community_labor", "/all?category=safety_environment"],
  ] as const) {
    const res = await fetch(origin + from, { redirect: "manual" });
    assert.equal(res.status, 301, from);
    assert.equal(new URL(res.headers.get("location")!, origin).pathname + new URL(res.headers.get("location")!, origin).search, to);
  }
  for (const path of ["/?category=company_project", "/all?category=company_project", "/all?category=events_opinion"])
    assert.equal((await fetch(origin + path, { redirect: "manual" })).status, 200, path);
});

test("a press-time prefetch of an uncached page's data may answer the click; every other read stays uncached", async () => {
  for (const purpose of [{ "Sec-Purpose": "prefetch" }, { Purpose: "prefetch" }, { "X-moz": "prefetch" }] as Array<Record<string, string>>) {
    const prefetched = await fetch(`${origin}/all.data`, { headers: purpose });
    assert.equal(prefetched.status, 200);
    assert.equal(prefetched.headers.get("Cache-Control"), "private, max-age=5", JSON.stringify(purpose));
    assert.equal(prefetched.headers.get("X-Accel-Expires"), "0", "never kept by a shared cache");
    await prefetched.arrayBuffer();
  }
  const read = await fetch(`${origin}/all.data`);
  assert.equal(read.headers.get("Cache-Control"), "private, no-store");
  await read.arrayBuffer();
  // HTML is never prefetched this way: it keeps the reader page rule (TASK-0672), not the press-time one.
  const html = await fetch(`${origin}/all`, { headers: { "Sec-Purpose": "prefetch" } });
  assert.equal(html.headers.get("Cache-Control"), "public, max-age=0, s-maxage=30");
  await html.arrayBuffer();
});

/** Inline scripts a page runs (not JSON-LD data blocks, not scripts with a source file), as CSP hash sources. */
function inlineScriptSources(html: string) {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    .filter(([, attributes]) => !/\bsrc=|type="application\/ld\+json"/.test(attributes!))
    .map(([, , text]) => `'sha256-${createHash("sha256").update(text!, "utf8").digest("base64")}'`);
}

test("INV-34 reader pages allow exactly their inline scripts by hash; private pages authorize only this response's nonce", async () => {
  for (const pathname of ["/", "/all", "/about", "/items/footer-page", "/does-not-exist", "/admin/login"]) {
    const get = (method = "GET") =>
      pathname.startsWith("/admin") ? fetchWithHost(origin + pathname, PRIVATE_HOST, { method }) : fetch(origin + pathname, { method });
    const response = await get();
    assert.equal(response.status, pathname === "/does-not-exist" ? 404 : 200, pathname);
    const policy = response.headers.get("Content-Security-Policy") ?? "";
    const scriptSource = policy.match(/(?:^|; )script-src ([^;]+)/)?.[1] ?? "";
    assert.doesNotMatch(scriptSource, /'unsafe-inline'|'unsafe-eval'/);
    for (const directive of ["object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'"]) assert.ok(policy.includes(directive), pathname);
    const html = await response.text();
    const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].filter((match) => !/type="application\/ld\+json"/.test(match[1]!));
    assert.ok(scripts.length > 0, pathname);
    if (pathname.startsWith("/admin")) {
      const siteOrigin = new URL(process.env.SITE_URL || "http://localhost:3000").origin;
      assert.ok(policy.split("; ").includes(`form-action 'self' ${siteOrigin}`));
      const nonce = scriptSource.match(/'nonce-([^']+)'/)?.[1];
      assert.ok(nonce, pathname);
      assert.equal(Buffer.from(nonce, "base64").byteLength, 16);
      for (const [, attributes] of scripts) assert.equal(attributes!.match(/\bnonce="([^"]+)"/)?.[1], nonce, pathname);
      const next = await get();
      const nextNonce = next.headers.get("Content-Security-Policy")?.match(/'nonce-([^']+)'/)?.[1];
      assert.ok(nextNonce, pathname);
      assert.notEqual(nextNonce, nonce, pathname);
      await next.arrayBuffer();
      const head = await get("HEAD");
      assert.match(head.headers.get("Content-Security-Policy") ?? "", /'nonce-[^']+'/);
      assert.equal(await head.text(), "");
      continue;
    }
    // A reader page may be shared by a cache (TASK-0672): no nonce anywhere, each inline script allowed by its hash,
    // the built files by 'self', and nothing else.
    assert.doesNotMatch(policy, /'nonce-/, pathname);
    assert.doesNotMatch(scriptSource, /'strict-dynamic'/, pathname);
    for (const [, attributes] of scripts) assert.doesNotMatch(attributes!, /\bnonce=/, pathname);
    const expected = new Set(inlineScriptSources(html));
    assert.ok(expected.size > 0, pathname);
    assert.deepEqual(new Set(scriptSource.split(" ").filter((source) => source !== "'self'")), expected, pathname);
    // The same page gets the same policy each time, and HEAD names what GET would.
    const head = await get("HEAD");
    assert.equal(head.headers.get("Content-Security-Policy"), policy, pathname);
    assert.equal(await head.text(), "");
  }
});

test("every public page carries the configured filing numbers in the phone footer; the 更多 page keeps its own", async () => {
  const icp = FILINGS_FIXTURE.icp;
  const phoneFooters = (html: string) => html.match(/<footer[^>]*lg:hidden[^>]*>[\s\S]*?<\/footer>/g) ?? [];
  for (const path of ["/", "/all", "/about", "/items/footer-page"]) {
    const res = await fetch(origin + path);
    assert.equal(res.status, 200, path);
    const footers = phoneFooters(await res.text());
    assert.equal(footers.length, 1, path);
    assert.ok(footers[0]!.includes(icp), path);
  }
  // Error pages are pages too: a missing item and an address no route matches show the reader shell's 404.
  for (const path of ["/items/missing", "/does-not-exist"]) {
    const res = await fetch(origin + path);
    assert.equal(res.status, 404, path);
    assert.match(res.headers.get("Content-Type") ?? "", /text\/html/, path);
    const html = await res.text();
    assert.ok(html.includes("这里没有内容"), path);
    const footers = phoneFooters(html);
    assert.equal(footers.length, 1, path);
    assert.ok(footers[0]!.includes(icp), path);
  }
  const slash = await fetch(`${origin}/more/`, { redirect: "manual" });
  assert.equal(slash.status, 301);
  assert.equal(new URL(slash.headers.get("Location")!, origin).pathname, "/more");
  await slash.text();
  const more = await (await fetch(`${origin}/more`)).text();
  assert.equal(phoneFooters(more).length, 0, "the 更多 page has its own footer instead");
  // Count rendered markup only: the numbers also travel in the layout's hydration data, which is public too.
  const moreMarkup = more.replace(/<script\b[\s\S]*?<\/script>/g, "");
  assert.equal(moreMarkup.split(icp).length - 1, 2, "once in the desktop footer, once in the 更多 page's own footer");
  assert.ok(more.includes(`code=${FILINGS_FIXTURE.publicSecurity.code}`), "the public-security number links to its query page");
  // An API that reports no numbers (unset, or an older release during a rolling update) leaves the footer empty, never invented.
  metaWithoutFilings = true;
  try {
    const home = await fetch(`${origin}/`);
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.equal(phoneFooters(html).length, 0);
    assert.ok(!html.includes(icp) && !html.includes(FILINGS_FIXTURE.publicSecurity.text));
  } finally {
    metaWithoutFilings = false;
  }
});

test("HTML and navigation preserve current reading state; cookies do not personalize public results", async () => {
  const html = await fetch(`${origin}/`);
  assert.equal(html.status, 200);
  // Shared at most until the next release in scope (the timeline's deadline), never past it.
  assertWithinDeadline(html);
  assert.match(await html.text(), /精选/);
  const plain = await fetch(`${origin}/about.data`);
  const signedIn = await fetch(`${origin}/about.data?_routes=root`, { headers: { cookie: "admin_session=private; amp_vid=reader" } });
  assert.equal(plain.headers.get("Cache-Control"), "private, no-store", "editable about material is read fresh on every in-site visit");
  assert.equal(plain.headers.get("X-Accel-Expires"), "0");
  assert.equal(signedIn.headers.get("Set-Cookie"), null);
  assert.equal(await signedIn.text(), await plain.text());
  assert.ok(apiCookies.every((cookie) => !cookie));
});

test("missing routes cannot be hidden by a root-only request; errors and redirects stay uncached", async () => {
  for (const pathname of ["/items/missing.data?_routes=root", "/does-not-exist.data?_routes=root", "/items/missing"]) {
    const res = await fetch(origin + pathname);
    assert.equal(res.status, 404, pathname);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
    assert.equal(res.headers.get("X-Accel-Expires"), "0");
    await res.text();
  }
  for (const [pathname, target] of [
    ["/story/merged.data?_routes=root", "/story/surviving-story"],
    ["/_.data?q=search&_routes=root", "/all?q=search"],
  ]) {
    const res = await fetch(origin + pathname);
    assert.equal(res.status, 202);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
    assert.match(await res.text(), new RegExp(target.replace("?", "\\?")));
  }
});

test("admin data and actions never become public cache entries", async () => {
  const admin = await fetchWithHost(`${origin}/admin/sources.data?_routes=admin-layout`, PRIVATE_HOST);
  assert.equal(admin.status, 202);
  assert.equal(admin.headers.get("Cache-Control"), "private, no-store");
  assert.equal(admin.headers.get("X-Accel-Expires"), "0");
  assert.match(await admin.text(), /admin\/login/);
  const action = await fetch(`${origin}/hot.data`, { method: "POST" });
  assert.equal(action.status, 405);
  assert.equal(action.headers.get("Cache-Control"), "private, no-store");
  assert.equal(action.headers.get("X-Accel-Expires"), "0");
  await action.text();
});

test("an elapsed release deadline cannot be extended by a fresh page/data response", async () => {
  const saved = refreshAt;
  refreshAt = new Date(Date.now() - 1000).toISOString();
  try {
    for (const pathname of ["/", "/_.data?_routes=routes%2Fhome"]) {
      const res = await fetch(origin + pathname);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("Cache-Control"), "private, no-store");
      assert.equal(res.headers.get("X-Accel-Expires"), "0");
      await res.text();
    }
  } finally {
    refreshAt = saved;
  }
  const now = Date.parse("2026-09-28T00:00:00Z");
  const upstream = new Headers({ "X-Accel-Expires": `@${now / 1000 + 7}` });
  const headers = releaseBoundCache(new Date(now + 20_000).toISOString(), 30, now + 2_000, upstream);
  assert.equal(headers["Cache-Control"], "public, max-age=0, s-maxage=5");
  assert.equal(headers["X-Accel-Expires"], upstream.get("X-Accel-Expires"));
});

test("a release deadline bounds the reader page cache; its data and slow sibling loaders stay uncached", async () => {
  const savedDeadline = deadline;
  const savedRefresh = refreshAt;
  try {
    deadline = Math.floor(Date.now() / 1000) + 20;
    refreshAt = new Date((deadline + 5) * 1000).toISOString();
    // The page HTML is shared only until the API's release deadline, with no stale period past it; its data is not.
    const page = await fetch(`${origin}/`);
    assert.match(page.headers.get("Cache-Control")!, /^public, max-age=0, s-maxage=(?:1\d|20)$/);
    assertWithinDeadline(page);
    await page.text();
    const data = await fetch(`${origin}/_.data?_routes=routes%2Fhome`);
    assert.equal(data.headers.get("Cache-Control"), "private, no-store");
    assert.equal(data.headers.get("X-Accel-Expires"), "0");
    await data.text();
    // Upstream grants a positive TTL, but public layout metadata finishes after that release deadline.
    deadline = Math.floor(Date.now() / 1000) + 2;
    refreshAt = new Date((deadline + 5) * 1000).toISOString();
    metaDelayMs = 2300;
    await Promise.all(
      ["/", "/_.data?_routes=routes%2Fhome"].map(async (pathname) => {
        const res = await fetch(origin + pathname);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("Cache-Control"), "private, no-store");
        assert.equal(res.headers.get("X-Accel-Expires"), "0");
        await res.text();
      }),
    );
  } finally {
    deadline = savedDeadline;
    refreshAt = savedRefresh;
    metaDelayMs = 0;
  }
});

test("article navigation cannot be retained by either browsers or the edge after a withdrawal", async () => {
  const res = await fetch(`${origin}/items/long-lived.data`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  assert.equal(res.headers.get("X-Accel-Expires"), "0");
  await res.text();
});

const SHARED_PAGE = "public, max-age=0, s-maxage=30";

/** The home page follows the timeline's release deadline: shared until it at most (or not at all once it passed). */
function assertWithinDeadline(response: Response) {
  const expires = response.headers.get("X-Accel-Expires") ?? "";
  const cc = response.headers.get("Cache-Control") ?? "";
  if (expires === "0") return assert.equal(cc, "private, no-store");
  assert.match(expires, /^@\d+$/);
  assert.ok(Number(expires.slice(1)) <= deadline, `${expires} is past the release deadline ${deadline}`);
  assert.match(cc, /^public, max-age=0, s-maxage=\d+$/, "no stale period past a release");
}

test("TASK-0672 reader page HTML is shared for 30 seconds; data, searches, errors, the private host and fallbacks are not", async () => {
  for (const path of ["/hot", "/en/hot", "/items/footer-page", "/about", "/all", "/all?q="]) {
    for (const method of ["GET", "HEAD"]) {
      const res = await fetch(origin + path, { method });
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get("Cache-Control"), SHARED_PAGE, `${method} ${path}`);
      const expires = Number(res.headers.get("X-Accel-Expires")!.slice(1)) - Date.now() / 1000;
      assert.ok(expires > 28 && expires <= 31, `${path} fresh deadline ${expires}`);
      assert.equal(res.headers.get("X-Amp-Reader-Page"), null, "the route's mark never leaves the server");
      await res.arrayBuffer();
    }
  }
  const uncached = async (label: string, response: Promise<Response>) => {
    const res = await response;
    assert.equal(res.headers.get("Cache-Control"), "private, no-store", label);
    assert.equal(res.headers.get("X-Accel-Expires"), "0", label);
    assert.equal(res.headers.get("X-Amp-Reader-Page"), null, label);
    await res.arrayBuffer();
    return res;
  };
  // Page data, searches and errors.
  for (const path of ["/hot.data", "/items/footer-page.data", "/all.data", "/about.data", "/all?q=%E9%93%9C", "/all?channel=news&q=copper", "/items/missing"])
    await uncached(path, fetch(origin + path));
  // The private host, whatever its page.
  await uncached("admin login", fetchWithHost(`${origin}/admin/login`, PRIVATE_HOST));
  // A page that fell back is this request's alone: the footer without its filing numbers is never cached.
  // The versions are read for page documents only; in-site navigation data never needs them.
  for (const [label, fail, restore, paths] of [
    ["meta unavailable", () => (metaFails = true), () => (metaFails = false), ["/hot", "/about", "/feedback", "/feedback.data"]],
    ["meta without filings", () => (metaWithoutFilings = true), () => (metaWithoutFilings = false), ["/hot", "/about", "/feedback", "/feedback.data"]],
    ["version unavailable", () => (contentVersion = null), () => (contentVersion = { version: "1", withdrawalVersion: "1" }), ["/hot", "/about", "/feedback"]],
  ] as const) {
    fail();
    try {
      for (const path of paths) {
        const res = await uncached(`${label} ${path}`, fetch(origin + path));
        assert.equal(res.status, 200, `${label} ${path}`);
      }
    } finally {
      restore();
    }
  }
  // A page loader that shows less after a failed read (关于 without its figures) keeps its page out of the cache too.
  statsFails = true;
  try {
    const res = await uncached("about without statistics", fetch(`${origin}/about`));
    assert.equal(res.status, 200);
  } finally {
    statsFails = false;
  }
});

test("TASK-0672 PAGE_CACHE_SECONDS=0 turns the shared page cache off", async (t) => {
  const off = spawn(process.execPath, [fileURLToPath(new URL("../server.ts", import.meta.url))], {
    env: {
      ...webEnvironment({
        ...process.env,
        WEB_PORT: "0",
        SITE_URL: process.env.SITE_URL || "http://localhost:3000",
        PRIVATE_HOST: "private.localhost",
        TRUST_PROXY: "false",
        API_BASE_URL: await v3Origin(`http://127.0.0.1:${(api.address() as AddressInfo).port}`),
      }),
      PAGE_CACHE_SECONDS: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    if (off.exitCode === null) {
      off.kill("SIGTERM");
      await once(off, "exit");
    }
  });
  let output = "";
  const offOrigin = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`web did not start: ${output}`)), 15_000);
    off.stderr!.on("data", (chunk) => (output += String(chunk)));
    off.stdout!.on("data", (chunk) => {
      output += String(chunk);
      const match = output.match(/"msg":"web started","port":(\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(`http://127.0.0.1:${match[1]}`);
      }
    });
  });
  for (const path of ["/", "/hot", "/items/footer-page", "/about"]) {
    const res = await fetch(offOrigin + path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store", path);
    assert.doesNotMatch(res.headers.get("Cache-Control")!, /s-maxage|public/, path);
    await res.arrayBuffer();
  }
  // Pages with their own longer rule keep it; only the reader pages' shared cache is switched off.
  const feedback = await fetch(`${offOrigin}/feedback`);
  assert.equal(feedback.headers.get("Cache-Control"), "public, max-age=300, s-maxage=300, must-revalidate");
  await feedback.arrayBuffer();
});

test("TASK-0679 R1 a first page load reads its data once, re-reads only after a version change, and its boot scripts run under the hashed policy", {
  timeout: 60000,
}, async (t) => {
  const browser = await chromium.launch({ executablePath: browserExecutable() });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block", colorScheme: "dark", reducedMotion: "reduce" });
  await context.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort("blockedbyclient")));
  const page = await context.newPage();
  const violations: string[] = [];
  const dataRequests: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
  });
  page.on("pageerror", (error) => violations.push(error.message));
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith(".data")) dataRequests.push(new URL(request.url()).pathname);
  });
  const reads = (path: string) => ssrReads.filter((read) => read === path).length;
  const settled = async () => {
    await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
    await page.waitForTimeout(300);
  };
  for (const [path, endpoint] of [
    ["/", "/api/site/timeline"],
    ["/items/footer-page", "/api/site/items/footer-page"],
    ["/hot", "/api/site/hot"],
  ] as const) {
    const before = reads(endpoint);
    dataRequests.length = 0;
    const checked = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/site/content-version");
    const opened = await page.goto(origin + path);
    assert.equal(opened!.status(), 200, path);
    assert.doesNotMatch(opened!.headers()["content-security-policy"]!, /'nonce-/, path);
    assert.equal((await checked).status(), 200, path);
    await settled();
    assert.equal(reads(endpoint), before + 1, `${path} reads ${endpoint} once`);
    assert.deepEqual(dataRequests, [], `${path} is not read again in the browser`);
    // The theme boot script ran before paint (the reader prefers dark), and the page hydrated.
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark", path);
    assert.equal(await page.evaluate(() => typeof (window as { __reactRouterRouteModules?: unknown }).__reactRouterRouteModules), "object", path);
  }
  // The versions moved after the page was rendered: the first check reads the page once more, and only once.
  const before = reads("/api/site/hot");
  dataRequests.length = 0;
  await page.route("**/api/site/content-version", (route) => route.fulfill({ json: { version: "2", withdrawalVersion: "1" } }));
  await page.goto(`${origin}/hot`);
  await expect.poll(() => dataRequests.length).toBe(1);
  await settled();
  assert.deepEqual(dataRequests, ["/hot.data"]);
  assert.equal(reads("/api/site/hot"), before + 2);
  assert.deepEqual(violations, []);
});

test("browser caching preserves noindex and private sign-in responses", async () => {
  const feedback = await fetch(origin + "/feedback");
  assert.equal(feedback.status, 200);
  assert.match(await feedback.text(), /name="robots" content="noindex/);
  assert.equal(feedback.headers.get("Cache-Control"), "public, max-age=300, s-maxage=300, must-revalidate");
  const login = await fetchWithHost(origin + "/admin/login", PRIVATE_HOST);
  assert.equal(login.status, 200);
  assert.equal(login.headers.get("Cache-Control"), "private, no-store");
  assert.equal(login.headers.get("X-Robots-Tag"), "noindex, nofollow");
  await login.text();
});

test("a visitor cannot name its own address to the api without a trusted proxy in front", async () => {
  const res = await fetch(`${origin}/api/site/echo-client`, { headers: { "X-Forwarded-For": "6.6.6.6", "X-Real-IP": "6.6.6.6" } });
  assert.deepEqual(await res.json(), { forwarded: "127.0.0.1", real: "127.0.0.1" });
});

test("private proxy and login SSR use the private API, preserve raw queries, and replace a spoofed host", async () => {
  const headers = { ...privateHeaders, "X-Forwarded-Host": "spoofed.invalid" };
  const direct = await fetchWithHost(`${origin}/api/auth/options?from=a%2Fb&from=`, PRIVATE_HOST, { headers });
  assert.deepEqual(await direct.json(), { password: false, feishu: true });
  assert.deepEqual(privateCalls.at(-1), { path: "/api/auth/options?from=a%2Fb&from=", forwarded: PRIVATE_HOST });
  const echo = await fetchWithHost(`${origin}/api/admin/echo?a=%2F&a=&b=2`, PRIVATE_HOST, { headers });
  assert.deepEqual(await echo.json(), { target: "private", path: "/api/admin/echo?a=%2F&a=&b=2", forwarded: PRIVATE_HOST });
  const before = privateCalls.length;
  const login = await fetchWithHost(`${origin}/admin/login`, PRIVATE_HOST, { headers });
  const html = await login.text();
  assert.equal(login.status, 200);
  assert.match(html, /用飞书登录/);
  assert.match(html, /账号登录暂未配置，请联系网站负责人。/);
  assert.match(html, /name="login_name"/);
  assert.match(html, /name="password"/);
  assert.match(html, /name="login_nonce" value=""/);
  assert.match(html, /<button[^>]*type="submit"[^>]*disabled/);
  assert.ok(privateCalls.slice(before).some((call) => call.path === "/api/auth/options" && call.forwarded === PRIVATE_HOST));
  assert.equal(login.headers.get("Cache-Control"), "private, no-store");
  const reader = await fetch(`${origin}/api/site/echo-routing?q=/api/auth/options`);
  assert.deepEqual(await reader.json(), { target: "public", path: "/api/site/echo-routing?q=/api/auth/options" });
});

test("the real /all page consumes its generated pool contract and preserves error routing", async () => {
  try {
    const page = await fetch(`${origin}/all?q=%E9%93%9C+%E9%87%91&page=2`, { headers: { cookie: "admin_session=private" } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /真实列表消费者/);
    assert.deepEqual(poolCalls.at(-1), { path: "/api/site/pool?readingGroups=reports-v1&q=%E9%93%9C+%E9%87%91&page=2", accept: "application/json", ssr: "1" });
    assert.equal(page.headers.get("Cache-Control"), "private, no-store");
    assert.ok(apiCookies.every((cookie) => !cookie));
    for (const [mode, status] of [
      ["bad", 503],
      ["missing", 404],
    ] as const) {
      poolMode = mode;
      const response = await fetch(`${origin}/all`);
      assert.equal(response.status, status, mode);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      await response.text();
    }
    poolMode = "busy";
    for (const path of ["/all?q=%E9%93%9C+%E9%87%91&page=2", "/all.data?q=%E9%93%9C+%E9%87%91&page=2"]) {
      const busy = await fetch(origin + path, { redirect: "manual" });
      assert.equal(busy.status, 503);
      assert.equal(busy.headers.get("Location"), null);
      assert.equal(busy.headers.get("Cache-Control"), "private, no-store");
      assert.equal(busy.url, origin + path);
      assert.equal(poolCalls.at(-1)!.path, "/api/site/pool?readingGroups=reports-v1&q=%E9%93%9C+%E9%87%91&page=2");
      await busy.text();
    }
  } finally {
    poolMode = "ok";
  }
});

test("home consumes the timeline contract, preserves query/cache headers and keeps failures uncached", async () => {
  try {
    timelineMode = "ok";
    const category = CATEGORY_KEYS.at(-1)!;
    const response = await fetch(`${origin}/?channel=news&category=${category}&tag=%E9%93%9C+%E9%87%91`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /真实精选消费者/);
    assert.deepEqual(timelineCalls.at(-1), {
      path: `/api/site/timeline?readingGroups=reports-v1&channel=news&category=${category}&tag=%E9%93%9C+%E9%87%91`,
      accept: "application/json",
      ssr: "1",
    });
    assertWithinDeadline(response);
    for (const [mode, status] of [
      ["bad", 503],
      ["busy", 503],
      ["missing", 404],
      ["invalid", 400],
    ] as const) {
      timelineMode = mode;
      const failed = await fetch(`${origin}/`);
      assert.equal(failed.status, status, mode);
      assert.equal(failed.headers.get("Cache-Control"), "private, no-store");
      await failed.text();
    }
    timelineMode = "empty";
    const empty = await fetch(`${origin}/?category=${category}`);
    assert.equal(empty.status, 200);
    assert.match(await empty.text(), /这个筛选下还没有精选内容/);
    const search = await fetch(`${origin}/?q=test`, { redirect: "manual" });
    assert.equal(search.status, 302);
    assert.equal(search.headers.get("Location"), "/all?q=test");
    await search.text();
  } finally {
    timelineMode = "empty";
  }
});

/** Each category row on a page, independently of the source-attribute row. */
function filterTabs(html: string) {
  return [...html.matchAll(/<nav[^>]*aria-label="新闻分类"[^>]*>([\s\S]*?)<\/nav>/g)].map((row) =>
    [...(row[1] ?? "").matchAll(/<a([^>]*)>([\s\S]*?)<\/a>/g)].map((link) => ({
      attrs: link[1] ?? "",
      text: (link[2] ?? "").replace(/<[^>]+>/g, "").trim(),
    })),
  );
}

test("until the first pick exists the unfiltered home page shows the newest items of 全部动态", async () => {
  const notice = /精选还没开始，先看最新动态。/;
  const noPicks = /暂时没有符合条件的精选[\s\S]*当前可在全部矿业动态中阅读已收录资讯。[\s\S]*href="\/all"/;
  const category = CATEGORY_KEYS.at(-1)!;
  try {
    timelineMode = "empty";
    let before = poolCalls.length;
    const home = await fetch(`${origin}/`);
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, notice);
    assert.match(html, /真实列表消费者/);
    assert.match(html, /href="\/all\?page=2"/);
    assert.deepEqual(poolCalls.slice(before), [{ path: "/api/site/pool?readingGroups=reports-v1", accept: "application/json", ssr: "1" }]);
    assertWithinDeadline(home);
    // “全部分类” stays on the home page; category links lead to 全部动态.
    const rows = filterTabs(html);
    assert.ok(rows.length > 0);
    for (const links of rows) {
      const all = links.find((link) => link.text === "全部分类")?.attrs ?? "";
      assert.match(all, /href="\/"/);
      assert.match(all, /aria-current="page"/);
      assert.ok(links.some((link) => link.attrs.includes(`href="/all?category=${category}"`)));
      assert.ok(!links.some((link) => link.attrs.includes('href="/?')));
    }
    // The old channel switch is gone (TASK-0907): its address moves to the unfiltered page and reads nothing.
    before = poolCalls.length;
    const channel = await fetch(`${origin}/?channel=news`, { redirect: "manual" });
    assert.equal(channel.status, 301);
    assert.equal(new URL(channel.headers.get("location")!, origin).pathname + new URL(channel.headers.get("location")!, origin).search, "/");
    assert.equal(poolCalls.length, before);
    // Any filter (category or tag) keeps the picks feed and does not read 全部动态.
    for (const query of [`category=${category}`, "tag=%E9%93%9C"]) {
      before = poolCalls.length;
      const filtered = await fetch(`${origin}/?${query}`);
      assert.equal(filtered.status, 200, query);
      const body = await filtered.text();
      assert.doesNotMatch(body, notice, query);
      assert.match(body, /这个筛选下还没有精选内容/, query);
      assert.equal(poolCalls.length, before, query);
    }
    // 全部动态 empty: the picks empty state of DR-85 is a confirmed state, shared no longer than any reader page (TASK-0672).
    poolMode = "empty";
    const empty = await fetch(`${origin}/`);
    assert.equal(empty.status, 200);
    const emptyBody = await empty.text();
    assert.doesNotMatch(emptyBody, notice);
    assert.match(emptyBody, noPicks);
    assertWithinDeadline(empty);
    // Failed reads stay distinct from a confirmed empty collection and remain uncached.
    for (const mode of ["busy", "bad"] as const) {
      poolMode = mode;
      const failed = await fetch(`${origin}/`);
      assert.equal(failed.status, 200, mode);
      const body = await failed.text();
      assert.doesNotMatch(body, notice, mode);
      assert.match(body, /精选暂时无法读取/, mode);
      assert.match(body, /href="\/all"/, mode);
      assert.doesNotMatch(body, noPicks, mode);
      assert.equal(failed.headers.get("Cache-Control"), "private, no-store", mode);
      assert.equal(failed.headers.get("X-Accel-Expires"), "0", mode);
    }
    poolMode = "ok";
    // Once a pick exists the home page is the picks feed again.
    timelineMode = "ok";
    before = poolCalls.length;
    const picks = await (await fetch(`${origin}/`)).text();
    assert.match(picks, /真实精选消费者/);
    assert.doesNotMatch(picks, notice);
    assert.doesNotMatch(picks, /暂时没有符合条件的精选/);
    assert.equal(poolCalls.length, before);
    // …and its tabs filter the picks again.
    const pickRows = filterTabs(picks);
    assert.ok(pickRows.length > 0);
    for (const links of pickRows) {
      assert.match(links.find((link) => link.text === "全部分类")?.attrs ?? "", /href="\/"/);
      assert.ok(links.some((link) => link.attrs.includes(`href="/?category=${category}"`)));
    }
  } finally {
    poolMode = "ok";
    timelineMode = "empty";
  }
});

test("an empty featured window stays the featured entrance when older picks still exist", async () => {
  timelineMode = "empty";
  statsSelected = 1;
  try {
    const before = poolCalls.length;
    const home = await fetch(`${origin}/`);
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.doesNotMatch(html, /精选还没开始/);
    assert.match(html, /这个筛选下还没有精选内容/);
    assert.equal(poolCalls.length, before);
  } finally {
    statsSelected = 0;
    timelineMode = "empty";
  }
});

test("金属价格 renders registry-driven quotes, exact decimal text, footnotes and all five states", async () => {
  priceMode = "full";
  const res = await fetch(`${origin}/metals`),
    html = await res.text();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=300, s-maxage=300, must-revalidate");
  // The rewritten page (TASK-0942): one row per metal with its headline quote (the most frequent source with a
  // price); the chosen metal, the first unless the address names one, is shown in full with its other quotes.
  const strip = (part: string) => part.replace(/<[^>]+>/g, "");
  const list = html.slice(html.indexOf("data-metal-list"), html.indexOf("data-detail-panel"));
  const panel = html.slice(html.indexOf("data-detail-panel"), html.indexOf("data-metal-sources"));
  const text = strip(list + panel);
  const row = (key: string) => {
    const start = list.indexOf(`data-metal="${key}"`);
    return list.slice(start, list.indexOf("</li>", start));
  };
  assert.ok(!html.includes("<table"));
  assert.ok(text.includes("比 合成跨期基期"));
  assert.doesNotMatch(text, /较上周|较上一旬|较上月|较上一交易日|紧挨/);
  for (const value of ["合成甲", "合成乙", "合成报价 a", "合成规格", "108,770.0", "64.60", "1.0%", "1.6%", "0.0%"]) assert.ok(text.includes(value), value);
  const first = row("first"),
    second = row("second");
  // The daily quote leads its row and the detail; the monthly one is among the other quotes under it.
  assert.ok(strip(first).includes("108,770.0") && !strip(first).includes("64.60"), "the daily quote is the headline");
  assert.ok(panel.indexOf("108,770.0") < panel.indexOf("data-other-quotes"), "the detail leads with the headline quote");
  assert.ok(panel.indexOf("64.60") > panel.indexOf("data-other-quotes"), "the monthly quote is among the other quotes");
  assert.match(panel, /data-other="b"/);
  assert.ok(strip(second).includes("200.0") && !strip(second).includes("暂缺"), "a quote without a price never leads");
  // Up, down and unchanged are told apart by a word and an arrow, not by colour alone.
  assert.match(first, /data-change="\+1.0%"/);
  assert.match(second, /data-change="0.0%"/);
  assert.match(panel, /data-change="−1.6%"/);
  for (const word of ["上涨", "下跌", "持平"]) assert.ok(text.includes(word), word);
  assert.match(list, /合成报价期/);
  assert.doesNotMatch(list, /2026-/);
  // The second metal, chosen by the address: its quote without a price is listed as missing, not left out.
  const chosen = await (await fetch(`${origin}/metals?m=second`)).text();
  const chosenPanel = chosen.slice(chosen.indexOf("data-detail-panel"), chosen.indexOf("data-metal-sources"));
  assert.match(chosenPanel, /data-metal-detail="second"/);
  assert.ok(chosenPanel.indexOf("200.0") < chosenPanel.indexOf("data-other-quotes") && chosenPanel.indexOf("暂缺") > chosenPanel.indexOf("data-other-quotes"));
  // Footnotes travel with their quote (source, spec and the linked note) instead of numbered references.
  assert.ok(!html.includes('href="#n1"'));
  assert.match(strip(panel), /来源：合成来源甲[\s\S]*合成规格[\s\S]*合成脚注见合成许可/);
  assert.match(panel, /href="https:\/\/source.invalid\/license"[^>]*target="_blank"/);
  assert.match(html, /id="n1"/);
  // Attribution stays in view: every source with its release and the linked note it carries.
  const sources = html.slice(html.indexOf('id="metals-sources"'), html.indexOf('id="metals-notes"'));
  assert.match(sources, /href="https:\/\/source.invalid\/release"[^>]*>合成来源甲/);
  assert.match(sources, /href="https:\/\/source.invalid\/license"[^>]*target="_blank"/);
  assert.ok(strip(html.slice(html.indexOf('id="metals-notes"'), html.indexOf("</article>"))).includes("合成普通说明"));
  assert.ok(!html.slice(html.indexOf("data-metals"), html.indexOf("</article>")).includes("{link}"));
  const links = [...html.matchAll(/<a href="(https:\/\/source.invalid\/official-\d+)"[^>]*>([\s\S]*?)<\/a>/g)];
  assert.equal(links.length, syntheticPrices().officialLinks.length);
  for (const [, url, label] of links) {
    const link = syntheticPrices().officialLinks.find((link) => link.url === url)!;
    assert.ok(label!.includes(link.name));
    assert.ok(!label!.includes(link.note));
  }
  try {
    for (const mode of ["stale", "partial", "empty", "error"] as const) {
      priceMode = mode;
      const response = await fetch(`${origin}/metals`),
        body = await response.text();
      assert.equal(response.status, mode === "error" ? 503 : 200);
      if (mode === "stale") {
        assert.ok(body.includes("较早期数据"));
        assert.ok(body.includes("更新延迟"), "a stale source is marked as delayed in the source list");
        assert.ok(!body.includes("数据已陈旧"));
        assert.ok(body.includes("108,770.0"));
      }
      if (mode === "partial") {
        // The source that stopped is marked so in the source list; its quotes are listed as missing.
        const stopped = body.slice(body.indexOf('data-source="乙"'));
        assert.ok(stopped.slice(0, stopped.indexOf("</li>")).includes("暂缺"));
        assert.ok(!body.includes("暂无可显示的报价"));
        assert.ok(body.includes("108,770.0"));
      }
      if (mode === "empty") {
        assert.ok(body.includes("暂无可显示的报价"));
        assert.doesNotMatch(body, /<table|id="metals-notes"/);
        assert.ok(body.includes("合成官方入口甲"));
      }
      if (mode === "error") {
        assert.match(response.headers.get("Cache-Control") ?? "", /no-store/);
        assert.ok(body.includes("价格数据暂时无法读取"));
        assert.doesNotMatch(body, /<table|暂无可显示的报价|合成价格测试导语|合成官方入口/);
      }
    }
  } finally {
    priceMode = "full";
  }
  // The installed price module owns its phone tab; the personal tab must not also light up.
  assert.match(siteNav(html), /href="\/metals"/);
  const tabbar = html.slice(html.indexOf('aria-label="底部导航"'));
  const phoneTabs = tabbar.slice(0, tabbar.indexOf("</nav>"));
  assert.match(phoneTabs, /<a(?=[^>]*href="\/metals")(?=[^>]*aria-current="page")[^>]*>/);
  assert.equal([...phoneTabs.matchAll(/aria-current="page"/g)].length, 1);
  // The “更多” page lists it in its own body, not only through the desktop header.
  const more = await (await fetch(`${origin}/more`)).text();
  const body = more.slice(more.indexOf('id="main"'), more.indexOf('aria-label="底部导航"'));
  assert.match(body, /href="\/metals"[^>]*>[\s\S]{0,400}金属价格/);
  // Right below 收藏 on the “更多” page (Owner 2026-10-05). In the desktop header it is the fourth of the five
  // sections, after 日报, and 收藏 is the bookmark beside the menu (Owner 2026-12-08, TASK-0946).
  const hrefs = (s: string) => [...s.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(hrefs(body)[hrefs(body).indexOf("/starred") + 1], "/metals", hrefs(body).join(" "));
  assert.deepEqual(hrefs(siteNav(html)), ["/", "/policies", "/daily", "/metals", "/topics"]);
  assert.match(html, /<a(?=[^>]*href="\/starred")(?=[^>]*data-saved-link)[^>]*>/);
});

test("policy pages distinguish basic facts, complete interpretations, unknown dates, honest emptiness and failures", async () => {
  try {
    const list = await fetch(`${origin}/policies`);
    assert.equal(list.status, 200);
    assert.match(await list.text(), /目标国家|跨国与国际组织/);
    // The drill-down levels are plain addresses: themes of one jurisdiction, then the documents (“all” never reaches the API).
    const themesPage = await fetch(`${origin}/policies?jurisdiction=AR`);
    assert.equal(themesPage.status, 200);
    const themesHtml = await themesPage.text();
    assert.match(themesHtml, /选择经营主题/);
    assert.match(themesHtml, /href="\/policies\?jurisdiction=AR&amp;theme=tax_finance"/);
    const documents = await fetch(`${origin}/policies?jurisdiction=AR&theme=all`);
    assert.equal(documents.status, 200);
    assert.match(await documents.text(), /文书性质/);
    const basic = await fetch(`${origin}/policies/policy-fixture`);
    assert.equal(basic.status, 200);
    const html = await basic.text();
    assert.match(html, /决定性附件尚未取得，完整解读不可用/);
    // An unknown source date is left out, not printed as a placeholder.
    assert.doesNotMatch(html, /来源发布<\/dt>|>尚未确认</);
    assert.doesNotMatch(html, /id="analysis"/);
    const report = await fetch(`${origin}/policies/reports/report-fixture`);
    assert.equal(report.status, 200);
    const reportHtml = await report.text();
    assert.match(reportHtml, /覆盖期间：/);
    assert.match(reportHtml, /所有条目、时间与覆盖数均为样例，不是真实汇总/);
    assert.doesNotMatch(reportHtml, /本期来源检查说明|完整回执|不完整回执/);
    policyMode = "empty";
    assert.match(await (await fetch(`${origin}/policies`)).text(), /当前筛选暂无已公开法规/);
    policyMode = "error";
    const failed = await fetch(`${origin}/policies`);
    assert.equal(failed.status, 503);
    const error = await failed.text();
    assert.match(error, /暂时无法读取政策法规/);
    assert.doesNotMatch(error, /当前筛选暂无已公开法规/);
    policyMode = "withdrawn";
    assert.equal((await fetch(`${origin}/policies/policy-complete-fixture`)).status, 404);
    const invalid = await fetch(`${origin}/policies?theme=mining_rights&q=retained`);
    assert.equal(invalid.status, 400);
    assert.match(await invalid.text(), /value="retained"/);
  } finally {
    policyMode = "full";
  }
});
test("installed policy pages retain menu positions and mark thread pages as part of the same reader section", async () => {
  const response = await fetch(`${origin}/policy-threads/thread-fixture`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /合成政策脉络/);
  const sidebar = siteNav(html);
  assert.match(sidebar, /<a(?=[^>]*href="\/policies")(?=[^>]*aria-current="page")[^>]*>/);
  const links = [...sidebar.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
  // 法律法规 stands right after 资讯, in the header and in the phone tab bar, where it has a tab of its own (TASK-0946).
  assert.equal(links[links.indexOf("/") + 1], "/policies");
  assert.equal(links[links.indexOf("/daily") + 1], "/metals");
  assert.equal(links.filter((path) => path === "/policies").length, 1);
  const tabs = html.slice(html.indexOf('aria-label="底部导航"'));
  const phoneTabs = tabs.slice(0, tabs.indexOf("</nav>"));
  assert.match(phoneTabs, /<a(?=[^>]*href="\/policies")(?=[^>]*aria-current="page")[^>]*>/);
  assert.equal([...phoneTabs.matchAll(/aria-current="page"/g)].length, 1);
});

test("policy reading retains pages on failure, aligns original nodes and removes stale interpretation on withdrawal or revision", async () => {
  const executablePath = [
    process.env.E2E_BROWSER_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/chromium",
    chromium.executablePath(),
  ].find((p) => p && existsSync(p));
  assert.ok(executablePath);
  const browser = await chromium.launch({ executablePath });
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort("blockedbyclient")));
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/policies/policy-complete-fixture`);
    await page.getByRole("button", { name: "收藏法规", exact: true }).click();
    await expect(page.getByRole("button", { name: "已收藏法规", exact: true })).toBeVisible();
    await page.goto(`${origin}/starred`);
    // The saved page is the rewritten one (TASK-0942): the regulation is a row of the one list, marked 法规, and leads back to it.
    const savedPolicy = page.locator('[data-saved-row="policy:policy-complete-fixture"]');
    await expect(savedPolicy).toContainText("【合成预览】融资信息报告规则");
    await expect(savedPolicy).toContainText("法规");
    await expect(savedPolicy.getByRole("link")).toHaveAttribute("href", "/policies/policy-complete-fixture");
    await page.goto(`${origin}/policies/policy-complete-fixture`);
    await expect(page.getByText(/已载入 1 \/ 2/)).toBeVisible();
    await page.getByRole("button", { name: "对照原文", exact: true }).click();
    await expect(page.getByText("Synthetic original clause one", { exact: true })).toBeVisible();
    policyMode = "reading_error";
    await page.getByRole("button", { name: "继续读取正文" }).click();
    await expect(page.getByText(/暂时无法继续读取/)).toBeVisible();
    await expect(page.getByText("【合成预览】第一条", { exact: true })).toBeVisible();
    policyMode = "full";
    await page.getByRole("button", { name: "重新读取正文" }).click();
    await expect(page.getByText("正文已全部载入。", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "英语原文", exact: true }).click();
    await expect(page.getByText(/英语原文 · 已载入 1 \/ 2/)).toBeVisible();
    policyMode = "withdrawn";
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByText("这篇法规当前不可查看", { exact: true })).toBeVisible();
    await expect(page.locator("[data-policy]")).toHaveCount(0);
    policyMode = "revision";
    await page.goto(`${origin}/policies/policy-complete-fixture`);
    await expect(page.getByText(/已载入 1 \/ 2/)).toBeVisible();
    await page.getByRole("button", { name: "继续读取正文" }).click();
    await expect(page.getByRole("heading", { name: "当前内容已变化或暂不可查看" })).toBeVisible();
    await expect(page.locator("#analysis")).toHaveCount(0);
  } finally {
    policyMode = "full";
    await browser.close();
  }
});

test("metal prices refresh only while visible, recover on focus and keep the last successful result on failure", async () => {
  const executablePath = [
    process.env.E2E_BROWSER_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/opt/google/chrome/chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    chromium.executablePath(),
  ].find((file) => file && existsSync(file));
  assert.ok(executablePath, "An existing Chrome/Chromium is required; no browser download");
  const browser = await chromium.launch({ executablePath, args: ["--disable-background-networking", "--disable-component-update"] });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const blocked: string[] = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    blocked.push(route.request().url());
    return route.abort("blockedbyclient");
  });
  let calls = 0,
    unavailable = false,
    value = "123456.7";
  const page = await context.newPage();
  await page.route("**/api/site/metal-prices", async (route) => {
    calls++;
    assert.equal(route.request().method(), "GET");
    const next = syntheticPrices();
    next.metals[0]!.quotes[0]!.value = value;
    await route.fulfill({
      status: unavailable ? 503 : 200,
      contentType: "application/json",
      body: JSON.stringify(unavailable ? { code: "unavailable" } : next),
    });
  });
  try {
    await page.clock.install();
    await page.goto(`${origin}/metals`, { waitUntil: "networkidle" });
    await expect(page.locator("[data-metals]")).toContainText("108,770.0");
    assert.equal(calls, 0, "SSR data is reused until the first interval");
    await page.clock.fastForward(300_001);
    await expect(page.locator("[data-metals]")).toContainText("123,456.7");
    assert.equal(calls, 1);
    unavailable = true;
    await page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });
    await expect(page.getByRole("status")).toContainText("更新暂时失败");
    assert.equal(calls, 2, "focus events do not create overlapping refreshes");
    await expect(page.locator("[data-metals]")).toContainText("123,456.7");
    unavailable = false;
    value = "123999.8";
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator("[data-metals]")).toContainText("123,999.8");
    await expect(page.getByRole("status")).not.toContainText("更新暂时失败");
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const beforeHidden = calls;
    await page.clock.fastForward(600_001);
    assert.equal(calls, beforeHidden, "hidden documents stop polling");
    value = "124888.9";
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(page.locator("[data-metals]")).toContainText("124,888.9");
    assert.equal(calls, beforeHidden + 1, "becoming visible refreshes immediately");
    await page.getByRole("link", { name: /^浏览矿业市场动态/ }).click();
    await expect(page.locator("[data-metals]")).toHaveCount(0);
    const beforeLeaving = calls;
    await page.clock.fastForward(300_001);
    assert.equal(calls, beforeLeaving, "leaving the route removes the timer and listeners");
    assert.deepEqual(blocked, []);
  } finally {
    await browser.close();
  }
});

test("public Host rejects private pages, data, API and redirect aliases before any private work", async () => {
  const before = privateCalls.length;
  for (const method of ["GET", "HEAD"]) {
    for (const pathname of [
      "/admin/login",
      "/ADMIN/login",
      "/%61dmin/login",
      "/admin/sources.data?_routes=root",
      "/sources/x",
      "/api/auth/options",
      "/api/%61dmin/me",
    ]) {
      const response = await fetch(origin + pathname, { method, redirect: "manual", headers: { "X-Forwarded-Host": PRIVATE_HOST } });
      assert.equal(response.status, 404, method + " " + pathname);
      assert.equal(response.headers.get("Set-Cookie"), null);
      assert.equal(response.headers.get("Location"), null);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      await response.arrayBuffer();
    }
  }
  assert.equal(privateCalls.length, before, "neither private proxy nor SSR loader ran");
  const redirect = await fetchWithHost(origin + "/sources/x", PRIVATE_HOST);
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("Location"), "/admin/sources/x");
  assert.equal(redirect.headers.get("Cache-Control"), "private, no-store");
  const login = await fetchWithHost(origin + "/admin/login", "PRIVATE.LOCALHOST:443");
  assert.equal(login.status, 200);
  const html = await login.text();
  const asset = html.match(/(?:src|href)="(\/admin\/assets\/[^"<>]+\.js)"/)?.[1];
  assert.ok(asset, "built private login loads actual client JavaScript");
  const response = await fetchWithHost(origin + asset, PRIVATE_HOST);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  await response.arrayBuffer();
});

test("private asset prefix serves only the private build and never the public Host", async () => {
  const html = await (await fetchWithHost(origin + "/admin/login", PRIVATE_HOST)).text();
  assert.doesNotMatch(html, /["']\/assets\//);
  for (const suffix of ["js", "css"]) assert.match(html, new RegExp(`/admin/assets/[^"'<>]+\\.${suffix}`));
  assert.match(html, /\/admin\/assets\/manifest-/);
  const publicFiles = new Set(readdirSync(new URL("../build/public/client/assets/", import.meta.url)));
  const folder = new URL("../build/private/client/assets/", import.meta.url);
  const privateOnly = readdirSync(folder).filter((file) => !publicFiles.has(file));
  assert.ok(privateOnly.length);
  for (const file of privateOnly) {
    const pathname = "/admin/assets/" + file;
    const denied = await fetch(origin + pathname);
    assert.equal(denied.status, 404);
    assert.equal(denied.headers.get("Set-Cookie"), null);
    await denied.arrayBuffer();
    const allowed = await fetchWithHost(origin + pathname, PRIVATE_HOST);
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("Cache-Control"), "private, no-store");
    assert.deepEqual(Buffer.from(await allowed.arrayBuffer()), readFileSync(new URL(file, folder)));
  }
});

test("production proxy drops administrator cookies for public APIs and keeps them for private APIs", async () => {
  const headers = { Cookie: "amp_admin=synthetic-proxy-cookie" };
  for (const pathname of ["/api/v1/items", "/api/site/feedback"]) {
    const before = apiCookies.length;
    await (await fetch(origin + pathname, { headers })).arrayBuffer();
    assert.equal(apiCookies.length, before + 1);
    assert.equal(apiCookies.at(-1), undefined);
  }
  const before = privateCookies.length;
  await (await fetchWithHost(origin + "/api/admin/me", PRIVATE_HOST, { headers })).arrayBuffer();
  assert.equal(privateCookies.length, before + 1);
  assert.equal(privateCookies.at(-1), headers.Cookie);
});

test("actual Vite SSR admits only the configured private Host for login", async (t) => {
  const holder = createServer().listen(0, "127.0.0.1");
  await once(holder, "listening");
  const port = (holder.address() as AddressInfo).port;
  await new Promise<void>((resolve) => holder.close(() => resolve()));
  const dev = spawn(
    process.execPath,
    [fileURLToPath(new URL("bin.cjs", import.meta.resolve("@react-router/dev/package.json"))), "dev", "--host", "127.0.0.1", "--port", String(port)],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: webEnvironment({
        ...process.env,
        NODE_ENV: "development",
        SITE_URL: "http://public.preview.test",
        PRIVATE_HOST: "private.preview.test",
        WEB_ROUTE_GROUP: "private",
        API_BASE_URL: await v3Origin(`http://127.0.0.1:${(api.address() as AddressInfo).port}`),
      }),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const exited = once(dev, "exit");
  t.after(async () => {
    if (dev.exitCode === null) dev.kill("SIGTERM");
    await exited;
  });
  let output = "";
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(output || "Vite startup timeout")), 30_000);
    dev.once("exit", () => {
      clearTimeout(timeout);
      reject(new Error(output));
    });
    const read = (chunk: Buffer) => {
      output += String(chunk);
      if (output.includes(`http://127.0.0.1:${port}`)) {
        clearTimeout(timeout);
        resolve();
      }
    };
    dev.stdout!.on("data", read);
    dev.stderr!.on("data", read);
  });
  const base = `http://127.0.0.1:${port}`;
  const before = privateCalls.length;
  const denied = await fetchWithHost(base + "/admin/login", "public.preview.test", { headers: { "X-Forwarded-Host": "private.preview.test" } });
  assert.equal(denied.status, 404);
  assert.equal(denied.headers.get("Set-Cookie"), null);
  await denied.text();
  assert.equal(privateCalls.length, before);
  const login = await fetchWithHost(base + "/admin/login", "private.preview.test");
  assert.equal(login.status, 200);
  assert.equal(login.headers.get("Cache-Control"), "private, no-store");
  assert.match(await login.text(), /用飞书登录/);
});

test("two builds keep the private manifest, JavaScript and CSS off the public Host", async () => {
  const assets = (group: string) => new URL(`../build/${group}/client/assets/`, import.meta.url);
  const publicFiles = new Set(readdirSync(assets("public")));
  const privateFiles = readdirSync(assets("private"));
  const privateOnly = privateFiles.filter((file) => !publicFiles.has(file));
  for (const suffix of [".js", ".css"]) assert.ok(privateOnly.some((file) => file.endsWith(suffix)));
  const publicManifest = [...publicFiles].find((file) => file.startsWith("manifest-"))!;
  const manifest = await fetch(origin + "/assets/" + publicManifest);
  assert.equal(manifest.status, 200);
  assert.doesNotMatch(await manifest.text(), /admin-layout|routes\/admin/);
  const css = (group: string) =>
    readdirSync(assets(group))
      .filter((file) => file.endsWith(".css"))
      .map((file) => readFileSync(new URL(file, assets(group)), "utf8"))
      .join("");
  assert.ok(css("private").includes(".w-\\[216px\\]"), "private layout utility is generated");
  assert.ok(!css("public").includes(".w-\\[216px\\]"), "private-only classes are excluded from the public scan");
  assert.ok(css("public").includes(".lg\\:w-60"), "reader search width must survive the public feature scan");
  assert.ok(css("public").includes(".h-\\[42px\\]"), "reader search height must survive the public feature scan");
  const before = privateCalls.length;
  for (const file of privateOnly) {
    for (const method of ["GET", "HEAD"]) {
      const denied = await fetch(origin + "/assets/" + file, { method });
      assert.equal(denied.status, 404, file);
      assert.equal(denied.headers.get("Set-Cookie"), null);
      await denied.arrayBuffer();
    }
    const allowed = await fetchWithHost(origin + "/assets/" + file, PRIVATE_HOST);
    assert.equal(allowed.status, 200, file);
    assert.equal(allowed.headers.get("Cache-Control"), "private, no-store");
    assert.deepEqual(Buffer.from(await allowed.arrayBuffer()), readFileSync(new URL(file, assets("private"))));
  }
  assert.equal(privateCalls.length, before);
  const metaBefore = metaCalls;
  const login = await fetchWithHost(origin + "/admin/login", PRIVATE_HOST);
  assert.equal(login.status, 200);
  assert.equal(metaCalls, metaBefore, "private SSR never calls public metadata");
  assert.doesNotMatch(await (await fetch(origin)).text(), /admin-layout|routes\/admin/);
});

test("existing private preview links redirect only to the configured public origin", async () => {
  for (const method of ["GET", "HEAD"]) {
    for (const pathname of ["/", "/all", "/items/example?q=1", "/story/example", "/items/%2f%2fattacker.invalid"]) {
      const response = await fetchWithHost(origin + pathname, PRIVATE_HOST, { method });
      assert.equal(response.status, 302);
      const target = new URL(response.headers.get("Location")!);
      assert.equal(target.origin, new URL(process.env.SITE_URL || "http://localhost:3000").origin);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    }
  }
  const unknown = await fetchWithHost(origin + "//attacker.invalid", PRIVATE_HOST);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.headers.get("Location"), null);
});

test("retired search pages stay absent while canonical admin navigation includes runtime and audit", async () => {
  const before = privateCalls.length;
  privatePageFixtures = true;
  try {
    for (const path of ["/search-busy", "/all/search-busy"]) {
      for (const suffix of ["", ".data?_routes=root"]) {
        for (const method of ["GET", "HEAD"]) {
          const response = path.startsWith("/admin")
            ? await fetchWithHost(origin + path + suffix, PRIVATE_HOST, { method })
            : await fetch(origin + path + suffix, { method });
          assert.equal(response.status, 404, path + suffix);
          assert.equal(response.headers.get("Location"), null);
          assert.equal(response.headers.get("Cache-Control"), "private, no-store");
          assert.equal(response.headers.get("Set-Cookie"), null);
          await response.arrayBuffer();
        }
      }
    }
    const response = await fetchWithHost(origin + "/admin/models", PRIVATE_HOST);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /合成管理员/);
    assert.match(html, /模型与评测/);
    assert.match(html, /内容诊断/);
    assert.match(html, /精选校准/);
    assert.match(html, /审计记录/);
    assert.match(html, /运行/);
    for (const path of [
      "content",
      "sources",
      "sources/targets",
      "models",
      "site",
      "feedback",
      "account",
      "accounts",
      "selectbench",
      "runs",
      "audit",
      "settings",
    ]) {
      assert.ok(html.includes(`href="/admin/${path}"`), `existing private entry ${path} remains`);
    }
    // Only what the operator can read: asset addresses carry a content hash that may spell anything (TASK-0626).
    const shown = html
      .replace(/<script\b[\s\S]*?<\/script>/g, "")
      .replace(/<link\b[^>]*>/g, "")
      .replace(/\s(?:src|href|srcset|integrity)="[^"]*"/g, "");
    assert.doesNotMatch(shown, /同批样本对比|Codex|888/);
    assert.match(shown, /模型与评测/);
    assert.ok(
      privateCalls
        .slice(before)
        .every(
          ({ path }) =>
            ["/api/admin/me", "/api/admin/nav-counts", "/api/admin/model-connections", "/api/admin/model-fallbacks"].includes(path) ||
            path.startsWith("/api/admin/models?"),
        ),
    );
    const controlPage = await fetchWithHost(origin + "/admin/selectbench", PRIVATE_HOST);
    assert.equal(controlPage.status, 200);
    const selectbenchHtml = await controlPage.text();
    assert.match(selectbenchHtml, /预筛抽查/);
    assert.match(selectbenchHtml, /抽出大约 20 条/);
    assert.match(selectbenchHtml, /预筛丢掉/);
    assert.match(selectbenchHtml, /判定保留/);
    assert.match(selectbenchHtml, /应该留下/);
    assert.match(selectbenchHtml, /丢掉是对的/);
    assert.match(selectbenchHtml, /应该丢掉/);
    assert.match(selectbenchHtml, /留下是对的/);
    assert.match(selectbenchHtml, /点了选项就会马上记下/);
    assert.match(selectbenchHtml, /再抽一批不会清掉已经记下的判断/);
    assert.match(selectbenchHtml, /标完只是记下来，供以后改预筛规则，不会立刻把稿公开或撤下/);
    assert.doesNotMatch(selectbenchHtml, /不该丢|不该留|判得对/);
    // The activation record states the thresholds in force, from the same answer as the card below it (TASK-1017).
    assert.match(selectbenchHtml, /现在的门槛：官方一手 61、官方账号与准官方 63、媒体与个人 67。/);
    assert.doesNotMatch(selectbenchHtml, /门槛起点是/);
    const runPage = await fetchWithHost(origin + "/admin/selectbench/example", PRIVATE_HOST);
    assert.equal(runPage.status, 302);
    assert.equal(runPage.headers.get("Location"), "/admin/selectbench");
    await runPage.text();
    for (const group of ["public", "private"]) {
      const modules = readFileSync(new URL(`../build/${group}/modules.json`, import.meta.url), "utf8");
      assert.doesNotMatch(modules, /routes\/search-busy/);
      if (group === "public") assert.doesNotMatch(modules, /routes\/admin\/(?:audit|runs)/);
      else assert.match(modules, /routes\/admin\/runs/);
      if (group === "public") assert.doesNotMatch(modules, /routes\/admin\/selectbench/);
      else assert.match(modules, /routes\/admin\/selectbench/);
    }
  } finally {
    privatePageFixtures = false;
  }
});

test("runtime dashboard exposes operational fields but never serializes unused request data", async () => {
  privatePageFixtures = true;
  try {
    for (const suffix of ["", ".data"]) {
      const path = "/admin/runs" + suffix;
      const before = privateCalls.length;
      const deniedMarker = `fixture-denied-runs-${suffix || "html"}`;
      const allowedMarker = `fixture-allowed-runs-${suffix || "html"}`;
      const denied = await fetch(origin + path, { headers: { "User-Agent": deniedMarker } });
      assert.equal(denied.status, 404);
      assert.equal(denied.headers.get("Set-Cookie"), null);
      await denied.text();
      assert.ok(!privateAgents.includes(deniedMarker), "this denied request must never reach the private API");
      const response = await fetchWithHost(origin + path, PRIVATE_HOST, { headers: { "User-Agent": allowedMarker } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      const body = await response.text();
      assert.ok(privateAgents.includes(allowedMarker), "the probe can observe a forwarded authorized request");
      assert.match(body, /合成通知目的地/);
      assert.match(body, /结果待核实/);
      assert.doesNotMatch(body, /NEVER_SERIALIZE/);
      assert.match(body, /队列积压|content.analyze/);
      assert.ok(privateCalls.slice(before).some(({ path }) => path === "/api/admin/runs"));
    }
    reconciliationUnavailable = true;
    const failed = await fetchWithHost(origin + "/admin/runs", PRIVATE_HOST);
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.get("Cache-Control"), "private, no-store");
    await failed.text();
  } finally {
    privatePageFixtures = false;
    reconciliationUnavailable = false;
  }
});

test("six private groups reuse existing capabilities and old bookmarks have only fixed internal targets", async () => {
  privatePageFixtures = true;
  try {
    for (const method of ["GET", "HEAD"]) {
      for (const [oldPath, expected] of [
        ["/admin/usage-models?days=30&days=7&redirect=https://attacker.invalid", "/admin/models?days=30"],
        ["/admin/usage-models/settings?next=//attacker.invalid", "/admin/settings"],
        ["/admin/usage-models/reconciliation?next=//attacker.invalid", "/admin/runs"],
      ]) {
        const response = await fetchWithHost(origin + oldPath, PRIVATE_HOST, { method });
        assert.equal(response.status, 302);
        assert.equal(response.headers.get("Location"), expected);
        assert.equal(response.headers.get("Cache-Control"), "private, no-store");
        await response.text();
      }
    }
    for (const path of ["/admin/accounts", "/admin/site", "/admin/settings"]) {
      const before = privateCalls.length;
      const denied = await fetch(origin + path);
      assert.equal(denied.status, 404);
      await denied.text();
      assert.equal(privateCalls.length, before);
      const response = await fetchWithHost(origin + path, PRIVATE_HOST);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      const html = await response.text();
      const main = html.match(/<main\b[\s\S]*?<\/main>/)![0];
      if (path.endsWith("accounts")) {
        assert.match(main, /合成管理员/);
        assert.match(main, /新增管理员/);
        assert.match(main, /我的账号/);
        assert.ok(privateCalls.slice(before).some(({ path }) => path === "/api/admin/accounts"));
        assert.doesNotMatch(main, /type="password"|<input/);
      } else if (path.endsWith("site")) {
        assert.match(main, /公开介绍/);
        assert.match(main, /保存网站资料/);
        assert.match(main, /受保护的展示配置/);
        assert.doesNotMatch(main, /name="(?:icp|publicSecurity|newsLicense)"/);
        assert.match(main, /<textarea/);
        assert.match(main, /id="site-about"/);
      } else {
        assert.match(main, /通知目的地/);
        assert.match(main, /付费请求上限/);
        assert.ok(privateCalls.slice(before).some(({ path }) => path === "/api/admin/settings"));
      }
    }
  } finally {
    privatePageFixtures = false;
  }
});

// TASK-0571: 访问概况 renders the overview contract — cards, both 30-day series, months, pages, sources, devices.
const visitDays = Array.from({ length: 30 }, (_, i) => {
  const day = new Date(Date.UTC(2026, 9, 9 + i)).toISOString().slice(0, 10);
  // TASK-1001: beacons that were not page views, per day; today's two show in the page header.
  const skipped = i === 29 ? { repeat_views: 41, machine_views: 6 } : { repeat_views: 0, machine_views: 0 };
  return { day, visitors: i < 20 ? null : 100 + i, page_views: i < 20 ? 0 : 300 + i, english_views: i < 20 ? 0 : 7, ...skipped };
});
const visitOverviewFixture = {
  generated_at: "2026-11-07T02:00:00Z",
  today: "2026-11-07",
  since: "2026-10-29",
  cards: {
    today: { visitors: 129, page_views: 329 },
    yesterday: { visitors: 128, page_views: 328 },
    week_average: { visitors: 125, page_views: 325, days: 7 },
    this_month: { visitors: 731, page_views: 2296 },
    last_month: { visitors: 412, page_views: 1200 },
  },
  days: visitDays,
  months: Array.from({ length: 12 }, (_, i) => ({
    month: `${2025 + Math.floor((11 + i) / 12)}-${String(((11 + i) % 12) + 1).padStart(2, "0")}`,
    visitors: i < 10 ? null : 400 + i,
    page_views: i < 10 ? 0 : 1000,
  })),
  pages: {
    week: [{ route: "/items/:id", path: "/items/visit-fixture", views: 88, title: "合成热门文章" }],
    month: [{ route: "/all", path: "/all", views: 140, title: null }],
  },
  sections: [{ route: "/all", views: 140 }],
  referrers: { week: [{ host: "baidu.com", views: 31 }], month: [{ host: "baidu.com", views: 60 }] },
  devices: [
    { device: "phone", views: 200, visitor_days: 90 },
    { device: "desktop", views: 100, visitor_days: 40 },
  ],
  interest: {
    since: "2026-10-30",
    week: {
      days: 7,
      item_views: 120,
      classified_views: 110,
      category: [{ key: "commodity_market", label: "合成市场分类", views: 60 }],
      mineral: [{ key: "铜", label: "铜", views: 45 }],
      company: [{ key: "zijin", label: "合成兴趣公司", views: 30 }],
      country: [{ key: "AR", label: "阿根廷", views: 25 }],
      page: [
        { key: "/topics/copper", label: "铜", views: 12 },
        { key: "/all", label: "/all", views: 9 },
      ],
      items: [{ article_id: "interest-fixture", title: "合成兴趣文章", category: "commodity_market", views: 40 }],
    },
    month: {
      days: 9,
      item_views: 150,
      classified_views: 130,
      category: [],
      mineral: [],
      company: [],
      country: [],
      page: [],
      items: [{ article_id: "gone-fixture", title: null, category: null, views: 3 }],
    },
  },
};

const swipeDeckFixture = {
  day: "2026-11-12",
  dealt: true,
  cards: [
    {
      position: 0,
      articleId: "synthetic-swipe-answered",
      kind: "near_pass",
      title: "合成已答卡片",
      preview: "合成导读一。",
      sourceName: "合成来源甲",
      category: null,
      discoveredAt: "2026-11-11T02:00:00.000Z",
      system: "selected",
      score: 67,
      threshold: 66,
      answer: { answer: "yes", reasons: [], revision: 1, at: "2026-11-12T01:00:00.000Z" },
    },
    {
      position: 1,
      articleId: "synthetic-swipe-open",
      kind: "near_miss",
      title: "合成待答卡片：某国修订矿业特许权费",
      preview: "合成导读二，新规按金属价格分档。",
      sourceName: "合成来源乙",
      category: null,
      discoveredAt: "2026-11-11T03:00:00.000Z",
      system: "kept",
      score: 63,
      threshold: 64,
      answer: null,
    },
    {
      position: 2,
      articleId: "synthetic-swipe-blocked",
      kind: "blocked",
      title: "合成被拦下的卡片",
      preview: "合成导读三。",
      sourceName: "合成来源丙",
      category: null,
      discoveredAt: null,
      system: "blocked",
      score: null,
      threshold: null,
      answer: null,
    },
  ],
  summary: { days: 3, answered: 41, no: 12, yes: 22, star: 7, missed: 4, extra: 2, widened: 5 },
};

test("刷卡校准台 shows the first unanswered card, its question, the three answers and the week, privately", async () => {
  privatePageFixtures = true;
  try {
    const res = await fetchWithHost(origin + "/admin/swipe", PRIVATE_HOST);
    assert.equal(res.status, 200);
    const html = (await res.text()).replace(/<script\b[\s\S]*?<\/script>/g, "");
    for (const text of [
      "刷卡校准台",
      "这条值不值得全球矿业投资者看？",
      "合成待答卡片：某国修订矿业特许权费",
      "差一点进精选",
      "收进“全部”，未进精选（",
      "← 不相关",
      "可以看看 →",
      "必须看 ↑",
      "很重要",
      "与矿业无关",
      "↶ 撤销",
      "您认为必须看、系统没选进精选",
    ])
      assert.ok(html.includes(text), text);
    // One of three is answered; the answered card and the one after the current are not on the table.
    assert.match(html, /今天 <b[^>]*>1<\/b>/);
    assert.ok(!html.includes("合成已答卡片"));
    assert.ok(!html.includes("合成被拦下的卡片"));
    assert.match(html, /共答 (?:<!-- -->)?41/);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
    const reader = await fetch(origin + "/admin/swipe");
    assert.notEqual(reader.status, 200, "the public host never serves the admin page");
  } finally {
    privatePageFixtures = false;
  }
});

test("法规文书 lists documents with their state and the owner's controls, privately (TASK-0610)", async () => {
  privatePageFixtures = true;
  try {
    const res = await fetchWithHost(origin + "/admin/policies", PRIVATE_HOST);
    assert.equal(res.status, 200);
    const html = await res.text();
    for (const text of ["法规文书", "合成矿业法修正案", "Ley sintética de minería", "合成环保条例", "已下架", "已暂停更新", "按标题或编号查找"])
      assert.ok(html.includes(text), text);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
    const reader = await fetch(origin + "/admin/policies");
    assert.notEqual(reader.status, 200, "the public host never serves the admin page");
  } finally {
    privatePageFixtures = false;
  }
});

test("访问概况 renders the overview contract as the dark screen: figures, globe, charts and lists, privately", async () => {
  privatePageFixtures = true;
  try {
    const res = await fetchWithHost(origin + "/admin/visits", PRIVATE_HOST);
    assert.equal(res.status, 200);
    const html = await res.text();
    for (const text of [
      // TASK-0623: the page is a dark screen in reader language; the same figures as before.
      "今天来了多少人",
      "昨天全天",
      "近 7 天平均每天来的人",
      "本月来过的人（月活）",
      "读者在看哪些国家的矿业",
      "每天的访客",
      "每天的浏览量",
      "每月来过的人",
      "每分钟自动更新",
      "合成热门文章",
      "baidu.com",
      "手机",
      "统计自 2026-10-29 起",
      // TASK-0596: 读者兴趣记录 under the same page, last 7 days by default.
      "读者兴趣记录",
      "记录自 2026-10-30 起",
      "合成市场分类",
      "合成兴趣公司",
      "阿根廷",
      "专题 · 铜",
      "全部矿业动态",
      "合成兴趣文章",
    ])
      assert.ok(html.includes(text), text);
    assert.match(html, />129</);
    assert.match(html, />731</);
    assert.match(html, /67(?:<!-- -->)?%/);
    assert.match(
      html,
      /今天没算进来：同一页重复打开 (?:<!-- -->)?<span class="num">41<\/span>(?:<!-- -->)? 次，机器(?:<!-- -->)? (?:<!-- -->)?<span class="num">6<\/span>/,
    );
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
    const reader = await fetch(origin + "/admin/visits");
    assert.notEqual(reader.status, 200, "the public host never serves the admin page");
  } finally {
    privatePageFixtures = false;
  }
});

test("site information page loads its real contract and keeps protected fields outside the edit form", async () => {
  privatePageFixtures = true;
  try {
    const res = await fetchWithHost(origin + "/admin/site", PRIVATE_HOST);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /合成网站资料介绍/);
    assert.match(html, /保存网站资料/);
    const form = html.match(/<form\b[^>]*class="space-y-5"[\s\S]*?<\/form>/)?.[0];
    assert.ok(form);
    assert.doesNotMatch(form, /ICP备案|公安联网备案|新闻信息服务许可证/);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  } finally {
    privatePageFixtures = false;
  }
});

test("model dialog keeps the reason across edits, traps keyboard focus and restores its trigger on desktop and mobile", async () => {
  const executablePath = [
    process.env.E2E_BROWSER_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/opt/google/chrome/chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    chromium.executablePath(),
  ].find((file) => file && existsSync(file));
  assert.ok(executablePath);
  const browser = await chromium.launch({
    executablePath,
    args: ["--disable-background-networking", "--disable-component-update", "--host-resolver-rules=MAP private.localhost 127.0.0.1"],
  });
  const privateOrigin = origin.replace("127.0.0.1", "private.localhost");
  privatePageFixtures = true;
  try {
    for (const viewport of [
      { width: 1440, height: 1000 },
      { width: 390, height: 844 },
    ]) {
      const context = await browser.newContext({ viewport, serviceWorkers: "block", reducedMotion: "reduce" });
      await context.route("**/*", (route) => (new URL(route.request().url()).origin === privateOrigin ? route.continue() : route.abort("blockedbyclient")));
      const page = await context.newPage();
      await page.goto(`${privateOrigin}/admin/models`, { waitUntil: "networkidle" });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "admin page must not overflow the viewport");
      const trigger = page.getByRole("button", { name: "添加接入", exact: true });
      await trigger.click();
      const dialog = page.getByRole("dialog", { name: "添加模型接入" });
      const first = dialog.getByRole("textbox", { name: "接入名称", exact: true });
      await expect(first).toBeFocused();
      const reason = dialog.getByRole("textbox", { name: "原因（写进审计记录）", exact: true });
      await reason.fill("合成界面测试，不保存配置");
      await first.fill("备用模型");
      await dialog.getByRole("textbox", { name: "供应商模型标识", exact: true }).fill("synthetic-model");
      await expect(reason).toHaveValue("合成界面测试，不保存配置");
      await first.focus();
      await page.keyboard.press("Shift+Tab");
      const last = dialog.getByRole("button", { name: "保存接入", exact: true });
      await expect(last).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(first).toBeFocused();
      await dialog
        .locator("label")
        .filter({ hasText: "原因（写进审计记录）" })
        .click({ position: { x: 10, y: 5 } });
      await expect(reason).toBeFocused();
      await expect(dialog).toHaveCSS("opacity", "1");
      await page.screenshot({ path: `.verify/admin-model-${viewport.width}.png` });
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
      const audit = await page.goto(`${privateOrigin}/admin/audit`);
      assert.equal(audit?.headers()["x-accel-buffering"], "no");
      await page.getByRole("textbox", { name: "按操作筛选" }).fill("source.");
      await page.getByRole("textbox", { name: "按对象筛选" }).fill("source:fixture");
      await page.getByRole("button", { name: "筛选", exact: true }).click();
      await expect(page).toHaveURL(/action=source\.&subject=source%3Afixture/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await context.close();
    }
  } finally {
    privatePageFixtures = false;
    await browser.close();
  }
});

test("owner can add an arbitrary model, test it and choose it for a text step without a code change", { timeout: 45000 }, async (t) => {
  const executablePath = [
    process.env.E2E_BROWSER_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/opt/google/chrome/chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    chromium.executablePath(),
  ].find((file) => file && existsSync(file));
  assert.ok(executablePath);
  const browser = await chromium.launch({
    executablePath,
    args: ["--disable-background-networking", "--disable-component-update", "--host-resolver-rules=MAP private.localhost 127.0.0.1"],
  });
  t.after(() => browser.close());
  privatePageFixtures = true;
  modelJourney = { connection: null, route: "default", revision: 0, commands: [] };
  try {
    const privateOrigin = origin.replace("127.0.0.1", "private.localhost");
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block", reducedMotion: "reduce" });
    await context.route("**/*", (route) => (new URL(route.request().url()).origin === privateOrigin ? route.continue() : route.abort("blockedbyclient")));
    const page = await context.newPage();
    await page.goto(`${privateOrigin}/admin/models`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "添加接入", exact: true }).click();
    const form = page.getByRole("dialog", { name: "添加模型接入" });
    await form.getByRole("textbox", { name: "接入名称", exact: true }).fill("我的模型");
    await form.getByRole("textbox", { name: "HTTPS 接口地址", exact: true }).fill("https://provider.invalid/v1");
    await form.getByRole("textbox", { name: "供应商模型标识", exact: true }).fill("custom-version-2026");
    await form.getByLabel("API 密钥", { exact: true }).fill("synthetic-browser-only");
    await form.getByRole("textbox", { name: "输入价格", exact: true }).fill("1.2");
    await form.getByRole("textbox", { name: "输出价格", exact: true }).fill("3.4");
    await form.getByRole("textbox", { name: "官方计费依据网址", exact: true }).fill("https://provider.invalid/pricing");
    await form.getByRole("checkbox", { name: "支持图片输入" }).check();
    await form.getByRole("textbox", { name: "原因（写进审计记录）", exact: true }).fill("新增自选模型");
    await form.getByRole("button", { name: "保存接入", exact: true }).click();
    await expect(form).toBeHidden();
    await page.getByRole("button", { name: "测试连接", exact: true }).click();
    await page.getByRole("dialog", { name: "测试模型连接" }).getByRole("button", { name: "发起测试", exact: true }).click();
    await expect(page.getByText("最近连接测试：连接通过", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "切换", exact: true }).click();
    const switcher = page.getByRole("dialog", { name: "切换模型：整理文章结构" });
    await switcher.getByRole("combobox").selectOption(modelJourney.connection!.key);
    await switcher.getByRole("textbox", { name: "原因（写进审计记录）", exact: true }).fill("使用已测试的新版本");
    await switcher.getByRole("button", { name: "切换", exact: true }).click();
    await expect(switcher).toBeHidden();
    await expect(page.getByText("我的模型 · custom-version-2026", { exact: true })).toBeVisible();
    const assigned = modelJourney.commands.find((command) => command.path === "/api/admin/model-routes/structure");
    assert.equal(assigned?.body.emergency_confirmed, false);
    assert.equal(assigned?.body.evaluation_id, null);
    assert.equal(modelJourney.route, modelJourney.connection!.key);
    await page.getByRole("button", { name: "复制配置", exact: true }).click();
    const copy = page.getByRole("dialog", { name: "添加模型接入" });
    await expect(copy.getByLabel("API 密钥", { exact: true })).toHaveValue("");
    await expect(copy.getByRole("textbox", { name: "供应商模型标识", exact: true })).toHaveValue("custom-version-2026");
  } finally {
    modelJourney = null;
    privatePageFixtures = false;
  }
});

test("content diagnostics distinguish current grouping from nomination and keep manual review visible on mobile and desktop", { timeout: 30000 }, async () => {
  const { browserExecutable } = await import("./browser.ts");
  const browser = await chromium.launch({
    executablePath: browserExecutable(),
    args: ["--disable-background-networking", "--disable-component-update", "--host-resolver-rules=MAP private.localhost 127.0.0.1"],
  });
  const privateOrigin = origin.replace("127.0.0.1", "private.localhost");
  privatePageFixtures = true;
  try {
    for (const width of [390, 1440]) {
      const context = await browser.newContext({ viewport: { width, height: 1000 }, serviceWorkers: "block", reducedMotion: "reduce" });
      try {
        await context.route("**/*", (route) => (new URL(route.request().url()).origin === privateOrigin ? route.continue() : route.abort("blockedbyclient")));
        const page = await context.newPage();
        groupingView = "pending";
        await page.goto(`${privateOrigin}/admin/content/grouping-fixture`);
        await expect(page.getByText("等待归组确认", { exact: true })).toBeVisible();
        await expect(page.getByText("达到评分门槛", { exact: true })).toHaveCount(2);
        await expect(page.getByText("材料已修订，人工归属待复核", { exact: true })).toBeVisible();
        const steps = await page.locator("h3").allTextContents();
        assert.ok(steps.indexOf("事件归组") < steps.indexOf("公开"));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        groupingView = "complete";
        await page.reload();
        await expect(page.getByText("当前修订已确认", { exact: true })).toBeVisible();
        await expect(page.getByText("没有新增信息，不重复占据精选", { exact: true })).toBeVisible();
        groupingView = "failed";
        await page.reload();
        await expect(page.getByText("当前归组失败", { exact: true })).toBeVisible();
        await expect(page.getByText("归组答案缺少一个候选，等待修复后重试", { exact: true })).toBeVisible();
        groupingView = "legacy";
        await page.reload();
        await expect(page.getByText("尚无当前修订的归组诊断，不根据旧归组时间推定已完成。", { exact: true })).toBeVisible();
        await expect(page.getByText("当前修订已确认", { exact: true })).toHaveCount(0);
      } finally {
        await context.close();
      }
    }
  } finally {
    privatePageFixtures = false;
    groupingView = "pending";
    await browser.close();
  }
});

test("source coverage view survives refresh and back navigation without losing target filters", { timeout: 30000 }, async () => {
  const { browserExecutable } = await import("./browser.ts");
  const browser = await chromium.launch({
    executablePath: browserExecutable(),
    args: ["--disable-background-networking", "--disable-component-update", "--host-resolver-rules=MAP private.localhost 127.0.0.1"],
  });
  privatePageFixtures = true;
  const privateOrigin = origin.replace("127.0.0.1", "private.localhost");
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block", reducedMotion: "reduce" });
    await context.route("**/*", (route) => (new URL(route.request().url()).origin === privateOrigin ? route.continue() : route.abort("blockedbyclient")));
    const page = await context.newPage();
    await page.goto(`${privateOrigin}/admin/sources/targets?country=CN&q=${encodeURIComponent("矿山")}&view=coverage`);
    await expect(page.getByRole("button", { name: "覆盖与缺口", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("heading", { name: "矿业资讯覆盖" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "矿业资讯覆盖" })).toBeVisible();
    await page.getByRole("button", { name: "原表明细", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "搜索原表目标" })).toHaveValue("矿山");
    await expect(page.getByRole("combobox", { name: "国家筛选" })).toHaveValue("CN");
    await page.goBack();
    await expect(page.getByRole("heading", { name: "矿业资讯覆盖" })).toBeVisible();
    coverageUnavailable = true;
    await page.reload();
    await expect(page.getByText("覆盖记录暂时无法读取，请稍后刷新。", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "矿业资讯覆盖" })).toHaveCount(0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await context.close();
  } finally {
    coverageUnavailable = false;
    privatePageFixtures = false;
    await browser.close();
  }
});

test("usage price editor preserves, edits and removes cache windows without clipping shortened dates", async () => {
  const browser = await chromium.launch({
    executablePath: browserExecutable(),
    args: ["--disable-background-networking", "--host-resolver-rules=MAP private.localhost 127.0.0.1"],
  });
  const privateOrigin = origin.replace("127.0.0.1", "private.localhost");
  privatePageFixtures = true;
  try {
    for (const width of [1440, 390]) {
      const price = privateSchemas.UsagePrice.parse({
        service: "fixture-price",
        model: "price-model",
        configuration_hash: "a".repeat(64),
        currency: "CNY",
        input_per_million_micros: "2000000",
        cache_hit_input_per_million_micros: "40000",
        output_per_million_micros: "8000000",
        per_request_micros: null,
        max_request_micros: null,
        image_input_token_bound: null,
        protocol_input_token_allowance: 0,
        basis_url: "https://example.invalid/pricing",
        observed_on: "2026-10-23",
        valid_until: "2026-10-25",
        rate_windows: [
          {
            starts_at: "2026-10-25T00:00:00Z",
            ends_at: "2026-10-25T04:00:00Z",
            input_per_million_micros: "1000000",
            cache_hit_input_per_million_micros: "20000",
            output_per_million_micros: "4000000",
          },
        ],
      });
      usagePriceJourney = { record: { id: "fixture", version: 1, price, updated_at: "2026-10-23T00:00:00Z" }, saved: [] };
      const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: "block", reducedMotion: "reduce" });
      await context.route("**/*", (route) => (new URL(route.request().url()).origin === privateOrigin ? route.continue() : route.abort("blockedbyclient")));
      const page = await context.newPage();
      await page.goto(`${privateOrigin}/admin/settings`, { waitUntil: "networkidle" });
      await page.getByText("复核价格 · price-model", { exact: true }).click();
      const form = page.locator("details").filter({ has: page.getByText("复核价格 · price-model", { exact: true }) });
      await expect(form.getByLabel("缓存命中输入单价（元 / 百万 token）")).toHaveValue("0.04");
      const save = async () => {
        await form.getByRole("button", { name: "核对并保存价格", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "确认当前计费依据" });
        await dialog.getByLabel("原因（写进审计记录）").fill("合成价格回归，无真实调用");
        await dialog.getByRole("button", { name: "确认有效价格", exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect(form).not.toHaveAttribute("open", "");
        await page.getByText("复核价格 · price-model", { exact: true }).click();
      };
      await save();
      assert.deepEqual(usagePriceJourney.saved[0], price);
      await form.getByLabel("价格有效至").fill("2026-10-24");
      await form.getByRole("button", { name: "核对并保存价格", exact: true }).click();
      await expect(form.getByRole("alert")).toContainText("不会自动裁剪时段");
      assert.equal(usagePriceJourney.saved.length, 1);
      await expect(form.getByLabel("时段1 结束（UTC）", { exact: true })).toHaveValue("2026-10-25T04:00:00Z");
      await form.getByLabel("价格有效至").fill("2026-10-25");
      for (const [label, value] of [
        ["开始（UTC）", "2026-10-25T01:00:00Z"],
        ["结束（UTC）", "2026-10-25T05:00:00Z"],
        ["输入（元 / 百万 token）", "0.8"],
        ["缓存命中（元 / 百万 token）", "0.01"],
        ["输出（元 / 百万 token）", "3.2"],
      ])
        await form.getByLabel(`时段1 ${label}`).fill(value!);
      await form.getByLabel("缓存命中输入单价（元 / 百万 token）").fill("0");
      await save();
      assert.equal(usagePriceJourney.record.price.cache_hit_input_per_million_micros, "0");
      assert.deepEqual(usagePriceJourney.record.price.rate_windows![0], {
        starts_at: "2026-10-25T01:00:00Z",
        ends_at: "2026-10-25T05:00:00Z",
        input_per_million_micros: "800000",
        cache_hit_input_per_million_micros: "10000",
        output_per_million_micros: "3200000",
      });
      await form.getByRole("button", { name: "删除时段1", exact: true }).click();
      await form.getByLabel("缓存命中输入单价（元 / 百万 token）").fill("");
      await save();
      assert.deepEqual(usagePriceJourney.record.price.rate_windows, []);
      assert.equal(usagePriceJourney.record.price.cache_hit_input_per_million_micros, null);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      await context.close();
    }
  } finally {
    usagePriceJourney = null;
    privatePageFixtures = false;
    await browser.close();
  }
});
