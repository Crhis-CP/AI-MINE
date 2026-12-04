// names: the original codebase's name, its author's names, its brand colours and its ring loader are stopped outside
// the licence notices, in the build output and in what the site serves; its brand images are stopped everywhere.
// The patterns come from names.json, so this file never spells them out.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { MCP_TOOL_NAMES } from "@amp/contracts/mcp";
import { type NameRules, checkNames, checkOutputs, checkOutputTree, exemption, fetchSiteOutputs, loadRules, mcpRequests, SITE_OUTPUTS } from "../names.ts";
import { trackedFiles } from "../toolchain.ts";
import { repo, scratch, write } from "./helpers.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const LOGO = "original logo bytes";
const loaded = loadRules();
/** The repository's patterns and exceptions, with one synthetic brand image. */
const rules: NameRules = { ...loaded, brand: { [sha(LOGO)]: "industry/brand/logo.svg" } };
const [N, SPACED] = rules.names as [string, string];
/** The author's name in Chinese: non-ASCII, so files read byte for byte must still find it. */
const HAN = rules.names.find((n) => [...n].some((c) => c.charCodeAt(0) > 0x7f))!;
const [COLOUR, , RING] = rules.marks as [string, string, string];
const OUTSIDE = "outside the exception paths of scripts/verify/names.json";

/** A tree with `files`; returns the root and its file list. */
function tree(files: Record<string, string>): { dir: string; files: string[] } {
  const dir = scratch();
  write(dir, files);
  return { dir, files: Object.keys(files) };
}

test("the repository's own rules: the licence notices are the only exception, and brand hashes are listed", () => {
  assert.ok(HAN, "names.json lists the author's name in Chinese");
  assert.deepEqual(Object.values(loaded.exceptions).flat().sort(), ["LICENSES/THIRD-PARTY-MIT.txt", "NOTICE", "scripts/verify/names.json"]);
  assert.ok(Object.keys(loaded.brand).length > 0);
  assert.deepEqual(checkNames(scratch(), [], { ...loaded, brand: {} }), ["scripts/verify/names.json: no brand image hashes; the hash check would be empty"]);
});

test("the name outside the licence notices is stopped, in docs and task cards too; in the notices it is not", () => {
  const { dir, files } = tree({
    "apps/web/app/lib/keys.ts": `export const THEME = "${N}-theme";\nexport const NEXT = 1;\n`,
    NOTICE: `Portions Copyright (c) 2026 ${HAN}.\n`,
    "LICENSES/THIRD-PARTY-MIT.txt": `MIT License\n\nCopyright (c) 2026 ${HAN}\n`,
    "docs/04-architecture/notes.md": `${N.toUpperCase()}\n`,
    "tasks/TASK-0009.md": `${N}\n`,
  });
  assert.deepEqual(checkNames(dir, files, rules).sort(), [
    `apps/web/app/lib/keys.ts:1: "${N}" ${OUTSIDE}`,
    `docs/04-architecture/notes.md:1: "${N.toUpperCase()}" ${OUTSIDE}`,
    `tasks/TASK-0009.md:1: "${N}" ${OUTSIDE}`,
  ]);
  assert.equal(exemption("NOTICE", rules), "1 licence notices");
  assert.equal(exemption("docs/04-architecture/notes.md", rules), null);
});

test("old file names that once passed as references are hits now, in paths and in text", () => {
  const { dir, files } = tree({
    "docs/README.md": `See LICENSES/${N.toUpperCase()}-MIT.txt and docs/04-architecture/04-${N}-adoption.md.\n`,
    [`docs/appendix/B-${N}-file-inventory.md`]: "x\n",
  });
  assert.deepEqual(checkNames(dir, files, rules).sort(), [
    `docs/README.md:1: "${N.toUpperCase()}" ${OUTSIDE}`,
    `docs/README.md:1: "${N}" ${OUTSIDE}`,
    `docs/appendix/B-${N}-file-inventory.md: the path contains "${N}"`,
  ]);
  assert.ok(!("references" in loaded), "names.json has no global allowance for file names");
});

test("the spaced name, the Chinese name and the marks are caught in any case, and in binary files", () => {
  const { dir, files } = tree({
    "README.md": `intro\n\n${SPACED.toUpperCase()} framework\n`,
    "docs/history.md": `原作者：${HAN}\n`,
    "apps/web/app/app.css": `a {\n  color: ${COLOUR.toUpperCase()};\n}\n`,
    "apps/web/app/root.tsx": `<${RING} size={12} />\n`,
    "industry/brand/icon.png": `\u0000PNG\u0000${N}\u0000`,
  });
  assert.deepEqual(checkNames(dir, files, rules).sort(), [
    `README.md:3: "${SPACED.toUpperCase()}" ${OUTSIDE}`,
    `apps/web/app/app.css:2: "${COLOUR.toUpperCase()}" ${OUTSIDE}`,
    `apps/web/app/root.tsx:1: "${RING}" ${OUTSIDE}`,
    `docs/history.md:1: "${HAN}" ${OUTSIDE}`,
    `industry/brand/icon.png:1: "${N}" ${OUTSIDE}`,
  ]);
});

test("paths come from git as they are, so files with Chinese names are checked", () => {
  const dir = scratch();
  repo(dir, [{ "说明/读我.md": `${N}\n`, [`素材/${N}-图.txt`]: "x\n", [`素材/${HAN}.txt`]: "x\n" }]);
  const files = trackedFiles(dir);
  assert.ok(files.includes("说明/读我.md"), files.join(", "));
  assert.deepEqual(
    checkNames(dir, files, rules).sort(),
    [`素材/${N}-图.txt: the path contains "${N}"`, `素材/${HAN}.txt: the path contains "${HAN}"`, `说明/读我.md:1: "${N}" ${OUTSIDE}`].sort(),
  );
});

test("a symbolic link is checked by the target path git stores, and a file that cannot be read is a problem", () => {
  const { dir, files } = tree({});
  mkdirSync(path.join(dir, "apps/web/vendor"), { recursive: true });
  symlinkSync(`../../../node_modules/${N}/index.js`, path.join(dir, "apps/web/link.js"));
  const problems = checkNames(dir, [...files, "apps/web/link.js", "apps/web/vendor", "apps/web/deleted.ts"], rules);
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.equal(problems[0], `apps/web/link.js:1: "${N}" ${OUTSIDE}`);
  assert.match(problems[1]!, /^apps\/web\/vendor: cannot be read \(EISDIR/);
});

test("the root rule files are not on the exception list: the name in them is a finding", () => {
  const named = tree({ "AGENTS.md": `${N} is the base.\n`, "CLAUDE.md": "Rules are in AGENTS.md.\n" });
  assert.deepEqual(checkNames(named.dir, named.files, rules), [`AGENTS.md:1: "${N}" ${OUTSIDE}`]);
});

test("a brand image is stopped wherever it is, the licence notices included, and a path that names the project is stopped", () => {
  const { dir, files } = tree({
    "docs/assets/banner.svg": LOGO,
    NOTICE: LOGO,
    "apps/web/public/mark.svg": LOGO,
    [`apps/web/app/${N}.ts`]: "export {};\n",
  });
  assert.deepEqual(checkNames(dir, files, rules).sort(), [
    `NOTICE: same bytes as the original brand image industry/brand/logo.svg (no exceptions)`,
    `apps/web/app/${N}.ts: the path contains "${N}"`,
    `apps/web/public/mark.svg: same bytes as the original brand image industry/brand/logo.svg (no exceptions)`,
    `docs/assets/banner.svg: same bytes as the original brand image industry/brand/logo.svg (no exceptions)`,
  ]);
});

test("the build output and the site's outputs have no exceptions", () => {
  const { dir } = tree({
    "apps/web/build/client/assets/root.css": `@keyframes ${N}-fade{to{opacity:0}}`,
    "apps/web/build/client/logo.svg": LOGO,
    "apps/web/build/client/notice.txt": `Copyright ${HAN}\n`,
    "apps/web/build/server/index.js": "export default {};\n",
  });
  assert.deepEqual(checkOutputTree(path.join(dir, "apps/web/build"), dir, rules).sort(), [
    `apps/web/build/client/assets/root.css:1: "${N}" in the build output`,
    `apps/web/build/client/logo.svg: same bytes as the original brand image industry/brand/logo.svg`,
    `apps/web/build/client/notice.txt:1: "${HAN}" in the build output`,
  ]);
  assert.deepEqual(
    checkOutputs(
      [
        { label: "/llms.txt (HTTP 200)", text: `# Site\n\nRuns on ${N.toUpperCase()}.\n` },
        { label: "/about (HTTP 200)", text: `<p>${HAN}</p>` },
        { label: "/feed.xml (HTTP 200)", text: "<rss/>" },
      ],
      rules,
    ),
    [`/llms.txt (HTTP 200), line 3: "${N.toUpperCase()}"`, `/about (HTTP 200), line 1: "${HAN}"`],
  );
});

/** The text with its first letter written as a JSON \uXXXX escape. */
const escapeFirst = (text: string) => text.replace(/[a-z]/i, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

test("a JSON file is read with its \\uXXXX escapes decoded; an escaped backslash stays, and hits keep the file's lines", () => {
  // The name written as escapes is a hit, on its own line after a decoded line break; the spaced name split by an escaped
  // line break is no hit, as across a real line break elsewhere; a backslash escaped before "u" starts no escape.
  const other = tree({
    "apps/web/app/data.json": `{\n  "a": "one\\u000atwo",\n  "b": "${escapeFirst(N)}",\n  "c": "\\\\${escapeFirst(N).slice(1)}",\n  "d": "${SPACED.replace(" ", "\\u000a")}"\n}\n`,
  });
  assert.deepEqual(checkNames(other.dir, other.files, rules), [`apps/web/app/data.json:3: "${N}" ${OUTSIDE}`]);
});

test("the same escaped JSON is a hit in the repository, the build output and a JSON response", () => {
  // The Chinese name and the name, each written only as \\uXXXX escapes: a client that parses the JSON reads them.
  const escaped = (text: string) => [...text].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
  const body = `{\n  "author": "${escaped(HAN)}",\n  "name": "${escaped(N)}"\n}\n`;
  assert.ok(!body.includes(HAN) && !body.toLowerCase().includes(N), "the fixture spells neither name directly");
  const expected = [
    [2, HAN],
    [3, N],
  ] as const;
  const repoTree = tree({ "apps/web/app/data.json": body });
  assert.deepEqual(
    checkNames(repoTree.dir, repoTree.files, rules),
    expected.map(([line, name]) => `apps/web/app/data.json:${line}: "${name}" ${OUTSIDE}`),
  );
  const build = tree({ "apps/web/build/client/data.json": body, "apps/web/build/client/app.js": `export const a = "${escaped(HAN)}";\n` });
  assert.deepEqual(
    checkOutputTree(path.join(build.dir, "apps/web/build"), build.dir, rules).sort(),
    [
      `apps/web/build/client/app.js:1: "${HAN}" in the build output`,
      ...expected.map(([line, name]) => `apps/web/build/client/data.json:${line}: "${name}" in the build output`),
    ].sort(),
  );
  assert.deepEqual(
    checkOutputs([{ label: "/api/v1/items (HTTP 200)", text: body }], rules),
    expected.map(([line, name]) => `/api/v1/items (HTTP 200), line ${line}: "${name}"`),
  );
});

test("a JSON string with only some characters escaped is the same hit in all three entries", () => {
  // As a serializer may write it: the first character of the Chinese name escaped, the rest as UTF-8.
  const [first, ...rest] = [...HAN] as [string, ...string[]];
  const body = `{\n  "author": "\\u${first.charCodeAt(0).toString(16).padStart(4, "0")}${rest.join("")}"\n}\n`;
  assert.ok(!body.includes(HAN));
  const repoTree = tree({ "apps/web/app/data.json": body });
  assert.deepEqual(checkNames(repoTree.dir, repoTree.files, rules), [`apps/web/app/data.json:2: "${HAN}" ${OUTSIDE}`]);
  const build = tree({ "apps/web/build/client/data.json": body });
  assert.deepEqual(checkOutputTree(path.join(build.dir, "apps/web/build"), build.dir, rules), [
    `apps/web/build/client/data.json:2: "${HAN}" in the build output`,
  ]);
  assert.deepEqual(checkOutputs([{ label: "/api/v1/items (HTTP 200)", text: body }], rules), [`/api/v1/items (HTTP 200), line 2: "${HAN}"`]);
});

test("the site's outputs are fetched whole with their statuses checked, the changes feed by the snapshot's cursor, every installed MCP probe once, and error results only where allowed", async () => {
  const called: string[] = [];
  const privateHost = "private.brand.test:8443";
  const loginHosts: string[] = [];
  let loginMode = "ok";
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://site");
    if (req.method === "POST" && url.pathname === "/api/mcp") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const { id, params } = JSON.parse(body) as { id: number; params: { name?: string } };
        if (params.name) called.push(params.name);
        const failed = { isError: true, content: [{ type: "text", text: "not available" }] };
        const answer =
          params.name === MCP_TOOL_NAMES.story
            ? { error: { code: -32603, message: "failed" } }
            : { result: params.name === MCP_TOOL_NAMES.latest || params.name === MCP_TOOL_NAMES.daily ? failed : { content: [] } };
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, ...answer })}\n\n`);
      });
      return;
    }
    const send = (status: number, body: string) => res.writeHead(status).end(body);
    if (url.pathname === "/admin/login") {
      loginHosts.push(req.headers.host ?? "");
      if (req.headers.host === privateHost) return send(loginMode === "private-missing" ? 404 : 200, `private ${N}`);
      if (loginMode === "public-cookie") res.setHeader("Set-Cookie", "unexpected=true");
      return send(loginMode === "public-open" ? 200 : 404, "not found");
    }
    if (url.pathname === "/api/v1/selected/snapshot") return send(200, JSON.stringify({ cursor: "c/1", items: [] }));
    if (url.pathname === "/api/v1/selected/changes") return url.searchParams.get("cursor") === "c/1" ? send(200, "changes since c/1") : send(409, "");
    if (url.pathname === "/hot") return send(500, "failed");
    if (url.pathname === "/no-such-page" || url.pathname === "/api/v1/dailies/latest") return send(404, "not found");
    return send(200, `page ${url.pathname}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const site = await fetchSiteOutputs(base, privateHost);
    assert.deepEqual(site.problems, [
      "/hot: HTTP 500, expected 200",
      `MCP tools/call ${MCP_TOOL_NAMES.latest}: an error result (not available)`,
      `MCP tools/call ${MCP_TOOL_NAMES.story}: HTTP 200, error {"code":-32603,"message":"failed"}`,
    ]);
    assert.equal(site.outputs.length, SITE_OUTPUTS.length + 2 + (await mcpRequests()).length);
    assert.deepEqual(loginHosts, [new URL(base).host, privateHost]);
    assert.deepEqual(checkOutputs(site.outputs, rules), [`private /admin/login (HTTP 200), line 1: "${N}"`]);
    const changes = site.outputs.find((o) => o.label.startsWith("/api/v1/selected/changes"));
    assert.deepEqual(changes, { label: "/api/v1/selected/changes?cursor=<snapshot cursor> (HTTP 200)", text: "changes since c/1" });
    assert.deepEqual(called.sort(), Object.values(MCP_TOOL_NAMES).sort());
    for (const [mode, problem] of [
      ["private-missing", "private /admin/login: HTTP 404, expected 200"],
      ["public-cookie", "/admin/login: public rejection set a cookie"],
      ["public-open", "/admin/login: HTTP 200, expected 404"],
    ] as const) {
      loginMode = mode;
      assert.ok((await fetchSiteOutputs(base, privateHost)).problems.includes(problem));
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("the reader changelog has no exception", () => {
  assert.equal(exemption("industry/changelog.json", rules), null);
  for (const output of ["/changelog", "/api/site/changelog"]) assert.equal(checkOutputs([{ label: `${output} (HTTP 200)`, text: N }], rules).length, 1);
});
