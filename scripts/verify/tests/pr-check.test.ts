import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "../lib.ts";
import { HIGH_RISK, inside, prProblems, reviewLink } from "../pr-check.ts";

const link = "https://github.com/Crhis-CP/AI-MINE/pull/1#issuecomment-1";

test("the review line links to a comment here; the template's comment and an unfilled line are none", () => {
  assert.equal(reviewLink(`## 做了什么\n- 独立审查：${link}\n`), link);
  assert.equal(reviewLink(`- **独立审查**：[结论](${link})`), link);
  for (const body of [
    "",
    "- 独立审查：",
    "- 独立审查：不需要",
    "- 独立审查：https://example.com/a",
    `- 独立审查：${link.replace("Crhis-CP", "someone")}`,
    `<!-- - 独立审查：${link} -->`,
    `见 ${link}`,
  ])
    assert.equal(reviewLink(body), null, body);
});

test("high-risk paths need the review, ordinary ones and pushes to main do not", () => {
  for (const file of [
    "deploy/auto_update.py",
    "deploy/.env.example",
    ".github/workflows/verify.yml",
    "industry/prompts/prefilter.md",
    "package.json",
    "AGENTS.md",
  ]) {
    assert.equal(prProblems([`M\t${file}`], "").length, 1, file);
    assert.deepEqual(prProblems([`M\t${file}`], `- 独立审查：${link}`), [], file);
    assert.deepEqual(prProblems([`M\t${file}`], null), [], file);
  }
  assert.deepEqual(prProblems(["M\tapps/web/reader/root.tsx", "D\tdocs/a.md", ""], ""), []);
});

test("every high-risk pattern still names a file: a move does not take it off the list unseen", () => {
  const files = git(["-c", "core.quotePath=false", "ls-files"]).split("\n");
  for (const pattern of Object.values(HIGH_RISK).flat()) {
    if (pattern === "modules/*/migrations/**") continue; // The migrator runs a module's own migrations; none has any today.
    for (const one of pattern.match(/\{.*\}/)
      ? pattern
          .match(/\{(.*)\}/)![1]!
          .split(",")
          .map((name) => pattern.replace(/\{.*\}/, name))
      : [pattern])
      assert.ok(
        files.some((file) => inside(file, [one])),
        one,
      );
  }
});

test("a merged migration stays as it is, whoever reviewed the change; a new one may come", () => {
  const body = `- 独立审查：${link}`;
  assert.deepEqual(prProblems(["A\tdatabase/migrations/publication/202612250000_x.sql"], body), []);
  for (const status of ["M", "D"]) assert.match(prProblems([`${status}\tdatabase/migrations/publication/1.sql`], body)[0]!, /never changed/);
});
