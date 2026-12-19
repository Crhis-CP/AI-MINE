import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkBase, heavyJobs, npmCheckArgs, parallelWebRisk } from "../scripts/dev/doctor.ts";
import { checkEntryPaths } from "../scripts/verify/entry-paths.ts";

test("重任务给系统留出空间，资源不足时停止，繁忙时串行", () => {
  assert.equal(heavyJobs(7.9, 8, 10, 1), 0);
  assert.equal(heavyJobs(40, 0.9, 10, 1), 0);
  assert.equal(heavyJobs(8, 1, 10, 1), 1);
  assert.equal(heavyJobs(27, 6, 10, 1), 1);
  assert.equal(heavyJobs(40, 3, 10, 1), 1);
  assert.equal(heavyJobs(40, 8, 2, 1), 1);
  assert.equal(heavyJobs(40, 8, 10, 7), 1);
  assert.equal(heavyJobs(40, 8, 10, 1), 2);
});

test("已有构建时避免在小内存或繁忙机器上同时启动大量浏览器", () => {
  assert.equal(parallelWebRisk(true, 2, 16), true);
  assert.equal(parallelWebRisk(true, 1, 32), true);
  assert.equal(parallelWebRisk(false, 1, 16), false);
  assert.equal(parallelWebRisk(true, 2, 32), false);
});

test("沿用项目的检查，版本不符只允许从本机取指定的 npm", () => {
  assert.deepEqual(npmCheckArgs("npm@1.2.3", "1.2.3"), ["run", "check"]);
  assert.deepEqual(npmCheckArgs("npm@1.2.3", "1.2.4"), ["exec", "--offline", "--yes", "--package", "npm@1.2.3", "--", "npm", "run", "check"]);
  assert.throws(() => npmCheckArgs("npm@latest", "1.2.3"));
  assert.throws(() => npmCheckArgs("other@1.2.3", "1.2.3"));
});

test("新任务卡和 Claude 的入口都指向同一份可读取的开发规则", () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  assert.match(read("CLAUDE.md"), /^@Agent\.md$/m);
  const template = read("tasks/_template.md");
  assert.match(template, /^verify: \[node scripts\/dev\/doctor\.ts --check\]/m);
  assert.match(template, /\(\.\.\/Agent\.md\)/);
  assert.ok(read("Agent.md").includes("node scripts/dev/doctor.ts --check"));
  assert.deepEqual(checkEntryPaths(undefined, ["Agent.md"]), []);
});

test("拒绝 Git 索引重定向或缺失的基线，不把其他工作区当成检查结果", () => {
  assert.equal(checkBase("invalid:ref"), null);
  assert.equal(checkBase("--help"), null);
  const result = spawnSync(process.execPath, ["scripts/dev/doctor.ts"], {
    env: { PATH: process.env.PATH, GIT_INDEX_FILE: "other-index" },
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /GIT_INDEX_FILE/);
  assert.doesNotMatch(result.stderr, /other-index/);
});
