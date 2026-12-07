// Test support (TASK-0904): a pass-through in front of a test's synthetic API that also answers the public v3 reads
// the rewritten article page makes, from the same synthetic site answers. Point the web server's API_BASE_URL at it
// and a test written for the old article page reads the same item, lists and errors on the rewritten one.
//   /api/v3/items/:id                    ← /api/site/items/:id?readingGroups=reports-v1   (v3-from-site.ts)
//   /api/v3/facts/:id/reports            ← /api/site/groups/:id/reports?scope=all
//   /api/v3/report-groups/:id/reports    ← /api/site/report-groups/:id/reports
//   /api/v3/stories/:id/followups        ← /api/site/stories/:id/followups
// Every other request, and every answer that is not a 200, passes through unchanged.
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { v3FromSite } from "./v3-from-site.ts";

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

type Route = { site: (match: RegExpExecArray, search: URLSearchParams) => string; convert: (body: Json, match: RegExpExecArray) => Json };
const ROUTES: Array<[RegExp, Route]> = [
  [/^\/api\/v3\/items\/([^/]+)$/, { site: (m) => `/api/site/items/${m[1]}?readingGroups=reports-v1`, convert: (body) => v3FromSite(body) }],
  [
    /^\/api\/v3\/facts\/([^/]+)\/reports$/,
    {
      site: (m, q) => `/api/site/groups/${m[1]}/reports?${new URLSearchParams({ scope: "all", ...(q.get("cursor") ? { cursor: q.get("cursor")! } : {}) })}`,
      convert: (body, m) => list(body, m[1]!),
    },
  ],
  [
    /^\/api\/v3\/report-groups\/([^/]+)\/reports$/,
    {
      site: (m, q) => `/api/site/report-groups/${m[1]}/reports${q.get("cursor") ? `?${new URLSearchParams({ cursor: q.get("cursor")! })}` : ""}`,
      convert: (body, m) => list(body, m[1]!),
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
            res.writeHead(answer.statusCode ?? 502, { "content-type": answer.headers["content-type"] ?? "application/json" });
            return res.end(raw);
          }
          let body: Json;
          try {
            body = route.convert(JSON.parse(raw.toString("utf8")), match);
          } catch (error) {
            res.writeHead(500, { "content-type": "text/plain" });
            return res.end(`v3 proxy could not convert ${path}: ${error}`);
          }
          res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(JSON.stringify(body));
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
