// Opens the site's main pages and machine exits and checks each answers: the whole-site check after a
// deploy, and CI's check of the built site on an empty database.
//   node scripts/smoke.ts [--base http://localhost:3000]
import { SITE } from "@amp/industry/site";
import { fetchWithHost } from "../apps/web/http-probe.ts";

const at = process.argv.indexOf("--base");
const base = (at > 0 ? process.argv[at + 1] : process.env.SITE_URL) ?? "http://localhost:3000";

const privateAt = process.argv.indexOf("--private-base");
const privateBase = privateAt > 0 ? process.argv[privateAt + 1] : base;
const privateHost = process.env.PRIVATE_HOST || "private.localhost";

const PAGES = [
  "/",
  "/all",
  "/hot",
  "/daily",
  "/daily/archive",
  "/topics",
  "/metals",
  "/policies",
  "/policies/rules",
  "/policies/all",
  "/starred",
  "/agent",
  "/about",
  "/changelog",
  "/feedback",
  "/terms",
  "/privacy",
  "/more",
];
/** `empty`: also 404 while there is nothing to give (no report yet, no contact address). */
const MACHINE: Array<[path: string, type: RegExp, empty?: "empty"]> = [
  ["/api/health", /json/],
  ["/api/v1/items", /json/],
  ["/api/v1/hot-topics", /json/],
  ["/api/v1/selected/snapshot", /json/],
  ["/api/v1/dailies", /json/],
  ["/api/v1/dailies/latest", /json/, "empty"],
  ["/api/site/metal-prices", /json/],
  ["/api/site/changelog", /json/],
  ["/feed.xml", /xml/],
  ["/feed/all.xml", /xml/],
  ["/feed/full.xml", /xml/],
  ["/feed/daily.xml", /xml/],
  ["/.well-known/security.txt", /text|json/, "empty"],
  ["/llms.txt", /text\/plain/],
  ["/robots.txt", /text\/plain/],
  ["/sitemap.xml", /xml/],
  ["/manifest.webmanifest", /manifest/],
  ["/openapi-v1.json", /json/],
  ["/openapi-v3.json", /json/],
  ["/og/site.png", /image\/png/],
  ["/icon.png", /image\/png/],
  ["/favicon.ico", /icon/],
  // The icons the page head, the web manifest and the RSS channel name (tests/site-icons.test.ts).
  ["/icon-96.png", /image\/png/],
  ["/icon-144.png", /image\/png/],
  ["/icon-192.png", /image\/png/],
  ["/icon-maskable.png", /image\/png/],
  ["/apple-icon.png", /image\/png/],
  ["/apple-touch-icon.png", /image\/png/],
];

let failed = 0;
async function check(
  path: string,
  expect: (res: Response, body: string) => string | null,
  statuses: number | number[] = 200,
  headers?: Record<string, string>,
) {
  try {
    const res = headers?.Host
      ? await fetchWithHost(privateBase + path, headers.Host)
      : await fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
    const body = res.headers.get("content-type")?.startsWith("image/") ? "" : await res.text();
    const problem = ![statuses].flat().includes(res.status) ? `HTTP ${res.status}` : expect(res, body);
    console.log(`${problem ? "✗" : "✓"} ${path}${problem ? `  ${problem}` : ""}`);
    if (problem) failed += 1;
  } catch (error) {
    console.log(`✗ ${path}  ${String(error)}`);
    failed += 1;
  }
}

for (const path of PAGES) await check(path, (_res, body) => (body.includes(SITE.name) ? null : `the page does not name ${SITE.name}`));
if (new URL(base).hostname === new URL(`http://${privateHost}`).hostname)
  await check("/admin/login", (_res, body) => (body.includes(SITE.name) ? null : "shared-host login missing"));
else await check("/admin/login", (res) => (res.headers.has("set-cookie") ? "public rejection set a cookie" : null), 404);
await check("/admin/login", (_res, body) => (body.includes(SITE.name) ? null : "private login missing"), 200, {
  Host: privateHost,
});
await check("/no-such-page", (_res, body) => (body.includes(SITE.name) ? null : "the not-found page is not ours"), 404);
let cursor = "";
for (const [path, type, empty] of MACHINE)
  await check(
    path,
    (res, body) => {
      if (path === "/api/v1/selected/snapshot") cursor = (JSON.parse(body) as { cursor?: string }).cursor ?? "";
      return type.test(res.headers.get("content-type") ?? "") ? null : `content-type ${res.headers.get("content-type")}`;
    },
    empty ? [200, 404] : 200,
  );
// The changes feed goes on from the snapshot's cursor; without one it answers 409.
await check(`/api/v1/selected/changes?cursor=${encodeURIComponent(cursor)}`, () => (cursor ? null : "the snapshot gave no cursor"));
// MCP: the handshake answers with the site's server name.
const mcp = await fetch(`${base}/api/mcp`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } },
  }),
})
  .then((r) => r.text())
  .catch((e) => String(e));
const mcpOk = mcp.includes(`"name":"${SITE.mcpPrefix}"`);
console.log(`${mcpOk ? "✓" : "✗"} /api/mcp initialize${mcpOk ? "" : `  ${mcp.slice(0, 200)}`}`);
if (!mcpOk) failed += 1;

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
