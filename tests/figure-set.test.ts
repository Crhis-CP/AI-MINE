// The numbers-and-dates set (TASK-1091, scripts/figure-set.ts): which pieces of an original a judge is shown, which
// featured copies a window holds and which it leaves out, that the copy checked and shown is the one readers see now,
// that nothing a judge opens says what the program found, that nothing is written, and that scripts/exam.ts reads the
// judged set. The tests run in order on one database.
import "./setup.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { closeDb, sql } from "@amp/backend/db";
import { observeAnalysis } from "../packages/backend/src/pipeline/understand/observe.ts";
import { readSets } from "../scripts/exam.ts";
import { batchName, drawOrder, figureMarks, PASSAGE_CHARS, passagesOf, toldBy } from "../scripts/figure-set-core.ts";
import { beijingDay, drawFigureSet } from "../scripts/figure-set.ts";
import { saveSourcePolicy } from "@amp/backend/admin/sources";
import { sourcePolicyExample } from "./permission-fixture.ts";
import { grantDateFixture } from "./source-date-fixture.ts";

after(closeDb);

const marked = (text: string, language: string | null) => figureMarks(text, language).map(([start, end]) => text.slice(start, end));

test("a number or a date is found however the original writes it, and ordinary words are not", () => {
  assert.deepEqual(marked("La minera invertirá US$ 175 millones desde marzo; son mil empleos el próximo año.", "es"), [
    "175",
    "millones",
    "marzo",
    "mil",
    "el próximo año",
  ]);
  // The month has its capital; the verb and the short month forms that are also words are left alone.
  assert.deepEqual(marked("It may set out a plan. In May output was 1,200 tonnes, twice the level of March.", "en"), ["May", "1,200", "twice", "March"]);
  assert.deepEqual(marked("公司今年实现营业收入３,０２８亿元，同比增长10.3%，一个新项目年产铜精矿两万吨。", "zh"), [
    "今年",
    "３,０２８",
    "亿元",
    "10.3",
    "两万",
  ]);
  // A language whose number words are not read still gives up its digits and Chinese numerals.
  assert.deepEqual(marked("Perusahaan menambang dua juta ton, naik 12 persen.", "id"), ["12"]);
});

test("a figure the original only writes out in words is found: teens, tens, hundreds, ordinals, fractions, nouns that count, relative months", () => {
  assert.deepEqual(marked("Production reached twenty tonnes; seventy-five workers hold a fifth of the second-largest pit, up one percent.", "en"), [
    "twenty",
    "seventy",
    "five",
    "fifth",
    "second",
    "percent",
  ]);
  assert.deepEqual(marked("Shipments resume next month, a couple of weeks before year-end; output rose threefold in a decade.", "en"), [
    "next month",
    "couple",
    "year-end",
    "threefold",
    "decade",
  ]);
  assert.deepEqual(marked("Alcanzó veinte toneladas con quinientos trabajadores y un centenar de contratistas; el próximo mes cumple un año y medio.", "es"), [
    "veinte",
    "quinientos",
    "centenar",
    "próximo mes",
    "y medio",
  ]);
  // "segundo" opens every other Portuguese sentence as "according to": read only as the ordinal.
  assert.deepEqual(marked("Segundo a empresa, a mina atingiu vinte toneladas e é o segundo maior produtor, com duzentos trabalhadores.", "pt"), [
    "vinte",
    "segundo",
    "duzentos",
  ]);
  assert.deepEqual(marked("La mine a atteint vingt tonnes pour une centaine de salariés; c'est le deuxième site, d'ici la fin de l'année.", "fr"), [
    "vingt",
    "centaine",
    "deuxième",
    "fin de l'année",
  ]);
  // Left alone on purpose, being in every sentence: "one", the articles that stand for it, "first", "both".
  assert.deepEqual(marked("One of the firms said both would wait for the first ore; the tenant often agreed with someone.", "en"), []);
  assert.deepEqual(marked("Según la mesa, una empresa cuida el medio ambiente por medio de un plan.", "es"), []);
  // So the stretch reaches the judge, and nothing says the material is short of it.
  const worded = passagesOf(
    ["Output update", "The mine had a quiet month. Production reached twenty tonnes. The crew is unchanged.", ""],
    "en",
    "产量达到20吨",
  );
  assert.equal(worded.truncated, false);
  assert.match(worded.passages[1]!.text, /Production reached twenty tonnes\./);
});

test("a judge is shown the title whole and every stretch that states a figure; what fits is never chosen by the copy", () => {
  const filler = "La comunidad apoya el proyecto desde hace mucho tiempo y no tiene reparos sobre el entorno. ".repeat(5);
  const body = `La minera informó que invertirá US$ 175 millones en la planta. ${filler}La producción subirá a 5.200 toneladas por día.`;
  const shown = passagesOf(["Minera invertirá US$ 175 millones", body, ""], "es", "将投资1.75亿美元");
  assert.equal(shown.truncated, false);
  assert.deepEqual(
    shown.passages.map((p) => p.from),
    ["title", "body", "body"],
  );
  assert.equal(shown.passages[0]!.text, "Minera invertirá US$ 175 millones");
  assert.match(shown.passages[1]!.text, /^La minera informó que invertirá US\$ 175 millones en la planta\./);
  assert.match(shown.passages[2]!.text, /^….*La producción subirá a 5\.200 toneladas por día\.$/s);
  // The stretch between the two figures states none and is left out: pieces, not the article.
  assert.ok(shown.passages.reduce((sum, p) => sum + p.text.length, 0) < body.length);
  assert.deepEqual(passagesOf(["Minera invertirá US$ 175 millones", body, ""], "es", "完全不同的一份稿，写着9999"), shown);
  // The feed's summary is shown where the writer was shown it.
  assert.deepEqual(
    passagesOf(["T", "", "Sube 12% la producción."], "es", "").passages.map((p) => p.from),
    ["title", "feed"],
  );
});

test("more figures than a set keeps: the stretches sharing a digit run with the copy stay, and the judge is told the rest is missing", () => {
  const dense = Array.from({ length: 600 }, (_, i) => `Lot ${i} held ${i * 37} tonnes at ${(i % 9) + 1}.${i % 7} g/t.`).join(" ");
  // 17,131 is lot 463, deep in the text; 4.400 and 44 are one digit run.
  const shown = passagesOf(["Dense", dense, ""], "en", "第463批为17,131吨");
  assert.equal(shown.truncated, true);
  assert.ok(shown.passages.reduce((sum, p) => sum + p.text.length, 0) <= PASSAGE_CHARS);
  assert.ok(shown.passages.some((p) => p.text.includes("held 17131 tonnes")));
  assert.ok(!passagesOf(["Dense", dense, ""], "en", "没有数字").passages.some((p) => p.text.includes("held 17131 tonnes")));
  // Kept stretches stay in the order of the text.
  const lots = shown.passages.slice(1).map((p) => Number(/Lot (\d+)/.exec(p.text)![1]));
  assert.deepEqual(
    lots,
    [...lots].sort((a, b) => a - b),
  );
});

test("the order copies are drawn and numbered in is fixed by the batch alone; a batch is named by its Beijing days", () => {
  const ids = ["a", "b", "c", "d", "e"];
  const order = drawOrder("20261201-20261207", ids);
  assert.deepEqual([...order].sort(), ids);
  assert.deepEqual(drawOrder("20261201-20261207", [...ids].reverse()), order);
  assert.notDeepEqual(drawOrder("20261208-20261214", ids), order);
  assert.equal(batchName(new Date("2026-11-30T16:00:00Z"), new Date("2026-12-07T16:00:00Z")), "20261201-20261207");
  assert.equal(beijingDay("2026-12-01")!.toISOString(), "2026-11-30T16:00:00.000Z");
  assert.equal(beijingDay("2026-02-30"), null);
  assert.equal(beijingDay("12-01"), null);
});

test("the program answers a question only where it has a finding: any finding says the copy is wrong, a misread scale says how", () => {
  const scale = { field: "summary", token: "175亿美元", kind: "amount", problem: "scale_mismatch", class: "hard" } as const;
  const amount = { field: "summary", token: "4.4亿美元", kind: "amount", problem: "absent", class: "hard" } as const;
  const unsure = { field: "title", token: "12%", kind: "percent", problem: "absent", class: "soft" } as const;
  assert.deepEqual(toldBy([]), { hard: { scale: false, any: false }, all: { scale: false, any: false } });
  assert.deepEqual(toldBy([scale]), { hard: { scale: true, any: true }, all: { scale: true, any: true } });
  // An amount the original does not hold is flagged, though not as a scale: its catch shows under the second question.
  assert.deepEqual(toldBy([amount]), { hard: { scale: false, any: true }, all: { scale: false, any: true } });
  // What the check is unsure of counts only in the row that takes everything, a scale it is unsure of too.
  assert.deepEqual(toldBy([unsure]), { hard: { scale: false, any: false }, all: { scale: false, any: true } });
  assert.deepEqual(toldBy([{ ...scale, class: "soft" }, unsure]), { hard: { scale: false, any: false }, all: { scale: true, any: true } });
});

// ---- The draw, on the database ------------------------------------------------------------------------------------

const HOST = "https://figures.example.com";
const since = new Date("2026-11-30T16:00:00Z");
const until = new Date("2026-12-07T16:00:00Z");
const inWindow = new Date("2026-12-03T04:00:00Z");
const BODY =
  "La minera informó que invertirá US$ 175 millones en la ampliación de su planta de cobre en Antofagasta. Las obras comenzarán el 18 de noviembre de 2026.";
const RIGHT = "该矿企将投资1.75亿美元扩建安托法加斯塔铜厂，工程于2026年11月18日开工。";
const WRONG = "该矿企将投资175亿美元扩建安托法加斯塔铜厂，工程于2026年11月18日开工。";

/**
 * A source, and the site its permission covers (none: the source has no permission on file). `tighten` turns the
 * permission, which otherwise allows every use, into one that does not.
 */
async function source(id: string, permitted: string | null, tighten?: (policy: typeof sourcePolicyExample) => void) {
  await sql`INSERT INTO sources (id, name, kind, tier, lane, participation_mode, next_fetch_at) VALUES (${id}, ${`合成来源 ${id}`}, 'rss', 'T2', 'news', 'editorial', '2100-01-01')`;
  if (!permitted) return;
  if (!tighten) {
    await grantDateFixture(id, [`${permitted}/`]);
    return;
  }
  const scope = { hosts: [new URL(permitted).hostname], path_prefixes: ["/"], document_types: [], excluded_content: [] };
  const policy = structuredClone(sourcePolicyExample);
  Object.assign(policy, { source_id: id, scope, evidence: policy.evidence.map((evidence) => ({ ...evidence, scope })) });
  tighten(policy);
  await saveSourcePolicy(id, { policy, expectedVersion: null, reason: "Synthetic fixture: a use the source does not allow" }, "test");
}
async function featured(
  id: string,
  opts: {
    source?: string;
    judged?: string | null;
    shown?: string;
    picked?: Date | null;
    selected?: boolean;
    visibility?: "public" | "withdrawn";
    post?: boolean;
    revision?: number;
    body?: string;
  } = {},
) {
  const sourceId = opts.source ?? "fs-open";
  const url = `${HOST}/${id}`;
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at, language, revision, body_text, body_status, raw)
    VALUES (${id}, ${sourceId}, ${id}, ${url}, 'Minera invertirá US$ 175 millones en su planta', ${inWindow}, ${inWindow}, 'es', ${opts.revision ?? 1}, ${opts.body ?? BODY}, 'ok', '{}')`;
  if (opts.judged !== null)
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, selected, score, subjects, title_zh, summary_zh, output)
      VALUES (${id}, 1, 'model', 'pass', true, 70, ${[] as string[]}::text[], '矿企扩建铜厂', ${opts.judged ?? RIGHT},
        ${sql.json({ prefilter: { label: "PASS", reason: "合成" }, scores: [70, 71], writer: "understand", fact: { title: "扩建", occurredAt: "2026-11-18" } })})`;
  const picked = opts.picked === undefined ? inWindow : opts.picked;
  const selected = opts.selected ?? true;
  await sql`INSERT INTO publications (article_id, title, summary, reason, source_id, channel, url, discovered_at, timeline_at, sort_at, visibility, eligible, selected,
      selection_candidate, score, visible_after, search_text, first_public_at, first_publication_observed, first_selected_at, is_original_post)
    VALUES (${id}, '矿企扩建铜厂', ${opts.shown ?? opts.judged ?? RIGHT}, '扩建金额大', ${sourceId}, 'news', ${url}, ${inWindow}, ${inWindow}, ${inWindow}, ${opts.visibility ?? "public"}, true, ${selected},
      ${selected}, 70, ${inWindow}, '', ${inWindow}, true, ${picked}, ${opts.post ?? false})`;
  // A post readers are shown: one whose admission was decided (items.ts originalPostAdmissionCondition).
  if (opts.post) await sql`UPDATE publications SET original_post_admission_required = false WHERE article_id = ${id}`;
}
const rowsOf = (file: string) =>
  file
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
const written = async () =>
  (
    await sql<{ checks: number; links: number; analyses: number }[]>`
      SELECT (SELECT count(*)::int FROM enrichment.analysis_checks) AS checks, (SELECT count(*)::int FROM entities.article_links) AS links,
        (SELECT count(*)::int FROM analyses) AS analyses`
  )[0];

test("a window holds the featured copies readers see now; the rest is left out and counted; nothing is written", async () => {
  await source("fs-open", HOST);
  await source("fs-closed", null);
  // A permission on file that covers another site says nothing of these pages.
  await source("fs-elsewhere", "https://elsewhere.example.com");
  // May be kept and read here, may not be sent to an outside model: both judges are outside models.
  await source("fs-unsent", HOST, (policy) => {
    policy.permissions.external_model = "deny";
  });
  // May be sent to an outside model, may not be kept: the set would keep its passages in a second place.
  await source("fs-unkept", HOST, (policy) => {
    policy.permissions.store_fulltext = "deny";
  });
  await source("fs-unread", HOST, (policy) => {
    policy.permissions.process_locally = "deny";
  });
  // Allowed on a condition nobody has shown to be met: not an allow.
  await source("fs-conditional", HOST, (policy) => {
    policy.conditions = ["attribution_required"];
  });
  await featured("fs-right");
  await featured("fs-wrong", { judged: WRONG });
  // A person corrected the copy after the judgement: readers see the corrected one, and that is the one in the set.
  await featured("fs-revised", { judged: WRONG, shown: RIGHT });
  await featured("fs-invented", { judged: "该矿企将扩建安托法加斯塔铜厂，预计带动3,900个岗位。" });
  await featured("fs-earlier", { picked: new Date("2026-11-20T04:00:00Z") });
  await featured("fs-unpicked", { selected: false, picked: null });
  // Released among the picks in the window, and not among them now: dropped from the picks, or taken down by a person.
  await featured("fs-dropped", { selected: false });
  await featured("fs-takendown", { visibility: "withdrawn" });
  await featured("fs-post", { post: true });
  await featured("fs-closed-1", { source: "fs-closed" });
  await featured("fs-elsewhere-1", { source: "fs-elsewhere" });
  await featured("fs-unsent-1", { source: "fs-unsent" });
  await featured("fs-unkept-1", { source: "fs-unkept" });
  await featured("fs-unread-1", { source: "fs-unread" });
  await featured("fs-conditional-1", { source: "fs-conditional" });
  await featured("fs-changed", { revision: 2 });
  await featured("fs-unjudged", { judged: null });

  const before = await written();
  const set = await drawFigureSet(sql, { since, until, at: new Date() }, 80);
  assert.deepEqual(await written(), before);

  assert.equal(set.summary.batch, "20261201-20261207");
  assert.equal(set.summary.featured, 13);
  assert.deepEqual(set.summary.left_out, { post: 1, no_permit: 6, missing: 1, not_judged: 0, superseded: 0, stale: 1 });
  assert.equal(set.summary.usable, 4);
  assert.equal(set.summary.drawn, 4);

  const materials = rowsOf(set.files["materials.jsonl"]!);
  const order = drawOrder("20261201-20261207", ["fs-right", "fs-wrong", "fs-revised", "fs-invented"]);
  assert.deepEqual(
    materials.map((m) => m.article_id),
    order,
  );
  assert.deepEqual(
    materials.map((m) => m.material),
    ["F0001", "F0002", "F0003", "F0004"],
  );
  const of = (id: string) => materials.find((m) => m.article_id === id)!;
  const number = (id: string) => of(id).material as string;
  assert.deepEqual(of("fs-revised").copy, { title: "矿企扩建铜厂", summary: RIGHT, reason: "扩建金额大", fact_date: "2026-11-18" });
  assert.equal((of("fs-wrong").copy as { summary: string }).summary, WRONG);
  const passages = of("fs-wrong").passages as Array<{ from: string; text: string }>;
  assert.equal(passages[0]!.text, "Minera invertirá US$ 175 millones en su planta");
  assert.ok(passages.some((p) => p.from === "body" && p.text.includes("US$ 175 millones") && p.text.includes("18 de noviembre de 2026")));
  assert.deepEqual(
    [of("fs-wrong").truncated, of("fs-wrong").partial, of("fs-wrong").image, of("fs-wrong").words_unread, of("fs-wrong").language],
    [false, false, false, false, "es"],
  );
  // Nothing a judge opens says what the program found.
  for (const name of ["materials.jsonl", "items.jsonl", "set.json"])
    assert.doesNotMatch(set.files[name]!, /verdict|findings|scale_mismatch|absent|"hard"|"soft"/);

  const items = rowsOf(set.files["items.jsonl"]!);
  assert.equal(items.length, 8);
  assert.deepEqual(items[0], { item: "F0001-scale", critical: true, material: "F0001", question: "scale", options: { no: "没有", yes: "有" } });
  assert.deepEqual(items[1], { item: "F0001-any", critical: false, material: "F0001", question: "any", options: { no: "没有", yes: "有" } });

  const told = (name: string) => Object.fromEntries(rowsOf(set.files[name]!).map((row) => [row.item, row.answer]));
  assert.ok(Object.values(told("recorded.published.jsonl")).every((answer) => answer === "no"));
  const hard = told("recorded.checker-hard.jsonl");
  // The program calls the amount written 100 times too large; the corrected copy and the right one it leaves alone.
  assert.deepEqual([hard[`${number("fs-wrong")}-scale`], hard[`${number("fs-wrong")}-any`]], ["yes", "yes"]);
  for (const id of ["fs-right", "fs-revised"]) assert.deepEqual([hard[`${number(id)}-scale`], hard[`${number(id)}-any`]], [null, null]);
  // A count the original does not hold: the program is unsure of it, so only the row that takes every finding says so.
  const all = told("recorded.checker-all.jsonl");
  assert.deepEqual([hard[`${number("fs-invented")}-any`], all[`${number("fs-invented")}-any`], all[`${number("fs-invented")}-scale`]], [null, "yes", null]);
  const checker = rowsOf(set.files["checker.jsonl"]!);
  assert.equal(checker.find((row) => row.material === number("fs-revised"))!.verdict, "ok");
  assert.equal(checker.find((row) => row.material === number("fs-wrong"))!.verdict, "hard");

  // Fewer copies than the window holds: the first of the same order.
  const two = await drawFigureSet(sql, { since, until, at: new Date() }, 2);
  assert.equal(two.summary.usable, 4);
  assert.deepEqual(
    rowsOf(two.files["materials.jsonl"]!).map((m) => m.article_id),
    order.slice(0, 2),
  );

  // A check of the copy readers see is a check of another text than the judgement's: asked to store it, the check refuses.
  const [judgement] = await sql<{ id: string }[]>`SELECT id::text AS id FROM analyses WHERE article_id = 'fs-right'`;
  await assert.rejects(
    observeAnalysis(
      { articleId: "fs-right", analysisId: Number(judgement!.id), language: "es" },
      { copy: { titleZh: "矿企扩建铜厂", summaryZh: WRONG, reasonZh: null } },
    ),
    /never stored/,
  );
  assert.deepEqual(await written(), before);
});

test("the command writes a window once, and the exam reads the judged set", async () => {
  const script = fileURLToPath(new URL("../scripts/figure-set.ts", import.meta.url));
  const root = mkdtempSync(path.join(tmpdir(), "figure-set-"));
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [script, ...args, "--out", root], { env: process.env, encoding: "utf8" });
  const first = await run("--since", "2026-12-01", "--until", "2026-12-08");
  assert.match(first.stdout, /数字和日期抽题 20261201-20261207/);
  assert.match(first.stdout, /读者现在看得到的精选稿：13 篇/);
  assert.match(first.stdout, /帖子原文 1；来源现在不许外传或留存正文 6；稿件或判定已不在 1；原文在判定后变了 1/);
  assert.match(first.stdout, /出题：4 篇（可出题 4 篇），每篇两问/);
  const dir = path.join(root, "exams", "figures", "20261201-20261207");
  assert.deepEqual(readdirSync(dir).sort(), [
    "checker.jsonl",
    "items.jsonl",
    "materials.jsonl",
    "recorded.checker-all.jsonl",
    "recorded.checker-hard.jsonl",
    "recorded.published.jsonl",
    "set.json",
  ]);
  await assert.rejects(run("--since", "2026-12-01", "--until", "2026-12-08"), /a window is drawn once/);
  await assert.rejects(run("--since", "2026-12-08", "--until", "2026-12-01"), /usage: figure-set\.ts/);
  await assert.rejects(run("--since", "2026-12-01"), /usage: figure-set\.ts/);
  // A window with no usable copy writes nothing.
  const empty = await run("--since", "2026-10-01", "--until", "2026-10-08");
  assert.match(empty.stdout, /没有可出题的稿，什么都没写/);
  assert.ok(!existsSync(path.join(root, "exams", "figures", "20261001-20261007")));

  // Two judges answer back to back; the report holds the site and the program against what they agree on.
  const materials = rowsOf(readFileSync(path.join(dir, "materials.jsonl"), "utf8"));
  const wrong = materials.find((m) => m.article_id === "fs-wrong")!.material as string;
  const absent = materials.find((m) => m.article_id === "fs-invented")!.material as string;
  const answers = (judge: string, yes: string[]) =>
    rowsOf(readFileSync(path.join(dir, "items.jsonl"), "utf8"))
      .map((row) => `${JSON.stringify({ item: row.item, judge, answer: yes.includes(row.item as string) ? "yes" : "no", basis: "合成" })}\n`)
      .join("");
  // An amount off by a scale is also a figure that is not the original's: "yes" to both questions.
  const yes = [`${wrong}-scale`, `${wrong}-any`, `${absent}-any`];
  writeFileSync(path.join(dir, "labels.claude.jsonl"), answers("claude", yes));
  writeFileSync(path.join(dir, "labels.codex.jsonl"), answers("codex", yes));
  mkdirSync(path.join(root, "samples"), { recursive: true });
  const [reading] = readSets(root).facts;
  assert.deepEqual([reading!.set, reading!.batch, reading!.items, reading!.critical], ["figures", "20261201-20261207", 8, 4]);
  const sitting = (name: string) => reading!.sittings.find((s) => s.name === name)!.reading.decided!;
  // The site: one copy off by a scale; two copies in all with a figure that is not the original's.
  assert.deepEqual(sitting("published").critical, { right: 3, wrong: [`${wrong}-scale`], untold: [] });
  assert.deepEqual([sitting("published").other.right, [...sitting("published").other.wrong].sort()], [2, [`${wrong}-any`, `${absent}-any`].sort()]);
  // The program's sure findings: the scale found and nothing found wrongly; the invented count is a miss of theirs
  // (2 wrong copies, 1 caught), and a catch of the row that takes the unsure findings too.
  assert.deepEqual(
    [sitting("checker-hard").critical.right, sitting("checker-hard").critical.wrong, sitting("checker-hard").critical.untold.length],
    [1, [], 3],
  );
  assert.deepEqual([sitting("checker-hard").other.right, sitting("checker-hard").other.wrong], [1, []]);
  assert.ok(sitting("checker-hard").other.untold.includes(`${absent}-any`));
  assert.deepEqual([sitting("checker-all").other.right, sitting("checker-all").other.wrong, sitting("checker-all").other.untold.length], [2, [], 2]);
});
