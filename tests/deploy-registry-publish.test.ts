// Runs deploy/test_registry_publish.py (TASK-0760) in make verify's test stage, so the registry publisher's
// offline suite gates every PR even though its own job runs only after a push to main.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

const DEPLOY = path.join(import.meta.dirname, "..", "deploy");

test("the registry publisher's offline suite passes (no network, no Docker, no token)", () => {
  const result = spawnSync("python3", ["-B", "-m", "unittest", "-v", "test_registry_publish.py"], {
    cwd: DEPLOY,
    encoding: "utf8",
    timeout: 120_000,
    env: { PATH: process.env.PATH ?? "", PYTHONPATH: DEPLOY, LANG: "C.UTF-8" },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /\nOK\n?$/);
});
