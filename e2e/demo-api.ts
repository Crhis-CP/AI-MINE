// Local demo API for the reader site: serves the synthetic data in e2e/demo-reader.ts so the production web
// build can be run, screenshotted and reviewed without a database, models or credentials. Read-only, loopback only.
//
//   node e2e/demo-api.ts            # http://127.0.0.1:3001
//   DEMO_API_PORT=3101 node e2e/demo-api.ts
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { PolicyReportList, PolicyReportQuery } from "@amp/contracts/http/public";
import { storyAnswer } from "@amp/backend/publication/v3-stories";
import { V3FeedQuery, V3Milestones, V3MilestonesQuery, V3NewsMapQuery, V3StoriesQuery, V3Story, V3TimelineQuery } from "@amp/contracts/http/v3";
import { canonicalCategoryFilter, isCategoryKey, isChannelKey } from "@amp/contracts/taxonomy";
import { addDays, beijingDate } from "@amp/contracts/time";
import type { z } from "zod";
import {
  demoContentVersion,
  demoDailyArchive,
  demoDailyIndex,
  demoDailyLatestPage,
  demoDailyReport,
  demoHot,
  demoPolicies,
  demoPolicyScope,
  demoInformation,
  demoJurisdictions,
  demoMeta,
  demoMetalPrices,
  demoNewsMap,
  demoPool,
  demoStats,
  demoSuggestions,
  demoTimeline,
  demoV3Feed,
  demoV3NewsMap,
  demoV3Timeline,
  demoItemDetail,
  demoStory,
  DEMO_ITEMS,
} from "./demo-reader.ts";
import { DEMO_LAWS, demoLawBrief, demoLawRuleSet } from "./demo-laws.ts";
import { demoReviewComparison, demoReviewHistory, demoReviewPolicy, demoReviewReading } from "./demo-policy.ts";
import { demoTopic, demoTopics } from "./demo-topics.ts";
import { v3FromSite, v3StoriesFrom } from "../apps/web/tests/v3-from-site.ts";
import { FIXED_TIME } from "./time.ts";
import { readFileSync } from "node:fs";
import {
  type ChangelogCopyEdit,
  type ChangelogRelease,
  mergeReleaseRecords,
  publishedNoteRewrite,
  readerChangelogCopy,
  validateChangelog,
  validateReleaseNote,
} from "@amp/backend/site/meta";

/**
 * The changelog as readers will see it after the next release: the history file, the 2026-11-06 major update in its
 * reader copy (its registered record lives only on the production server), and the release note: in its reader copy at
 * the moment it went live once published and rewritten, else as it will register (at a sample time).
 */
function demoChangelog() {
  const file = (name: string) => JSON.parse(readFileSync(new URL(`../industry/${name}`, import.meta.url), "utf8"));
  const edits = file("changelog-copy-edits.json") as ChangelogCopyEdit[];
  const major = edits.find((edit) => edit.copy?.version === "2026.11");
  if (!major?.copy?.kind) throw new Error("the 2026.11 reader copy is missing");
  const shipped = { date: major.date, time: major.time, kind: major.copy.kind, version: major.copy.version, title: major.copy.title, body: major.copy.body };
  const note = validateReleaseNote(file("release-note.json").note);
  const published = publishedNoteRewrite(note, edits);
  const pending = { ...note, date: published?.date ?? "2026-11-07", time: published?.time ?? "09:30" };
  const record = (release: ChangelogRelease) => ({ sha: "0".repeat(40), publishedAt: `${release.date}T00:00:00.000Z`, noteHash: "0".repeat(64), release });
  return readerChangelogCopy(mergeReleaseRecords(validateChangelog(file("changelog.json")), [record(shipped), record(pending)]), edits);
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

/**
 * A v3 list read (the rewritten home page and 全部动态): the query is checked by the contract the real API uses, so a
 * request the real API refuses is refused here too, in the same problem shape. A retired category reads as its
 * successor, as on the real API. The demo never issues a cursor, so one is refused, as is a topic there is none of; a
 * topic's list is the whole of the demo's, as its page is.
 */
function sendV3<Q extends z.ZodType>(res: ServerResponse, params: URLSearchParams, query: Q, answer: (q: z.output<Q>) => unknown) {
  const problem = (message: string) => send(res, 400, { code: "invalid_request", message, request_id: "demo" });
  const parsed = query.safeParse(Object.fromEntries(params));
  if (!parsed.success) return problem("查询条件不符合接口契约");
  const q = parsed.data as z.output<Q> & { category?: string; topic?: string; cursor?: string };
  if (q.topic && !demoTopic(q.topic)) return problem("没有这个主题");
  if (q.cursor) return problem("游标无效");
  return send(res, 200, answer(q.category ? { ...q, category: canonicalCategoryFilter(q.category) ?? q.category } : q));
}

/** The event as the rewritten pages read it, mapped from the same synthetic detail by the real API's own function. */
function demoV3Story(id: string) {
  const detail = demoStory(id);
  return detail && V3Story.parse({ content_version: demoContentVersion.version, generated_at: FIXED_TIME, ...storyAnswer(detail.publicId, detail, 1) });
}

/** The days the demo's event names as coming, for the home page's list of them. */
function demoV3Milestones({ days, limit }: z.output<typeof V3MilestonesQuery>) {
  const today = beijingDate(new Date(FIXED_TIME)),
    story = demoV3Story("demo-story-guidance")!;
  const items = story.next.flatMap(({ day, ...step }) =>
    day && (day.end ?? day.start) >= today && day.start <= addDays(today, days) ? [{ ...step, day, event: { id: story.id, title: story.title } }] : [],
  );
  return V3Milestones.parse({ content_version: demoContentVersion.version, generated_at: FIXED_TIME, today, items: items.slice(0, limit) });
}

/** Answers the public reader reads the demo pages need; everything else is a plain 404, never a write. */
export function demoReaderApi(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://demo.invalid");
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { code: "read_only_demo" });
  const q = url.searchParams;
  const channel = q.get("channel"),
    category = q.get("category");
  const filters = { channel: isChannelKey(channel) ? channel : "all", category: isCategoryKey(category) ? category : null };
  switch (url.pathname) {
    case "/api/health":
      return send(res, 200, { ok: true });
    case "/api/site/meta":
      return send(res, 200, demoMeta);
    case "/api/site/changelog":
      return send(res, 200, demoChangelog());
    case "/api/site/content-version":
      return send(res, 200, demoContentVersion);
    case "/api/site/timeline":
      return send(res, 200, demoTimeline(filters));
    case "/api/site/pool":
      return send(
        res,
        200,
        demoPool({ ...filters, q: q.get("q"), tab: q.get("tab") === "relevance" ? "relevance" : "time", jurisdiction: q.get("jurisdiction") }),
      );
    case "/api/site/stats":
      return send(res, 200, demoStats);
    case "/api/site/information":
      return send(res, 200, demoInformation);
    case "/api/site/search/suggestions":
      return send(res, 200, demoSuggestions);
    case "/api/site/news-map": {
      const window = q.get("window") ?? "7d";
      return window === "1d" || window === "7d" || window === "30d" ? send(res, 200, demoNewsMap(window)) : send(res, 400, { code: "invalid_request" });
    }
    case "/api/site/jurisdictions":
      return send(res, 200, demoJurisdictions);
    case "/api/site/items/saved":
      return send(res, 200, { items: DEMO_ITEMS.filter((item) => (q.get("ids") ?? "").split(",").includes(item.id)), unavailableIds: [] });
    case "/api/site/hot":
      return send(res, 200, demoHot);
    case "/api/site/metal-prices":
      return send(res, 200, demoMetalPrices);
    case "/api/site/reports/daily":
      return send(res, 200, { items: demoDailyArchive });
    case "/api/site/reports/daily/latest-page":
      return send(res, 200, demoDailyLatestPage);
    case "/api/site/policies":
      return send(
        res,
        200,
        demoPolicies({
          jurisdiction: q.get("jurisdiction") || undefined,
          theme: q.get("theme") || undefined,
          nature: q.get("nature") || undefined,
          stage: q.get("stage") || undefined,
          q: q.get("q") || undefined,
          page: Number.parseInt(q.get("page") ?? "1", 10) || 1,
          page_size: Number.parseInt(q.get("page_size") ?? "20", 10) || 20,
        }),
      );
    case "/api/site/topics":
      return send(res, 200, demoTopics);
    case "/api/site/policies/scope":
      return send(res, 200, demoPolicyScope);
    // The demo has no weekly or monthly law report yet: the page says so.
    case "/api/site/policies/reports":
      return sendV3(res, q, PolicyReportQuery, ({ page, page_size }) =>
        PolicyReportList.parse({
          generated_at: FIXED_TIME,
          content_version: demoContentVersion.version,
          status: "empty",
          items: [],
          page,
          page_size,
          total: 0,
          has_more: false,
        }),
      );
    case "/api/v3/timeline":
      return sendV3(res, q, V3TimelineQuery, demoV3Timeline);
    case "/api/v3/feed":
      return sendV3(res, q, V3FeedQuery, demoV3Feed);
    case "/api/v3/news-map":
      return sendV3(res, q, V3NewsMapQuery, (query) => demoV3NewsMap(query.window));
    case "/api/v3/stories":
      return sendV3(res, q, V3StoriesQuery, ({ ids }) => ({
        ...v3StoriesFrom(ids, demoV3Story, new Date(FIXED_TIME)),
        content_version: demoContentVersion.version,
      }));
    case "/api/v3/milestones":
      return sendV3(res, q, V3MilestonesQuery, demoV3Milestones);
  }
  if (Object.hasOwn(DEMO_LAWS, url.pathname)) {
    const read = DEMO_LAWS[url.pathname as keyof typeof DEMO_LAWS];
    return sendV3(res, q, read.query as z.ZodType, read.answer as (q: unknown) => unknown);
  }
  const law = url.pathname.match(/^\/api\/v3\/policies\/(?:rule-sets\/([\w-]+)|([\w-]+)\/brief)$/);
  if (law) {
    const body = law[1] ? demoLawRuleSet(law[1], q) : demoLawBrief(law[2]!);
    return body ? send(res, 200, body) : send(res, 404, { code: "not_found", message: "演示数据里没有这一份", request_id: "demo" });
  }
  const daily = url.pathname.match(/^\/api\/site\/reports\/daily\/(?:(navigation|months)\/)?([\d-]+)$/);
  if (daily) {
    const [, list, key = ""] = daily;
    if (list === "navigation") return send(res, 200, { items: demoDailyIndex });
    if (list === "months") return send(res, 200, { items: demoDailyIndex.filter((entry) => entry.key.startsWith(key)) });
    const report = demoDailyReport(key);
    return report ? send(res, 200, report) : send(res, 404, { code: "not_in_demo" });
  }
  const topic = url.pathname.match(/^\/api\/site\/topics\/([\w-]+)$/);
  if (topic) {
    const page = demoTopic(topic[1] ?? "");
    return page ? send(res, 200, page) : send(res, 404, { code: "not_found" });
  }
  const policy = url.pathname.match(/^\/api\/site\/policies\/([\w-]+)(?:\/(reading|history|compare))?$/);
  if (policy) {
    const [, id = "", part] = policy;
    const body =
      part === "reading"
        ? demoReviewReading(
            id,
            q.get("expression_id"),
            q.get("document_revision_id"),
            q.get("cursor"),
            Math.min(50, Math.max(1, Number.parseInt(q.get("limit") ?? "20", 10) || 20)),
          )
        : part === "history"
          ? demoReviewHistory(id)
          : part === "compare"
            ? demoReviewComparison(id, q.get("from"), q.get("to"))
            : demoReviewPolicy(id, q.get("expression_id"));
    return body ? send(res, 200, body) : send(res, 404, { code: "not_in_demo" });
  }
  const story = url.pathname.startsWith("/api/site/stories/") ? demoStory(decodeURIComponent(url.pathname.slice("/api/site/stories/".length))) : null;
  if (story) return send(res, 200, story);
  const v3Id = url.pathname.match(/^\/api\/v3\/stories\/([^/]+)$/)?.[1],
    v3Event = v3Id ? demoV3Story(decodeURIComponent(v3Id)) : null;
  if (v3Event) return send(res, 200, v3Event);
  // The rewritten article page reads the v3 detail; the demo's site detail stands for it, as in the web tests.
  const v3Item = url.pathname.startsWith("/api/v3/items/") ? demoItemDetail(decodeURIComponent(url.pathname.slice("/api/v3/items/".length))) : null;
  if (v3Item) return send(res, 200, { ...v3FromSite(v3Item, new Date(FIXED_TIME)), content_version: demoContentVersion.version });
  const detail = url.pathname.startsWith("/api/site/items/") ? demoItemDetail(decodeURIComponent(url.pathname.slice("/api/site/items/".length))) : null;
  if (detail) return send(res, 200, detail);
  return send(res, 404, { code: "not_in_demo" });
}

export function startDemoReaderApi(port = Number(process.env.DEMO_API_PORT ?? 3001), host = "127.0.0.1") {
  if (!["127.0.0.1", "::1", "localhost"].includes(host)) throw new Error("The demo API listens on loopback only");
  const server = createServer(demoReaderApi);
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address() as { port: number };
      resolve({
        url: `http://${host}:${address.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

if (import.meta.main) {
  const { url } = await startDemoReaderApi();
  console.log(`Demo reader API (synthetic data only) at ${url}`);
}
