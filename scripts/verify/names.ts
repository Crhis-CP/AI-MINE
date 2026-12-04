// Stage `names` (Owner 2026-12-04, TASK-0767; docs/05-quality/03-testing-standards.md 1.1): the original codebase's
// name, its author's names, its two brand colours and its ring loader appear only on the exception paths of
// names.json (the licence notices its MIT licence requires us to keep, and names.json itself), and no tracked file
// has the bytes of one of its brand images (no exceptions). The same patterns apply, with no exception paths, to
// the reader site's build output (stage build-web) and to the pages, machine outputs and MCP answers of the running
// site (stage smoke). All three read text both as written and with its \uXXXX escapes decoded.
//   node scripts/verify/names.ts            the repository check, as the stage runs it
//   node scripts/verify/names.ts --counts   lines with hits in each excepted file
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import path from "node:path";
import { patternRegExp, ROOT, sha256 } from "./lib.ts";
import { fetchWithHost } from "./api-split.ts";

export interface NameRules {
  names: string[];
  marks: string[];
  /** Exception name → paths (lanes.yaml syntax) where the names and marks may appear. */
  exceptions: Record<string, string[]>;
  /** SHA-256 → the path the image had in the original codebase. */
  brand: Record<string, string>;
}
export interface Hit {
  line: number;
  match: string;
}

export const loadRules = (root = ROOT): NameRules => JSON.parse(readFileSync(path.join(root, "scripts/verify/names.json"), "utf8")) as NameRules;

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Each pattern as text and as its UTF-8 bytes read as latin1, so a non-ASCII name is found in files read byte for byte. */
const hitPattern = (rules: NameRules) =>
  new RegExp([...new Set([...rules.names, ...rules.marks].flatMap((p) => [p, Buffer.from(p, "utf8").toString("latin1")]))].map(literal).join("|"), "gi");

/** Hits in one file or response. Files are read byte for byte (latin1), so binary files are searched too; a hit is
 *  reported as the pattern it matched. */
export function findHits(content: Buffer | string, rules: NameRules): Hit[] {
  const text = typeof content === "string" ? content : content.toString("latin1");
  const hits: Hit[] = [];
  let line = 1;
  let at = 0;
  for (const m of text.matchAll(hitPattern(rules))) {
    for (; at < m.index; at++) if (text.charCodeAt(at) === 10) line++;
    // A non-ASCII name found as latin1 bytes is reported as the name.
    const codes = [...m[0]].map((c) => c.charCodeAt(0));
    const bytes = codes.every((c) => c <= 0xff) && codes.some((c) => c >= 0x80) ? Buffer.from(m[0], "latin1").toString("utf8") : m[0];
    hits.push({ line, match: bytes.includes("\ufffd") ? m[0] : bytes });
  }
  return hits;
}

/** A JSON file's text with its \uXXXX escapes decoded, so a name written as escapes is found; an escaped backslash
 *  stays as it is. A decoded line break becomes a tab, neither a space nor a line break: hits keep the file's own line
 *  numbers. */
export function jsonUnescaped(text: string): string {
  return text.replace(/\\(?:\\|u([0-9a-fA-F]{4}))/g, (sequence: string, hex?: string) => {
    if (hex === undefined) return sequence;
    const char = String.fromCharCode(Number.parseInt(hex, 16));
    return char === "\n" || char === "\r" ? "\t" : char;
  });
}

/** Hits in text as written and with its \uXXXX escapes decoded (JSON, and JavaScript strings, which use the same
 *  escapes), so a name written as escapes is found the same way in the repository, the build output and the site's
 *  responses. Each line and match is reported once. */
export function textHits(text: string, rules: NameRules): Hit[] {
  const unique = new Map<string, Hit>();
  for (const h of [...findHits(text, rules), ...findHits(jsonUnescaped(text), rules)]) unique.set(`${h.line}\0${h.match}`, h);
  return [...unique.values()].sort((a, b) => a.line - b.line);
}

/** Hits in a file's bytes: read as latin1 (binary files, and names as their UTF-8 bytes) and as UTF-8 (so text with
 *  some characters escaped and others written out decodes to the same string a reader sees), each as written and
 *  with its escapes decoded. */
export function fileHits(content: Buffer, rules: NameRules): Hit[] {
  const unique = new Map<string, Hit>();
  for (const h of [...textHits(content.toString("latin1"), rules), ...textHits(content.toString("utf8"), rules)]) unique.set(`${h.line}\0${h.match}`, h);
  return [...unique.values()].sort((a, b) => a.line - b.line);
}

/** The exception that covers a file (the most specific pattern wins), or null. */
export function exemption(file: string, rules: NameRules): string | null {
  let best: { name: string; length: number } | null = null;
  for (const [name, patterns] of Object.entries(rules.exceptions))
    for (const pattern of patterns) if (patternRegExp(pattern).test(file) && !(best && best.length >= pattern.length)) best = { name, length: pattern.length };
  return best?.name ?? null;
}

/** A tracked file's bytes (for a symbolic link, the target path git stores), or null once the working tree no
 *  longer has it. Any other read error is a problem: a file the check cannot read is not a file it checked. */
function readTracked(root: string, file: string, problems: string[]): Buffer | null {
  const full = path.join(root, file);
  try {
    return lstatSync(full).isSymbolicLink() ? Buffer.from(readlinkSync(full)) : readFileSync(full);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") problems.push(`${file}: cannot be read (${(e as Error).message})`);
    return null; // ENOENT: deleted in the working tree (npm run check)
  }
}

const OUTSIDE = "outside the exception paths of scripts/verify/names.json";

/** Problems in the repository: hits outside the exceptions, paths that name the project, brand images. */
export function checkNames(root: string, files: readonly string[], rules = loadRules(root)): string[] {
  const problems: string[] = [];
  if (!Object.keys(rules.brand).length) problems.push("scripts/verify/names.json: no brand image hashes; the hash check would be empty");
  for (const file of files) {
    const excepted = exemption(file, rules) !== null;
    if (!excepted) problems.push(...findHits(file, rules).map((h) => `${file}: the path contains "${h.match}"`));
    const content = readTracked(root, file, problems);
    if (!content) continue;
    const asset = rules.brand[sha256(content)];
    if (asset) problems.push(`${file}: same bytes as the original brand image ${asset} (no exceptions)`);
    if (!excepted) problems.push(...fileHits(content, rules).map((h) => `${file}:${h.line}: "${h.match}" ${OUTSIDE}`));
  }
  return problems;
}

/** Problems in the files under `dir` (the reader site's build output): no hits and no brand image, no exceptions. */
export function checkOutputTree(dir: string, root = ROOT, rules = loadRules(root)): string[] {
  const problems: string[] = [];
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile());
  if (!files.length) return [`${path.relative(root, dir)}: no files to check`];
  for (const d of files) {
    const file = path.join(d.parentPath, d.name);
    const shown = path.relative(root, file);
    const content = readFileSync(file);
    for (const h of fileHits(content, rules)) problems.push(`${shown}:${h.line}: "${h.match}" in the build output`);
    const asset = rules.brand[sha256(content)];
    if (asset) problems.push(`${shown}: same bytes as the original brand image ${asset}`);
  }
  return problems;
}

/** Pages and machine outputs of the running site checked by the smoke stage (TASK-0003 :126), each with the
 *  statuses it may answer on the fresh database of a verify run. The changes feed is fetched after these, with
 *  the snapshot's cursor (without one it answers 409 snapshot_required). */
export const SITE_OUTPUTS: ReadonlyArray<readonly [path: string, statuses: readonly number[]]> = [
  ["/", [200]],
  ["/all", [200]],
  ["/hot", [200]],
  ["/daily", [200]],
  ["/daily/archive", [200]],
  ["/topics", [200]],
  ["/metals", [200]],
  ["/api/site/metal-prices", [200]],
  ["/starred", [200]],
  ["/agent", [200]],
  ["/about", [200]],
  ["/changelog", [200]],
  ["/feedback", [200]],
  ["/terms", [200]],
  ["/privacy", [200]],
  ["/more", [200]],
  ["/admin/login", [404]],
  ["/no-such-page", [404]],
  ["/llms.txt", [200]],
  ["/openapi-v1.json", [200]],
  ["/openapi-v3.json", [200]],
  ["/feed.xml", [200]],
  ["/feed/full.xml", [200]],
  ["/feed/all.xml", [200]],
  ["/feed/daily.xml", [200]],
  ["/robots.txt", [200]],
  ["/sitemap.xml", [200]],
  ["/manifest.webmanifest", [200]],
  ["/.well-known/security.txt", [200, 404]], // 404 while industry/site.ts has no contact address
  ["/api/v1/items", [200]],
  ["/api/v1/hot-topics", [200]],
  ["/api/v1/dailies", [200]],
  ["/api/v1/dailies/latest", [200, 404]], // 404 until a daily is published
  ["/api/v1/selected/snapshot", [200]],
  ["/api/site/changelog", [200]],
];

export interface McpRequest {
  label: string;
  method: string;
  params: Record<string, unknown>;
  /** The tool must answer with a result, not an error result (`isError`). */
  mustSucceed: boolean;
}

/** The MCP handshake, the tool list, and one call of each tool. Each answer is checked whole, structured content
 *  and _meta included. latest, search and hot have answers on an empty database, so an error result from them
 *  fails the stage; get_story asks for a story that does not exist and an empty database has no daily, so their
 *  error answers are what gets checked. The tool names come from the contract, loaded here only, so that the
 *  rename script and the other stages run without the product's packages. */
export async function mcpRequests(): Promise<McpRequest[]> {
  const { MCP_TOOL_NAMES: T } = await import("@amp/contracts/mcp");
  const calls: Array<[name: string, args: Record<string, unknown>, mustSucceed: boolean]> = [
    [T.latest, { limit: 2 }, true],
    [T.search, { q: "copper", limit: 2 }, true],
    [T.hot, { limit: 3 }, true],
    [T.story, { public_id: "no-such-story" }, false],
    [T.daily, {}, false],
    [T.item, { id: "no-such-item" }, false],
    [T.report, { kind: "weekly", key: "latest" }, false],
    [T.topics, { limit: 2 }, true],
    [T.policy, { id: "no-such-policy" }, false],
    [T.policies, { limit: 2 }, true],
    [T.policyThread, { id: "no-such-thread" }, false],
  ];
  return [
    {
      label: "initialize",
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "verify", version: "1" } },
      mustSucceed: true,
    },
    { label: "tools/list", method: "tools/list", params: {}, mustSucceed: true },
    ...calls.map(([name, args, mustSucceed]) => ({ label: `tools/call ${name}`, method: "tools/call", params: { name, arguments: args }, mustSucceed })),
  ];
}

/** The JSON object in a response body: plain JSON, or the `data:` line of a server-sent event (MCP). */
function jsonBody(body: string): Record<string, unknown> | null {
  const candidates = [body, ...body.split("\n").flatMap((l) => (l.startsWith("data:") ? [l.slice(5)] : []))];
  for (const candidate of candidates) {
    try {
      const value: unknown = JSON.parse(candidate);
      if (value && typeof value === "object") return value as Record<string, unknown>;
    } catch {
      // not this one
    }
  }
  return null;
}

export interface SiteOutputs {
  outputs: Array<{ label: string; text: string }>;
  /** Unexpected statuses, a snapshot without a cursor, MCP requests without a JSON-RPC result or with an error result. */
  problems: string[];
}

/** The bodies of SITE_OUTPUTS, the changes feed and the mcpRequests() answers, labelled by path or request. */
export async function fetchSiteOutputs(base: string, privateHost: string): Promise<SiteOutputs> {
  if (!privateHost) throw new Error("Name output probe requires PRIVATE_HOST");
  const outputs: SiteOutputs["outputs"] = [];
  const problems: string[] = [];
  const get = async (url: string, statuses: readonly number[], shown = url, host?: string) => {
    const r = host ? await fetchWithHost(base + url, host) : await fetch(base + url, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
    const text = await r.text();
    outputs.push({ label: `${shown} (HTTP ${r.status})`, text });
    if (!statuses.includes(r.status)) problems.push(`${shown}: HTTP ${r.status}, expected ${statuses.join(" or ")}`);
    if (!host && url === "/admin/login" && r.headers.has("set-cookie")) problems.push("/admin/login: public rejection set a cookie");
    return text;
  };
  let snapshot = "";
  for (const [url, statuses] of SITE_OUTPUTS) {
    const text = await get(url, statuses);
    if (url === "/api/v1/selected/snapshot") snapshot = text;
  }
  await get("/admin/login", [200], "private /admin/login", privateHost);
  const cursor = (jsonBody(snapshot) as { cursor?: unknown } | null)?.cursor;
  if (typeof cursor === "string" && cursor)
    await get(`/api/v1/selected/changes?cursor=${encodeURIComponent(cursor)}`, [200], "/api/v1/selected/changes?cursor=<snapshot cursor>");
  else problems.push("/api/v1/selected/snapshot: no cursor, so the changes feed was not fetched");
  for (const [i, { label, method, params, mustSucceed }] of (await mcpRequests()).entries()) {
    const r = await fetch(`${base}/api/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: i + 1, method, params }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await r.text();
    outputs.push({ label: `MCP ${label} (HTTP ${r.status})`, text });
    const answer = jsonBody(text);
    const result = answer?.result as { isError?: unknown; content?: Array<{ text?: unknown }> } | null | undefined;
    if (r.status !== 200 || !answer || !("result" in answer)) {
      problems.push(`MCP ${label}: HTTP ${r.status}, ${answer && "error" in answer ? `error ${JSON.stringify(answer.error)}` : "no JSON-RPC result"}`);
    } else if (mustSucceed && result?.isError === true) {
      problems.push(`MCP ${label}: an error result (${String(result.content?.[0]?.text ?? "no text").slice(0, 200)})`);
    }
  }
  return { outputs, problems };
}

/** Problems in labelled outputs (responses, a command's output): no hits, no exceptions. */
export function checkOutputs(outputs: ReadonlyArray<{ label: string; text: string }>, rules = loadRules()): string[] {
  return outputs.flatMap(({ label, text }) => textHits(text, rules).map((h) => `${label}, line ${h.line}: "${h.match}"`));
}

/** Lines with hits in each excepted file, by exception. */
export function exceptionCounts(root: string, files: readonly string[], rules = loadRules(root)): Map<string, Map<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  for (const file of files) {
    const name = exemption(file, rules);
    if (!name) continue;
    const content = readTracked(root, file, []);
    if (!content) continue;
    const lines = new Set(fileHits(content, rules).map((h) => h.line)).size;
    if (!lines) continue;
    if (!counts.has(name)) counts.set(name, new Map());
    counts.get(name)!.set(file, lines);
  }
  return counts;
}

if (import.meta.main) {
  const { trackedFiles } = await import("./toolchain.ts");
  if (process.argv.includes("--counts")) {
    const counts = exceptionCounts(ROOT, trackedFiles());
    for (const name of Object.keys(loadRules().exceptions)) {
      const files = counts.get(name) ?? new Map<string, number>();
      const total = [...files.values()].reduce((a, b) => a + b, 0);
      console.log(`${name}: ${files.size} files, ${total} lines`);
      for (const [file, n] of [...files].sort((a, b) => a[0].localeCompare(b[0]))) console.log(`  ${String(n).padStart(5)}  ${file}`);
    }
  } else {
    const problems = checkNames(ROOT, trackedFiles());
    for (const p of problems) console.log(p);
    console.log(problems.length ? `${problems.length} problems` : "names: no hits outside the exceptions, no original brand image");
    process.exit(problems.length ? 1 : 0);
  }
}
