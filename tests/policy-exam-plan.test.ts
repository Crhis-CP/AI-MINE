// When the policy exam is sat, on what, for which program, and on whose word (TASK-1061): rules without a database. What
// a sitting then gives and takes: policy-exam-job.test.ts and policy-exam-public.test.ts.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Approval, approvalWords, notCovered } from "../modules/policy/backend/pipeline/exam/approval.ts";
import type { Paper } from "../modules/policy/backend/pipeline/exam/paper.ts";
import { type Due, dueSitting, FULL_A_WEEK, LONGEST_SITTING_MS, type PastSitting, spotDocuments } from "../modules/policy/backend/pipeline/exam/plan.ts";
import { examinedProgram, INTERPRETING, interpretingProgram, programFiles } from "../modules/policy/backend/pipeline/exam/program.ts";
import { readModuleSyntax } from "../scripts/verify/boundary-imports.ts";
import { FACTS, NOISE, paperOf, type Source } from "./policy-exam-fixture.ts";

const NOW = new Date("2026-12-28T00:00:00Z"),
  HOUR = 3_600_000;
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR);
const ME = { program: "p1", routes: "r1" };
let serial = 0;
/** A sitting that began so many hours ago and took one. */
const past = (status: PastSitting["status"], began: number, more: Partial<PastSitting> = {}): PastSitting => ({
  id: `s${++serial}`,
  kind: "full",
  status,
  ...ME,
  startedAt: hoursAgo(began),
  finishedAt: status === "running" ? null : hoursAgo(began - 1),
  ...more,
});
/** What is due after these sittings, where a release was confirmed so many hours ago and has so many left. */
const due = (sittings: PastSitting[], confirmed: number | null = null, held = false, left = 720 - (confirmed ?? 0)): Due =>
  dueSitting({ ...ME, held, sittings, release: confirmed === null ? null : { checkedAt: hoursAgo(confirmed), validUntil: hoursAgo(-left) } }, NOW);

test("the whole paper first, a check every week, and the whole paper again when a check goes wrong", () => {
  const passed = past("passed", 10 * 24),
    check = (status: PastSitting["status"], began: number) => past(status, began, { kind: "spot" });
  assert.deepEqual(due([]), { sit: "full" });
  assert.deepEqual(due([past("passed", 1)], 0), { rest: "confirmed" });
  assert.deepEqual(due([past("passed", 168)], 167), { rest: "confirmed" });
  assert.deepEqual(due([past("passed", 169)], 168), { sit: "spot" });
  assert.deepEqual(due([check("passed", 2), passed], 1), { rest: "confirmed" });
  assert.deepEqual(due([check("failed", 2), passed], 9 * 24), { sit: "full" });
  assert.deepEqual(due([check("passed", 2), passed], 9 * 24), { sit: "full" }, "it passed, but with a model the release does not name");
  assert.deepEqual(due([check("void", 2), passed], 9 * 24), { sit: "spot" }, "nothing was found out: once more");
  assert.deepEqual(due([past("passed", 1), check("failed", 3), passed], 0), { rest: "confirmed" }, "the whole paper has decided");
  assert.deepEqual([due([], 1), due([past("void", 1)], 24)], [{ sit: "full" }, { sit: "full" }], "a person wants it sat anew, though it stands");
  // Another program has passed in between, and what this one was given was cut to three days.
  assert.deepEqual(due([past("passed", 100)], 99, false, 48), { sit: "spot" }, "it is back, and has its thirty days again after a check");
  assert.deepEqual(due([check("failed", 2), past("passed", 100)], 99, false, 48), { sit: "full" });
});

test("what failed is not sat again until something changes; what counts for nothing, three times a week", () => {
  assert.deepEqual(due([past("failed", 400)]), { rest: "failed" });
  assert.deepEqual(due([past("void", 1), past("failed", 400)]), { rest: "failed" });
  assert.deepEqual(due([past("failed", 2, { program: "p0" })]), { sit: "full" }, "another program");
  assert.deepEqual(due([past("failed", 2, { routes: "r0" })]), { sit: "full" }, "other models");
  assert.deepEqual(due([past("failed", 2, { kind: "spot" }), past("passed", 900)]), { sit: "full" }, "a check does not settle it, and the release is over");
  assert.deepEqual(due([past("void", 1), past("void", 2)]), { sit: "full" });
  assert.deepEqual(due([past("void", 1), past("void", 2), past("void", 3)]), { rest: "void" });
  assert.deepEqual(due([past("void", 1), past("void", 2), past("void", 169)]), { sit: "full" });
  // A bound on what may be spent: whole papers of whatever program.
  const full = Array.from({ length: FULL_A_WEEK }, (_, at) => past("failed", at + 2, { program: `p-${at}` }));
  assert.deepEqual(due(full), { rest: "full" });
  assert.deepEqual(due(full.slice(1)), { sit: "full" });
});

test("a sitting that is under way is finished, unless it is about another program or has taken too long; a person's stop comes first", () => {
  const underWay = past("running", 5);
  assert.deepEqual(due([underWay]), { goOn: underWay.id });
  assert.deepEqual(due([underWay], null, true), { rest: "held" });
  assert.deepEqual(due([past("running", 5, { program: "p0" })]), { sit: "full" });
  assert.deepEqual(due([past("running", LONGEST_SITTING_MS / HOUR)]), { sit: "full" });
  const check = past("running", 5, { kind: "spot" });
  assert.deepEqual(due([check, past("passed", 400)], 399), { goOn: check.id });
});

test("the weekly checks go round the paper: enough to tell by, and every original within a few weeks", () => {
  const paper = paperOf();
  const weeks = [0, 1, 2, 3, 4].map((week) => spotDocuments(paper, week));
  for (const documents of weeks) {
    assert.equal(new Set(documents).size, documents.length);
    assert.ok(documents.length >= 5 && documents.includes(NOISE));
  }
  assert.notDeepEqual(weeks[0], weeks[1]);
  assert.deepEqual(new Set(weeks.slice(0, 2).flat()), new Set([...FACTS.map((facts) => facts.id), NOISE]));
  assert.deepEqual(spotDocuments(paper, 7), spotDocuments(paperOf(), 7), "the same check for whoever asks");
  // Pages with one day each: more of them, or the false pages would have nothing to alter.
  const sparse = paperOf((source) => {
    const kept = (item: string) => !item.endsWith("/02");
    source.items = source.items.filter((row) => kept(row.item));
    source.labels = source.labels.filter((row) => kept(row.item));
  });
  assert.equal(spotDocuments(sparse, 0).length, FACTS.length + 1);
});

const approval = ({ fingerprint }: Paper) =>
  Approval.parse({
    ...{ batch: "synthetic", labels: "with more beside it than the program needs" },
    ...{ approved_by: "owner", approved_at: "2026-12-22T23:09:00Z", card: "synthetic", question: "认可吗？", choice: "认可", card_said: "合成的卡" },
    fingerprint,
  });
test("an approval covers the paper it was given for, and one that adds to it or asks for more", () => {
  const approved = paperOf(),
    word = approval(approved);
  assert.equal(approvalWords(word), "认可吗？ → 认可\n合成的卡");
  assert.equal(notCovered(approved, word, null), null);
  const changed = (change: (source: Source) => void) => notCovered(paperOf(change), word, approved);
  assert.equal(
    changed((source) => {
      source.set.line.told = 0.9;
    }),
    null,
  );
  assert.equal(
    changed((source) => {
      source.items.push({ ...source.items[0]!, item: "ley-1/07" });
      source.labels.push({ ...source.labels[0]!, item: "ley-1/07" });
    }),
    null,
  );
  const refused: [RegExp, (source: Source) => void][] = [
    [/合格线比认可的松/u, (source) => Object.assign(source.set.line, { other_wrong: 2 })],
    [/合格线比认可的松/u, (source) => Object.assign(source.set.line, { rounds: 1 })],
    [/题目或答案和认可的不一样：ley-1\/01/u, (source) => Object.assign(source.items[0]!, { ask: "另一个问法" })],
    [/换了日子/u, (source) => Object.assign(source.set, { snapshot_at: "2027-01-01" })],
    [/换了国家/u, (source) => Object.assign(source.set, { country: "CN" })],
  ];
  for (const [why, change] of refused) assert.match(changed(change)!, why);
  assert.match(notCovered(paperOf(refused[2]![1]), word, null)!, /不是同一份.*没有认可的那一份/u);
});

test("the examined program is every file of this module that a page is made with, as the compiler sees the imports", () => {
  const root = new URL("../", import.meta.url),
    industry = JSON.parse(readFileSync(new URL("industry/package.json", root), "utf8")).exports as Record<string, string>;
  const code = ["modules/policy/backend/", "industry/"].flatMap((dir) =>
    readdirSync(new URL(dir, root), { recursive: true, encoding: "utf8" }).flatMap((name) =>
      /(?<!\.d)\.ts$/u.test(name) && !name.includes("node_modules") ? [dir + name] : [],
    ),
  );
  const imports = readModuleSyntax(Object.fromEntries(code.map((name) => [name, readFileSync(new URL(name, root), "utf8")])));
  const seen = new Set<string>(),
    open = ["modules/policy/backend/exam-page.ts", "modules/policy/backend/pipeline/exam/sitting.ts"];
  for (let name = open.pop(); name; name = open.pop()) {
    if (seen.has(name)) continue;
    seen.add(name);
    for (const from of imports.get(name)?.imports ?? [])
      if (from.startsWith(".")) open.push(path.posix.join(path.posix.dirname(name), from));
      else if (from.startsWith("@amp/industry/")) open.push(path.posix.join("industry", industry[from.replace("@amp/industry", ".")]!));
  }
  const { files, libraries } = programFiles();
  assert.deepEqual(files, [...seen].sort());
  for (const file of [
    "industry/policy-sources.ts",
    "industry/policy-issuers.ts",
    "modules/policy/backend/core/instrument-gate.ts",
    "modules/policy/backend/core/lifecycle.ts",
    "modules/policy/backend/domain/interpretation-engine.ts",
    "modules/policy/backend/pipeline/exam/controls.ts",
    "modules/policy/backend/pipeline/interpretation/check.ts",
    "modules/policy/backend/pipeline/reading/file.ts",
    "modules/policy/backend/publication/edition.ts",
    "modules/policy/backend/reader-copy.ts",
  ])
    assert.ok(files.includes(file), file);
  assert.ok(libraries.includes("cheerio") && libraries.includes("zod"), libraries.join(" "));
  // What interprets is a part of it, without what the page is made with after that.
  const interprets = programFiles(INTERPRETING).files;
  assert.deepEqual(
    interprets.filter((file) => !seen.has(file)),
    [],
  );
  for (const [file, inside] of [
    ["core/instrument-gate.ts", true],
    ["core/zh-lifecycle.ts", true],
    ["domain/interpretation-units.ts", true],
    ["pipeline/interpretation/check.ts", true],
    ["publication/edition.ts", false],
    ["reader-copy.ts", false],
    ["pipeline/exam/sitting.ts", false],
  ] as const)
    assert.equal(interprets.includes(`modules/policy/backend/${file}`), inside, file);
  assert.notEqual(interpretingProgram(), examinedProgram());
  // How a sitting is kept and what it gives is no part of what is examined.
  for (const file of ["exam-job.ts", "pipeline/exam/books.ts", "pipeline/exam/releases.ts", "publication/policies-publish.ts"])
    assert.ok(!files.includes(`modules/policy/backend/${file}`), file);
  assert.match(examinedProgram(), /^[a-f0-9]{64}$/);
});
