import assert from "node:assert/strict";
import { test } from "node:test";
import { prProblems, reviewLink } from "../pr-check.ts";

const link = "https://github.com/Crhis-CP/AI-MINE/pull/1#issuecomment-1";

test("the review line needs a link; the template's comment and an unfilled line are not one", () => {
  assert.equal(reviewLink(`## 做了什么\n- 独立审查：${link}\n`), link);
  assert.equal(reviewLink(`- **独立审查**：[结论](${link})`), link);
  for (const body of ["", "- 独立审查：", "- 独立审查：不需要", `<!-- - 独立审查：${link} -->`, `见 ${link}`]) assert.equal(reviewLink(body), null, body);
});

test("high-risk paths need the review, ordinary ones and pushes to main do not", () => {
  for (const file of ["deploy/auto_update.py", ".github/workflows/verify.yml", "Dockerfile", "packages/backend/src/admin/account-login.ts"]) {
    assert.equal(prProblems([`M\t${file}`], "").length, 1, file);
    assert.deepEqual(prProblems([`M\t${file}`], `- 独立审查：${link}`), [], file);
    assert.deepEqual(prProblems([`M\t${file}`], null), [], file);
  }
  assert.deepEqual(prProblems(["M\tapps/web/reader/root.tsx", "D\tdocs/a.md", ""], ""), []);
});

test("a merged migration stays as it is, whoever reviewed the change; a new one may come", () => {
  const body = `- 独立审查：${link}`;
  assert.deepEqual(prProblems(["A\tdatabase/migrations/publication/202612250000_x.sql"], body), []);
  for (const status of ["M", "D"]) assert.match(prProblems([`${status}\tdatabase/migrations/publication/1.sql`], body)[0]!, /never changed/);
});
