// later-clock: which tests a change runs again, and whether the clock really moves for them (TASK-1100).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";
import { buildClock, clockEnv, laterClock, laterMoment, laterTests, runLater } from "../later-clock.ts";
import { openLog, ROOT } from "../lib.ts";

function tree(t: TestContext, files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "amp-later-clock-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}

test("a change runs the tests it edits and those that use a helper or fixture it edits", (t) => {
  const root = tree(t, {
    "tests/direct.test.ts": 'import { helper } from "./helper.ts";',
    "tests/helper.ts": 'export { base as helper } from "./base.ts";',
    "tests/base.ts": "export const base = 1;",
    "tests/fixtures/rates/2026.json": "{}",
    "tests/rates.test.ts": 'readFileSync("tests/fixtures/rates/" + year + ".json")',
    "tests/other.test.ts": 'import "node:test";',
    "apps/web/tests/page.test.ts": 'spawn("node", ["tests/helper.ts"])',
  });
  const files = (...changed: string[]) => laterTests(changed, root).files;
  assert.deepEqual(files("tests/other.test.ts", "packages/backend/src/db.ts"), ["tests/other.test.ts"]);
  assert.deepEqual(files("tests/base.ts"), ["apps/web/tests/page.test.ts", "tests/direct.test.ts"], "through another helper, and started as a program");
  assert.deepEqual(files("tests/fixtures/rates/2026.json"), ["tests/rates.test.ts"], "read by a name the test puts together");
  assert.deepEqual(files("tests/deleted.test.ts"), []);
});

test("a helper most of the suite uses is reported, not followed", (t) => {
  const users = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`tests/user-${i}.test.ts`, 'import "./setup.ts";']));
  const root = tree(t, { ...users, "tests/setup.ts": "" });
  assert.deepEqual(laterTests(["tests/setup.ts", "tests/user-7.test.ts"], root), { files: ["tests/user-7.test.ts"], wide: ["tests/setup.ts"] });
});

test("a change to more test files than there is time for passes, and says that they were not run again", async (t) => {
  const changed = readdirSync(path.join(ROOT, "tests")).flatMap((name) => (name.endsWith(".test.ts") ? [`tests/${name}`] : []));
  const log = openLog(path.join(tree(t, {}), "stage.log"));
  const { status, note } = await laterClock({ changed, quick: false, log, env: {}, databaseEnv: () => assert.fail("no test was to run") });
  assert.equal(status, "pass");
  assert.match(note, /^\d+ test files: too many to run again here/);
});

test("the moment is over a year away, on the first of a month, half past midnight in Beijing", () => {
  const at = (now: string) => new Date(laterMoment(Date.parse(now))).toISOString();
  assert.equal(at("2026-12-23T11:00:00Z"), "2028-01-31T16:31:00.000Z");
  assert.equal(at("2026-12-31T15:59:59Z"), "2028-01-31T16:31:00.000Z", "still December in Beijing");
  assert.equal(at("2026-12-31T16:00:00Z"), "2028-02-29T16:31:00.000Z", "already January there");
});

/** The library, or null after skipping: where it cannot be built, and inside a later run, whose clock would win. */
function clock(t: TestContext, dir: string): string | null {
  const library = process.env.LATER_CLOCK_SECONDS ? null : buildClock(dir);
  if (!library) t.skip("needs Linux and a C compiler, on today's clock");
  return library;
}

test("a program and everything it starts live later, whatever environment they are given; timers stay real", (t) => {
  const program = `
    import { execFileSync, execSync, spawn, spawnSync } from "node:child_process";
    const say = ["-p", "Date.now()"], env = { PATH: process.env.PATH };
    const told = { itself: Date.now(), date: new Date().getTime() };
    told.spawnSync = Number(spawnSync(process.execPath, say, { env }).stdout);
    told.execFileSync = Number(execFileSync(process.execPath, say, { env }));
    told.execSync = Number(execSync("date +%s", { env })) * 1000;
    told.noOptions = Number(spawnSync("date", ["+%s"]).stdout) * 1000;
    let output = "";
    const child = spawn(process.execPath, say, { env });
    child.stdout.on("data", (text) => (output += text));
    child.on("close", () => {
      told.spawn = Number(output);
      const began = performance.now();
      setTimeout(() => console.log(JSON.stringify({ told, waited: performance.now() - began })), 50);
    });`;
  const root = tree(t, { "program.mjs": program });
  const SECONDS = 400 * 86_400;
  const library = clock(t, root);
  if (!library) return;
  const ran = spawnSync(process.execPath, [path.join(root, "program.mjs")], {
    env: { PATH: process.env.PATH, ...clockEnv(library, SECONDS) },
    encoding: "utf8",
  });
  assert.equal(ran.status, 0, ran.stderr);
  const { told, waited } = JSON.parse(ran.stdout) as { told: Record<string, number>; waited: number };
  for (const [who, time] of Object.entries(told))
    assert.ok(Math.abs(time - Date.now() - SECONDS * 1_000) < 60_000, `${who} says ${new Date(time).toISOString()}`);
  assert.ok(waited < 10_000, `a 50 ms timer took ${waited} ms`);
});

test("a test that writes a day down is named; one that counts from today, or failed for another reason, is not", async (t) => {
  const recent = (day: string) => `
    import assert from "node:assert/strict";
    import { test } from "node:test";
    test("a recent day", () => assert.ok(Date.now() - ${day} < 360 * 86_400_000));`;
  const root = tree(t, {
    "written-down.test.ts": recent(`Date.parse("${new Date(Date.now() - 86_400_000).toISOString()}")`),
    "counted.test.ts": recent("(Date.now() - 86_400_000)"),
    // Fails the first time only, like a test that ran out of time on a busy machine.
    "unlucky.test.ts": `
      import assert from "node:assert/strict";
      import { existsSync, writeFileSync } from "node:fs";
      import { test } from "node:test";
      const seen = new URL("./seen", import.meta.url), before = existsSync(seen);
      writeFileSync(seen, "");
      test("the second time is fine", () => assert.ok(before));`,
  });
  const library = clock(t, root);
  if (!library) return;
  const files = ["counted", "unlucky", "written-down"].map((name) => path.join(root, `${name}.test.ts`));
  for (const file of files)
    if (!file.includes("unlucky"))
      assert.equal(spawnSync(process.execPath, ["--test", file], { env: { PATH: process.env.PATH } }).status, 0, `${file} passes today`);
  const failed = await runLater({
    files,
    at: laterMoment(),
    library,
    dir: root,
    log: openLog(path.join(root, "stage.log")),
    env: { PATH: process.env.PATH },
    databaseEnv: () => assert.fail("no backend test was asked for"),
  });
  assert.deepEqual(failed, [path.join(root, "written-down.test.ts")]);
});
