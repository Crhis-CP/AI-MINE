// Runs every deploy/test_*.py in make verify's test stage (TASK-0761): the release, retention, recovery and
// registry scripts' offline suites, which no required check ran before. No network, Docker or token.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

const DEPLOY = path.join(import.meta.dirname, "..", "deploy");

test("the executor has the tools the deploy suites call", () => {
  for (const tool of ["python3", "rsync"]) {
    const found = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" });
    assert.equal(found.status, 0, `${tool} is missing on this executor: install it; this is not a code failure`);
  }
});

test("every deploy/test_*.py passes", () => {
  const result = spawnSync("python3", ["-B", "-m", "unittest", "discover", "-s", DEPLOY, "-t", DEPLOY, "-p", "test_*.py"], {
    cwd: DEPLOY,
    encoding: "utf8",
    timeout: 300_000,
    env: { PATH: process.env.PATH ?? "", PYTHONPATH: DEPLOY, LANG: "C.UTF-8", HOME: process.env.HOME ?? "/tmp" },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const ran = Number(/\nRan (\d+) tests? /.exec(result.stderr)?.[1] ?? 0);
  assert.ok(ran >= 100, `expected the whole deploy suite (100+ tests), ran ${ran}`);
  assert.match(result.stderr, /\nOK\n?$/);
});
