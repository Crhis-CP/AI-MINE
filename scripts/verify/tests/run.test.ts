import assert from "node:assert/strict";
import { test } from "node:test";
import { failedStage, fromParts, STAGES } from "../run.ts";

const here = { sha: "a".repeat(40), tree: "b".repeat(40), lockfile_sha256: "c".repeat(64) };
const share = (shard: string, change = {}, git = here) => ({
  part: "db",
  shard,
  git,
  stages: [{ name: "test-db", status: "pass" as const, duration_s: 60, ...change }],
});

test("a stage run elsewhere counts only when every share of it passed on this very commit", () => {
  assert.equal(fromParts("test-db", [share("1/2"), share("2/2", { duration_s: 90 })], here).outcome.status, "pass");
  assert.equal(fromParts("test-db", [share("1/2"), share("2/2", { duration_s: 90 })], here).seconds, 90);
  for (const files of [
    [],
    [share("1/2")],
    [share("1/2"), share("1/2")],
    [share("1/2"), share("2/3")],
    [share("1/2"), share("2/2", { status: "skipped" })],
    [share("1/2"), share("2/2", {}, { ...here, sha: "d".repeat(40) })],
    [share("1/2"), share("2/2", {}, { ...here, lockfile_sha256: "d".repeat(64) })],
    [share("1/2"), share("2/2", { name: "test-web" })],
  ])
    assert.equal(fromParts("test-db", files, here).outcome.status, "fail", JSON.stringify(files));
});

test("a stage that could not run stops a pull request, and only a pull request", () => {
  const results = [
    { name: "smoke", status: "pass" as const },
    { name: "compose-smoke", status: "skipped" as const },
  ];
  assert.equal(failedStage(results, true), "compose-smoke");
  assert.equal(failedStage(results, false), null);
  assert.equal(failedStage([{ name: "smoke", status: "fail" }], false), "smoke");
  assert.equal(failedStage([{ name: "smoke", status: "pass" }], true), null);
});

test("a stage comes after what it builds on; what stops a full run needs no build", () => {
  for (const [i, stage] of STAGES.entries()) {
    for (const name of stage.after ?? []) assert.ok(STAGES.findIndex((other) => other.name === name) < i, `${stage.name} after ${name}`);
    if (stage.gate) assert.ok(!stage.after && !stage.needsDb, stage.name);
  }
  assert.equal(new Set(STAGES.map(({ name }) => name)).size, STAGES.length);
});
