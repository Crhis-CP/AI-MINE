// The image holds no development package (Dockerfile: `npm prune --omit=dev`), while a developer's machine and GitHub
// have them all: a script that needs one works here and fails on the server.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { importsOf } from "../imports.ts";
import { ROOT } from "../lib.ts";

/** Run by a developer or on GitHub, never in the image. */
const ELSEWHERE = ["brand-icons.ts", "bundle.ts", "check-handoff-sql.ts", "mcp-check.ts"];
const dependencies = (manifest: string) => Object.keys(JSON.parse(readFileSync(path.join(ROOT, manifest), "utf8")).dependencies);
const root = dependencies("package.json");

test("a script that runs in the image loads only what is installed there", () => {
  const scripts = readdirSync(path.join(ROOT, "scripts")).filter((name) => name.endsWith(".ts") && !ELSEWHERE.includes(name));
  const files = new Set([...scripts.map((name) => `scripts/${name}`), "scripts/verify/api-topology.ts"]);
  const missing: string[] = [];
  for (const file of files) {
    // `import type … from` is erased before the file runs.
    const text = readFileSync(path.join(ROOT, file), "utf8").replace(/^(import|export) type [^;]*;/gm, "");
    for (const specifier of importsOf(text)) {
      if (specifier.startsWith(".")) {
        if (specifier.endsWith(".ts")) files.add(path.posix.join(path.posix.dirname(file), specifier));
        continue;
      }
      const name = specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");
      const own = /^(apps|packages|modules)\/[^/]+|^(industry|site)(?=\/)/.exec(file)?.[0];
      if (!isBuiltin(specifier) && ![...root, ...(own ? dependencies(`${own}/package.json`) : [])].includes(name)) missing.push(`${file}: ${specifier}`);
    }
  }
  assert.ok(files.size > scripts.length, "relative imports are followed");
  assert.deepEqual(missing, []);
});
