import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkWebSplit } from "../web-split.ts";

test("split output proof rejects admin pages, modules, API addresses and asset names in every text asset kind", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "amp-web-split-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file: string, text: string) => {
    const target = path.join(root, "apps/web/build", file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  };
  const manifest = (routes: Record<string, unknown>) => `window.__reactRouterManifest=${JSON.stringify({ routes })};`;
  const READER = manifest({ root: { path: "" }, "routes/feedback": { path: "en?/feedback" } }),
    ADMIN = manifest({ root: { path: "" }, "routes/feedback": { path: "admin/feedback" } });
  const says = (pattern: RegExp, about?: string) => assert.match(checkWebSplit(root).join("\n"), pattern, about);
  write("reader/client/assets/manifest-reader.js", READER);
  write("reader/modules.json", '["reader/root.tsx", "shared/Logo.tsx"]');
  write("private/client/assets/manifest-private.js", ADMIN);
  write("private/client/assets/overview-1.js", "0");
  assert.deepEqual(checkWebSplit(root), []);

  for (const id of ["admin/parts/toast.tsx", "../../packages/contracts/src/http/private.ts"]) {
    write("reader/modules.json", JSON.stringify(["reader/root.tsx", id]));
    says(/reader module graph includes/, id);
  }
  write("reader/modules.json", '["reader/root.tsx"]');
  for (const extension of ["js", "css", "map", "json", "html"]) {
    for (const text of ['"/api/admin/x"', '"/api/auth/session"', '"/admin/assets/overview-1.js"']) {
      write(`reader/client/probe.${extension}`, text);
      says(/reader asset contains/, `${extension} ${text}`);
    }
    write(`reader/client/probe.${extension}`, "{}");
  }
  for (const address of ["admin/settings", "en?/admin", "sources"]) {
    write("reader/client/assets/manifest-reader.js", manifest({ alias: { path: address } }));
    says(/reader manifest exposes private path/, address);
  }
  write("reader/client/assets/manifest-reader.js", READER);
  write("private/client/assets/manifest-private.js", manifest({ all: { path: "all" } }));
  says(/private manifest includes a reader path/);
  write("private/client/assets/manifest-private.js", ADMIN);
  assert.deepEqual(checkWebSplit(root), []);

  // Without the proof it fails closed.
  write("reader/client/assets/manifest-reader.js", manifest({ root: {} }));
  says(/unavailable/);
  write("reader/client/assets/manifest-reader.js", READER);
  rmSync(path.join(root, "apps/web/build/reader/modules.json"));
  says(/unavailable/);
});
