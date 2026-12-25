// format-lint: lint warnings above the baseline are stopped, and so are counts below it until the baseline is rewritten.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BASELINE_FILE, compareWarnings, formatLint } from "../lint.ts";

test("lint warnings may only go down, and the baseline follows", () => {
  const baseline = { "a.ts": { "lint/x": 2 } };
  assert.deepEqual(compareWarnings({ "a.ts": { "lint/x": 2 } }, baseline), []);
  assert.deepEqual(compareWarnings({ "a.ts": { "lint/x": 2 }, "b.ts": { "lint/y": 1 } }, baseline), ["b.ts: lint/y 1 warnings, 0 allowed — fix the new ones"]);
  assert.deepEqual(compareWarnings({ "a.ts": { "lint/x": 1 } }, baseline), [
    "a.ts: lint/x down from 2 to 1 — rewrite the list: node scripts/verify/lint.ts --write",
  ]);
});

test("one Biome scan retains formatting, lint, baseline and complete-report failures", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "aimine-single-biome-"));
  const baseline = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Record<string, Record<string, number>>;
  const diagnostics = Object.entries(baseline).flatMap(([file, rules]) =>
    Object.entries(rules).flatMap(([category, count]) => Array.from({ length: count }, () => ({ severity: "warning", category, location: { path: file } }))),
  );
  const report = (items: unknown = diagnostics, hidden = 0) => JSON.stringify({ summary: { diagnosticsNotPrinted: hidden }, diagnostics: items });
  const errorReport = (category: string) =>
    report([
      ...diagnostics,
      { severity: "error", category, message: "first line\nsecond line", location: { path: "fixture.ts", start: { line: 2, column: 3 } } },
    ]);
  const cases = [
    { name: "valid", stdout: report(), code: 0, failure: null },
    { name: "format", stdout: errorReport("format"), code: 1, failure: /biome ci failed/ },
    { name: "lint error", stdout: errorReport("lint/suspicious/noDebugger"), code: 1, failure: /biome ci failed/ },
    { name: "warnings increased", stdout: report([...diagnostics, diagnostics[0]]), code: 0, failure: /lint warnings differ/ },
    { name: "warnings decreased", stdout: report(diagnostics.slice(1)), code: 0, failure: /lint warnings differ/ },
    { name: "invalid JSON", stdout: "not JSON", code: 0, failure: /could not count/ },
    { name: "missing diagnostics", stdout: "{}", code: 0, failure: /could not count/ },
    { name: "malformed diagnostics", stdout: report([{}]), code: 0, failure: /could not count/ },
    { name: "truncated diagnostics", stdout: report(diagnostics, 1), code: 0, failure: /could not count/ },
  ];
  try {
    writeFileSync(
      path.join(directory, "npm"),
      `#!${process.execPath}\nconst fs = require("node:fs"); fs.appendFileSync(process.env.CALLS, JSON.stringify(process.argv.slice(2)) + "\\n"); process.stdout.write(process.env.REPORT); process.exit(Number(process.env.EXIT_CODE));\n`,
      { mode: 0o755 },
    );
    for (const fixture of cases) {
      const calls = path.join(directory, "calls");
      writeFileSync(calls, "");
      const lines: string[] = [];
      const log = {
        file: path.join(directory, "log"),
        line: (line: string) => {
          lines.push(line);
        },
      };
      const problems = await formatLint(log, { PATH: directory, CALLS: calls, REPORT: fixture.stdout, EXIT_CODE: String(fixture.code) });
      if (fixture.failure) assert.match(problems.join("\n"), fixture.failure, fixture.name);
      else assert.deepEqual(problems, [], fixture.name);
      if (fixture.name === "format" || fixture.name === "lint error") {
        const category = fixture.name === "format" ? "format" : "lint/suspicious/noDebugger";
        assert.deepEqual(
          lines.filter((line) => !line.startsWith("$ npm ")),
          [`fixture.ts:2:3: ${category}: first line second line`],
        );
      }
      assert.deepEqual(
        readFileSync(calls, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
        [["exec", "--", "biome", "ci", "--reporter=json", "--max-diagnostics=none", "--colors=off", "."]],
        fixture.name,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("environment reads are warned only in the approved backend scope", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "aimine-lint-scope-"));
  const cases = [
    ["packages/backend/src/config.ts", true],
    ["apps/api/src/main.ts", true],
    ["apps/worker/src/main.ts", true],
    ["packages/backend/src/process-config.ts", false],
    ["apps/web/server.ts", false],
    ["scripts/migrate.ts", false],
    ["tests/config.test.ts", false],
  ] as const;
  try {
    copyFileSync("biome.jsonc", path.join(directory, "biome.jsonc"));
    for (const [file] of cases) {
      mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
      writeFileSync(path.join(directory, file), "export const value = process.env.EXAMPLE;\n");
    }
    const result = spawnSync("npm", ["exec", "--", "biome", "lint", `--config-path=${directory}`, "--vcs-enabled=false", "--reporter=json", directory], {
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const diagnostics = JSON.parse(result.stdout).diagnostics as { category: string; location: { path: string } }[];
    for (const [file, warned] of cases) {
      assert.equal(
        diagnostics.some((d) => d.category === "lint/style/noProcessEnv" && d.location.path.endsWith(file)),
        warned,
        file,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
