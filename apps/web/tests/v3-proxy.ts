// Test support (TASK-0904): a pass-through in front of a test's synthetic API that also answers the public v3 reads
// the rewritten article page makes, from the same synthetic site answers. Point the web server's API_BASE_URL at it
// and a test written for the old article page reads the same item, lists and errors on the rewritten one.
//   /api/v3/items/:id                    ← /api/site/items/:id?readingGroups=reports-v1   (v3-from-site.ts)
//   /api/v3/facts/:id/reports            ← /api/site/groups/:id/reports?scope=all
//   /api/v3/report-groups/:id/reports    ← /api/site/report-groups/:id/reports
//   /api/v3/stories/:id                  ← /api/site/stories/:id   (v3-from-site.ts; a merged event's 308 goes along)
//   /api/v3/stories?ids=                 ← /api/site/stories/:id for each, a merged one's 308 followed; a failure of one that
//                                          is not a 404 fails them all
//   /api/v3/stories/:id/followups        ← /api/site/stories/:id/followups
// The list pages (TASK-0908):
//   /api/v3/timeline                     ← /api/site/timeline (featured_started from /api/site/stats on an empty first page)
//   /api/v3/feed                         ← /api/site/pool?readingGroups=reports-v1 (featured → selected)
//   /api/v3/news-map                     ← /api/site/news-map
//   /api/v3/stories/:id/developments     ← /api/site/stories/:id/developments
//   /api/v3/milestones                   ← the test's own answer where it has one (its 404 is no days ahead): the site has no such read
// A group read's list filters go along to the site's group read as they are.
// Every other request, and every answer that is not a 200, passes through unchanged.
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { v3FeedFromSite, v3FromSite, v3ListItemFromSite, v3StoriesFrom, v3StoryFromSite, v3TimelineFromSite } from "./v3-from-site.ts";

// biome-ignore lint/suspicious/noExplicitAny: synthetic answers are whatever the test wrote.
type Json = any;

const report = (r: Json) => ({
  id: r.id,
  title: r.title,
  guide: r.summary ?? null,
  publisher: { id: r.source?.id ?? "source", name: r.source?.name ?? "", first_party: !!r.source?.firstParty },
  source_kind: r.source?.kind ?? "rss",
  published_time: r.sourceTime ?? null,
  timeline_at: r.timelineAt,
  original_url: r.originalUrl ?? r.links?.original ?? "https://source.invalid/",
  featured: !!r.selected,
});

type Route = {
  site: (match: RegExpExecArray, search: URLSearchParams) => string;
  convert: (body: Json, match: RegExpExecArray, search: URLSearchParams, extra: Json) => Json;
  /** A second site read the conversion needs, or null; its body (null when it failed) is `extra`. */
  extra?: (body: Json, search: URLSearchParams) => string | null;
  /** The list reads keep the site answer's shared-cache headers, as the real v3 lists carry the site lists' release deadline. */
  cache?: boolean;
};

/** The v3 query as the site reads it: `featured` is the site's `selected`, `limit` is the site's own default. */
function siteQuery(q: URLSearchParams, add: Record<string, string> = {}) {
  const out = new URLSearchParams(add);
  // The position (page, cursor) last, as the old pages asked.
  const last = (key: string) => (key === "page" || key === "cursor" ? 1 : 0);
  for (const [key, value] of [...q].sort(([a], [b]) => last(a) - last(b))) {
    if (key === "limit") continue;
    if (key === "lean") out.set("lean", "1");
    else out.set(key === "featured" ? "selected" : key, value);
  }
  return out;
}
const unfiltered = (q: URLSearchParams) => !["category", "tag", "topic", "jurisdiction", "cursor"].some((key) => q.get(key));
const ROUTES: Array<[RegExp, Route]> = [
  [/^\/api\/v3\/items\/([^/]+)$/, { site: (m) => `/api/site/items/${m[1]}?readingGroups=reports-v1`, convert: (body) => v3FromSite(body) }],
  [
    /^\/api\/v3\/facts\/([^/]+)\/reports$/,
    {
      site: (m, q) => `/api/site/groups/${m[1]}/reports?${siteQuery(q, { scope: "all" })}`,
      convert: (body, m) => list(body, m[1]!),
    },
  ],
  [
    /^\/api\/v3\/report-groups\/([^/]+)\/reports$/,
    {
      site: (m, q) => `/api/site/report-groups/${m[1]}/reports${q.size ? `?${siteQuery(q)}` : ""}`,
      convert: (body, m) => list(body, m[1]!),
    },
  ],
  [
    /^\/api\/v3\/timeline$/,
    {
      // As the real read asks the site (packages/backend/src/publication/v3-lists.ts): reading groups, the news channel.
      site: (_m, q) => `/api/site/timeline?${siteQuery(q, { readingGroups: "reports-v1", channel: "news" })}`,
      cache: true,
      extra: (body, q) => ((body.cards ?? []).length === 0 && unfiltered(q) ? "/api/site/stats" : null),
      convert: (body, _m, _q, stats) => v3TimelineFromSite(body, stats && typeof stats.selected === "number" ? stats.selected > 0 : null),
    },
  ],
  [
    /^\/api\/v3\/feed$/,
    {
      site: (_m, q) => `/api/site/pool?${siteQuery(q, { readingGroups: "reports-v1" })}`,
      cache: true,
      // A test written before reading groups answers the pool's flat items only: each is a card of its own.
      convert: (body) =>
        v3FeedFromSite(body.cards ? body : { ...body, cards: (body.items ?? []).map((item: Json) => ({ key: item.id, anchorAt: item.timelineAt, item })) }),
    },
  ],
  [
    /^\/api\/v3\/news-map$/,
    {
      site: (_m, q) => `/api/site/news-map?${new URLSearchParams({ window: q.get("window") ?? "7d" })}`,
      convert: (body) => ({
        content_version: "test",
        generated_at: new Date().toISOString(),
        window: body.window,
        from: body.from,
        to: body.to,
        countries: (body.countries ?? []).map((c: Json) => ({ code: c.code, label: c.label, count: c.count, previous: c.previous ?? 0 })),
      }),
    },
  ],
  [/^\/api\/v3\/stories\/([^/]+)$/, { site: (m) => `/api/site/stories/${m[1]}`, convert: (body) => v3StoryFromSite(body) }],
  [
    /^\/api\/v3\/stories\/([^/]+)\/developments$/,
    {
      site: (m, q) => `/api/site/stories/${m[1]}/developments${q.size ? `?${siteQuery(q)}` : ""}`,
      convert: (body, m) => ({
        content_version: "test",
        generated_at: new Date().toISOString(),
        story: { id: body.story?.publicId ?? m[1], title: body.story?.title ?? "" },
        revision: body.revision ?? "test",
        developments: (body.developments ?? []).map((d: Json) => ({
          fact_id: d.factId,
          title: d.title,
          occurred_at: d.occurredAt ?? null,
          representative: v3ListItemFromSite(d.representative),
          report_count: d.reportCount ?? 1,
        })),
        next_cursor: body.nextCursor ?? null,
      }),
    },
  ],
  [
    /^\/api\/v3\/stories\/([^/]+)\/followups$/,
    {
      site: (m) => `/api/site/stories/${m[1]}/followups`,
      convert: (body, m) => ({
        content_version: "test",
        generated_at: new Date().toISOString(),
        story_id: m[1],
        // biome-ignore lint/suspicious/noExplicitAny: the site's follow-ups as the test wrote them.
        items: (body.items ?? []).map((f: any) => ({
          fact_id: f.factId,
          item: {
            id: f.representative.id,
            title: f.representative.title,
            guide: f.representative.summary ?? null,
            publisher_name: f.representative.source?.name ?? "",
            timeline_at: f.representative.timelineAt,
            published_time: f.representative.sourceTime ?? null,
          },
        })),
        more: !!body.more,
      }),
    },
  ],
];

function list(body: Json, id: string) {
  return {
    content_version: "test",
    generated_at: new Date().toISOString(),
    group_id: id,
    revision: body.revision ?? "test",
    reports: (body.reports ?? []).map(report),
    next_cursor: body.nextCursor ?? null,
  };
}

/** A site answer: its status, where it sends the reader, and its body where that is a 200 that can be read (null otherwise). */
function readAnswer(base: URL, path: string, headers: IncomingMessage["headers"]): Promise<{ status: number; body: Json; location?: string }> {
  return new Promise((resolve) => {
    const upstream = httpRequest({ host: base.hostname, port: base.port, method: "GET", path, headers: { ...headers, host: base.host } }, (answer) => {
      const chunks: Buffer[] = [];
      answer.on("data", (chunk: Buffer) => chunks.push(chunk));
      answer.on("end", () => {
        const status = answer.statusCode ?? 502;
        if (status !== 200) return resolve({ status, body: null, location: answer.headers.location });
        try {
          resolve({ status, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        } catch {
          resolve({ status, body: null });
        }
      });
    });
    upstream.on("error", () => resolve({ status: 502, body: null }));
    upstream.end();
  });
}

async function severalStories(base: URL, ids: string, req: IncomingMessage, res: ServerResponse) {
  const one = async (path: string) => {
    const answer = await readAnswer(base, path, req.headers);
    return answer.location ? readAnswer(base, answer.location, req.headers) : answer;
  };
  const read = new Map(await Promise.all([...new Set(ids.split(","))].map(async (id) => [id, await one(`/api/site/stories/${id}`)] as const)));
  const failed = [...read.values()].find(({ status, body }) => status !== 404 && !body);
  res.writeHead(failed ? 503 : 200, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(
    JSON.stringify(
      failed
        ? { code: "unavailable", message: "", request_id: "test" }
        : v3StoriesFrom(ids, (id) => (read.get(id)!.body ? v3StoryFromSite(read.get(id)!.body) : null)),
    ),
  );
}

/** The days ahead (TASK-1043). A test that says nothing of them has none, so its home page counts as read whole. */
async function milestones(base: URL, req: IncomingMessage, res: ServerResponse) {
  const answer = await readAnswer(base, req.url!, req.headers);
  const none = {
    content_version: "test",
    generated_at: new Date().toISOString(),
    today: new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10),
    items: [],
  };
  const given = answer.status === 404 ? none : answer.body;
  res.writeHead(given ? 200 : answer.status === 200 ? 502 : answer.status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(given ?? { code: "unavailable", message: "", request_id: "test" }));
}

function forward(target: URL, req: IncomingMessage, res: ServerResponse, path = req.url ?? "/") {
  const upstream = httpRequest(
    { host: target.hostname, port: target.port, method: req.method, path, headers: { ...req.headers, host: target.host } },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(upstream);
}

/** Starts the pass-through in front of `target` (the synthetic API's origin); `stop` closes it. */
export async function startV3Proxy(target: string) {
  const base = new URL(target);
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://proxy.invalid");
    if (url.pathname === "/api/v3/stories") return void severalStories(base, url.searchParams.get("ids") ?? "", req, res);
    if (url.pathname === "/api/v3/milestones") return void milestones(base, req, res);
    for (const [pattern, route] of ROUTES) {
      const match = pattern.exec(url.pathname);
      if (!match) continue;
      const path = route.site(match, url.searchParams);
      const upstream = httpRequest({ host: base.hostname, port: base.port, method: "GET", path, headers: { ...req.headers, host: base.host } }, (answer) => {
        const chunks: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("end", () => {
          const raw = Buffer.concat(chunks);
          if (answer.statusCode !== 200) {
            // A merged event answers with its new address, which v3 gives as its own.
            const moved = answer.headers.location?.replace("/api/site/", "/api/v3/");
            res.writeHead(answer.statusCode ?? 502, {
              "content-type": answer.headers["content-type"] ?? "application/json",
              ...(moved ? { location: moved } : {}),
            });
            return res.end(raw);
          }
          const reply = (site: Json, extra: Json) => {
            let body: Json;
            try {
              body = route.convert(site, match, url.searchParams, extra);
            } catch (error) {
              res.writeHead(500, { "content-type": "text/plain" });
              return res.end(`v3 proxy could not convert ${path}: ${error}`);
            }
            const shared = route.cache
              ? Object.fromEntries(
                  (["cache-control", "x-accel-expires"] as const).flatMap((name) => (answer.headers[name] ? [[name, answer.headers[name]!]] : [])),
                )
              : {};
            res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", ...shared });
            res.end(JSON.stringify(body));
          };
          let site: Json;
          try {
            site = JSON.parse(raw.toString("utf8"));
          } catch (error) {
            res.writeHead(500, { "content-type": "text/plain" });
            return res.end(`v3 proxy could not read ${path}: ${error}`);
          }
          const more = route.extra?.(site, url.searchParams);
          if (!more) return reply(site, null);
          readAnswer(base, more, req.headers).then((extra) => reply(site, extra.body));
        });
      });
      upstream.on("error", () => {
        res.writeHead(502);
        res.end();
      });
      upstream.end();
      return;
    }
    forward(base, req, res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    server,
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * The pass-through's origin for a web server's API_BASE_URL, for tests that keep no handle to stop it: it holds
 * neither the test process nor its connections open, so it ends with the test file.
 */
export async function v3Origin(target: string): Promise<string> {
  const proxy = await startV3Proxy(target);
  proxy.server.unref();
  proxy.server.on("connection", (socket) => socket.unref());
  return proxy.origin;
}
