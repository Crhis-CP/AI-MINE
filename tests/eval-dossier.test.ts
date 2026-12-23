// TASK-1044 强模型同题对比: the question, the program checks, the blind sheet and the reading (pure); and, with an
// isolated database and a local DeepSeek stub, a run that asks the three contenders the same thing, stays under the
// approved money, pays nothing twice, waits out peak hours, leaves the site's spend known and writes no analysis.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { readCurrentSourcePolicy, saveSourcePolicy } from "@amp/backend/admin/sources";
import { REPO_ROOT } from "@amp/backend/config";
import { upsertMaterial } from "@amp/backend/content/materials";
import { closeDb, sql } from "@amp/backend/db";
import { loadAnalyzeInput } from "@amp/backend/editorial/analyze";
import { stopBoss } from "@amp/backend/jobs/queue";
import { isProviderPeak } from "@amp/backend/providers/llm";
import { evaluateUsageProtection } from "../packages/backend/src/providers/usage-protection.ts";
import {
  AnswerSchema,
  APPROVED_YUAN,
  ARMS,
  checkAnswer,
  cutReports,
  type Item,
  Label,
  parseLines,
  passes,
  QUESTION,
  readResults,
  renderReading,
  sheetOf,
  STORED_ARM,
  storedAnswer,
  yuanCap,
  type Report,
  type ResultLine,
} from "../scripts/eval-dossier-core.ts";
import { freeze, run, useDeepSeekAccount, type Clock, type Sample } from "../scripts/eval-dossier.ts";
import { keyTag, OFF_PEAK_PRICES, pricedTag, usageYuan } from "../scripts/eval-writing-core.ts";
import { boundEvaluationFixture } from "./bound-eval-fixture.ts";
import { DROP_RESPONSE, gate, Reply, stub, tag } from "./setup.ts";
import { installUsageFixtureForModel, installUsageProtectionFixture } from "./usage-protection-fixture.ts";

const exec = promisify(execFile);
const dir = mkdtempSync(path.join(tmpdir(), "eval-dossier-"));
after(async () => {
  rmSync(dir, { recursive: true, force: true });
  await stopBoss();
  await closeDb();
});
const [BASE, THINK, PRO] = ARMS.map((a) => a.key) as [string, string, string];

// ---- pure ----------------------------------------------------------------------------------------------------------

const report: Report = {
  title: "Codelco halts Andina after spill",
  date: "2026-11-20",
  body: "Codelco halted its Andina mine in Chile on Friday.\nCanada's Teck said it would “buy 12,000 tonnes” of concentrate from the state company.",
  language: "en",
};

test("the question's own example is a valid answer; a malformed row is dropped, a missing list is no answer", () => {
  const example = AnswerSchema.parse(JSON.parse(QUESTION.split("\n").at(-1)!));
  assert.deepEqual(
    example.places.map((p) => [p.code, p.role]),
    [
      ["CL", "direct"],
      ["CA", "linked"],
    ],
  );
  const loose = AnswerSchema.parse({
    what: "x",
    places: [{ code: "uk", role: "linked", quote: "q" }, { code: "Chile", role: "direct", quote: "q" }, { code: "PE", role: "host", quote: "q" }, "junk"],
    figures: [{ what: "w", value: "12", quote: "" }],
  });
  assert.deepEqual(loose, { what: "x", places: [{ code: "GB", role: "linked", quote: "q" }], figures: [] });
  assert.equal(AnswerSchema.safeParse({ what: "x", places: [] }).success, false);
});

test("every contender reads the same texts, cut at the same place", () => {
  const long = { ...report, body: "矿".repeat(50_000) };
  assert.equal(cutReports([long])[0]!.body.length, 20_000);
  assert.deepEqual(
    cutReports(Array.from({ length: 8 }, () => long)).map((r) => r.body.length),
    Array(8).fill(7_500),
  );
});

test("a quote must be in the texts word for word, and a figure must agree with the quote it cites", () => {
  const answer = {
    what: "",
    places: [
      { code: "CL", role: "direct" as const, quote: "halted its Andina mine in Chile on Friday. Canada's Teck" },
      { code: "CA", role: "linked" as const, quote: "Teck of Canada" },
    ],
    figures: [
      { what: "采购量", value: "1.2万吨", quote: 'it would "buy 12,000 tonnes" of concentrate' },
      { what: "采购量", value: "2万吨", quote: 'it would "buy 12,000 tonnes" of concentrate' },
      { what: "采购量", value: "1.2万吨", quote: "will buy 12,000 tonnes" },
    ],
  };
  assert.deepEqual(checkAnswer(answer, [report]), { places: [true, false], figures: ["ok", "wrong", "no_quote"] });
});

test("the stored six roles read as the two ends, provinces as their country, background as nothing", () => {
  const { places } = storedAnswer([
    { code: "AR-J", role: "event_location", quote: "a" },
    { code: "CA", role: "headquarters", quote: "b" },
    { code: "US", role: "background", quote: "c" },
    { code: "EU", role: "rule_scope", quote: "d" },
  ]);
  assert.deepEqual(
    places.map((p) => [p.code, p.role]),
    [
      ["AR", "direct"],
      ["CA", "linked"],
      ["EU", "direct"],
    ],
  );
});

test("the money approved for this comparison can be lowered, not raised", () => {
  assert.equal(yuanCap(null), APPROVED_YUAN);
  assert.equal(yuanCap(5), 5);
  assert.throws(() => yuanCap(APPROVED_YUAN + 0.01), /先问 Owner/);
  const price = OFF_PEAK_PRICES["deepseek-v4-pro"]!,
    key = `deepseek:evaluate_dossier:deepseek-v4-pro:abc:${pricedTag("0123456789abcdef", PRO, price, "eval-dossier")}`;
  assert.deepEqual(keyTag(key, "0123456789abcdef", "eval-dossier", ""), { runModel: PRO, price });
  assert.equal(keyTag(key, "0123456789abcdef"), null, "the writing comparison does not read this one's requests");
});

const items: Item[] = ["a1", "a2", "a3", "e1"].map((item) => ({
  item,
  kind: item.startsWith("e") ? ("event" as const) : ("article" as const),
  articles: [item],
  title: `标题 ${item}`,
  guide: "导读",
  url: "https://example.invalid/",
  candidates: item === "a1" ? ["CL", "PE"] : [],
}));
const line = (item: string, arm: string, places: Record<string, "direct" | "linked">, figures: [string, string][] = []): ResultLine => ({
  item,
  arm,
  answer: {
    what: "",
    places: Object.entries(places).map(([code, role]) => ({ code, role, quote: `${code} in ${item}` })),
    figures: figures.map(([value, what]) => ({ value, what, quote: `the ${value} quote` })),
  },
  checks: { places: Object.keys(places).map(() => true), figures: figures.map(() => "ok" as const) },
  error: null,
  receiptId: 1,
  usage: { tokensIn: 1_000, cached: 0, tokensOut: 1_000, reasoning: 0 },
  seconds: 2,
});
const noAnswer = (item: string, arm: string): ResultLine => ({ ...line(item, arm, {}), answer: null, checks: null, error: "回答达到长度上限" });
const results: ResultLine[] = [
  line("a1", BASE, { CL: "direct" }, [["12万吨", "年产量"]]),
  line("a1", THINK, { CL: "direct", CA: "linked" }, [["12万吨", "年产能"]]),
  line("a1", PRO, { CL: "direct", CA: "linked" }, [["12万吨", "年产量"]]),
  line("a1", STORED_ARM, { CL: "linked" }),
  line("a2", BASE, { PE: "linked" }),
  line("a2", THINK, { PE: "direct" }),
  line("a2", PRO, { PE: "direct", US: "linked" }),
  line("a3", BASE, { AR: "direct" }),
  noAnswer("a3", THINK),
  line("a3", PRO, { AR: "direct" }),
  line("e1", BASE, {}),
  line("e1", THINK, { CD: "direct" }),
  line("e1", PRO, { CD: "direct" }),
  // The run stopped here: an item not every contender was asked does not count.
  line("a9", BASE, { AU: "direct" }),
];

test("the judge's sheet carries every country and figure anyone gave, and neither who gave it nor the role given", () => {
  const sheet = sheetOf(items, results);
  assert.deepEqual(
    sheet.map((s) => s.item),
    ["a1", "a2", "a3", "e1"],
  );
  assert.deepEqual(sheet[0]!.places, [
    { code: "CA", quotes: ["CA in a1"] },
    { code: "CL", quotes: ["CL in a1"] },
    { code: "PE", quotes: [] },
  ]);
  assert.deepEqual(sheet[0]!.figures, [
    {
      value: "12万吨",
      quotes: ["the 12万吨 quote"],
      claims: [
        { id: "f1", what: "年产能" },
        { id: "f2", what: "年产量" },
      ],
    },
  ]);
  assert.doesNotMatch(JSON.stringify(sheet), /deepseek|stored|direct|linked/);
  // What the program refused is not shown, so not judged either.
  const refused = results.map((r) => (r.item === "a2" && r.arm === PRO ? { ...r, checks: { places: [true, false], figures: [] } } : r));
  assert.deepEqual(
    sheetOf(items, refused)[1]!.places.map((p) => p.code),
    ["PE"],
  );
});

const label = (item: string, places: Record<string, string>, wrong: string[] | null = [], judge = "claude") =>
  Label.parse({ item, judge, places, wrong, judged_at: "2026-12-23T00:00:00Z" });
const labels = [
  label("a1", { CL: "direct", CA: "linked", PE: "none" }, ["f1"]),
  label("a2", { PE: "direct", US: "none" }),
  label("a3", { AR: "direct" }),
  label("e1", { CD: "direct" }, null),
];

test("the reading counts an item right only when every country has its role, and pairs each contender with today's model", () => {
  const r = readResults(items, results, labels);
  const arm = (key: string) => r.arms.find((a) => a.arm === key)!;
  // today's model: a1 misses Canada, a2 has the wrong end, a3 right, e1 misses the only country.
  assert.deepEqual([arm(BASE).items, arm(BASE).right, arm(BASE).missed, arm(BASE).swapped, arm(BASE).extra], [4, 1, 2, 1, 0]);
  // reasoning first: a3 gave no answer, which is wrong and misses Argentina.
  assert.deepEqual([arm(THINK).right, arm(THINK).unanswered, arm(THINK).missed], [3, 1, 1]);
  assert.deepEqual([arm(PRO).right, arm(PRO).extra], [3, 1]);
  assert.equal(arm(STORED_ARM).items, 1);
  assert.deepEqual(arm(THINK).figures, { read: 1, wrong: 1 });
  assert.deepEqual(arm(PRO).figures, { read: 1, wrong: 0 });
  const usage = { tokensIn: 1_000, cached: 0, tokensOut: 1_000 };
  assert.equal(arm(PRO).yuanPerItem, usageYuan(usage, OFF_PEAK_PRICES["deepseek-v4-pro"]!));
  assert.equal(arm(THINK).yuanPerItem, usageYuan(usage, OFF_PEAK_PRICES["deepseek-flash"]!), "the -think preset bills as flash");
  const pair = r.pairs.find((p) => p.arm === THINK)!;
  assert.deepEqual([pair.onlyArm, pair.onlyAgainst, pair.gain, pair.read, pair.wrong, pair.againstWrong], [3, 1, 0.5, 2, 1, 0]);
  const strong = r.pairs.find((p) => p.arm === PRO && p.against === THINK)!;
  assert.deepEqual([strong.items, strong.onlyArm, strong.onlyAgainst, strong.gain], [4, 1, 1, 0]);
  assert.equal(passes(pair), false, "one more wrong figure");
  assert.equal(readResults(items, results, labels, "event").items, 1);
  const text = renderReading(items, results, labels);
  assert.match(text, /只有一方判过，是临时读数/);
  assert.match(text, /\| 强模型 比 现用模型 \| 4 \| 2 \| 0 \| \+50（/);
  // A judge answers the whole sheet: a country that a contender gave, and one that only the title names.
  assert.throws(() => readResults(items, results, [label("a2", { PE: "direct" })]), /判定里缺 US/);
  assert.throws(() => readResults(items, results, [...labels, label("a1", { CL: "direct", CA: "linked" }, [], "codex")]), /codex 的判定里缺 PE/);
  assert.throws(() => readResults(items, results, [label("a1", { CL: "direct", CA: "linked", PE: "none" }, ["f3"])]), /f3 不在表上/);
});

test("the pass line: ten points more right with the interval above zero, and figures read with no more of them wrong", () => {
  const p = { arm: PRO, against: BASE, items: 160, onlyArm: 30, onlyAgainst: 10, gain: 0.125, low: 0.05, high: 0.2, read: 300, wrong: 3, againstWrong: 3 };
  assert.equal(passes(p), true);
  assert.equal(passes({ ...p, gain: 0.09 }), false);
  assert.equal(passes({ ...p, low: 0 }), false);
  assert.equal(passes({ ...p, wrong: 4 }), false);
  assert.equal(passes({ ...p, read: 0, wrong: 0, againstWrong: 0 }), false);
  const unread = labels.map((l) => ({ ...l, wrong: null }));
  assert.match(renderReading(items, results, unread), /\| 强模型 比 现用模型 \|.*\| 数字还没判 \|/);
});

test("two judges: a role either accepts is right, a figure is wrong only when both say so, the later label of one replaces the earlier", () => {
  const second = [
    label("a1", { CL: "direct", CA: "none", PE: "none" }, [], "codex"),
    label("a2", { PE: "direct|linked", US: "linked" }, [], "codex"),
    label("a3", { AR: "direct", BR: "linked" }, [], "codex"),
  ];
  const r = readResults(items, results, [label("a1", { CL: "none", CA: "none", PE: "none" }), ...labels, ...second]);
  assert.deepEqual([r.items, r.twice, r.judges], [4, 3, ["claude", "codex"]]);
  const arm = (key: string) => r.arms.find((a) => a.arm === key)!;
  // Canada may be left out of a1; Peru may be either end of a2, and the United States may be there; Brazil, which one
  // judge added to a3 and nobody gave, may be left out.
  assert.equal(arm(BASE).right, 3);
  assert.equal(arm(PRO).right, 4);
  assert.equal(arm(THINK).figures.wrong, 0);
  assert.throws(() => label("a1", { CL: "host" }), /两可/);
});

test("a bad line is named by its number", () => {
  assert.throws(() => parseLines('{"item":"a"}\n\n{bad', (v) => v, "labels.jsonl"), /labels\.jsonl 第 3 行/);
});

// ---- with a database and a local provider stub ---------------------------------------------------------------------

/** A Saturday evening. No hour is a peak one here: attempts carry the real time this file ran, which may be one. */
const SATURDAY: Clock = { now: () => new Date("2026-12-26T12:00:00Z"), isPeak: () => false };
const usage = { prompt_tokens: 4_000, completion_tokens: 1_000, prompt_tokens_details: { cached_tokens: 0 } };
const asJson = (content: string, model: string, finish_reason = "stop") => ({ model, choices: [{ message: { content }, finish_reason }], usage });
/** The contender a request comes from: flash with reasoning off, flash, or pro. */
const contender = (body: { model: string; thinking?: { type: string } }) =>
  body.thinking?.type === "disabled" ? BASE : body.model === "deepseek-flash" ? THINK : PRO;

async function article(name: string, body: string) {
  const { analysisInput } = await boundEvaluationFixture({
    title: `${name} mine news`,
    body,
    source: `Dossier source ${name}`,
    tier: "T2",
    kind: "rss",
    firstParty: false,
    publishedAt: "2026-12-20T00:00:00Z",
  });
  return analysisInput;
}
async function questions(name: string, count: number) {
  const run = tag(),
    list: Item[] = [];
  for (let n = 1; n <= count; n++) {
    const a = await article(`${name}-${n}-${run}`, `Codelco halted item-${n}-${run} in Chile. Teck of Canada will buy 12,000 tonnes. `.repeat(4));
    list.push({ item: `${name}-${n}`, kind: "article", articles: [a.id], title: "标题", guide: "导读", url: a.url, candidates: ["CL"] });
  }
  const file = path.join(dir, `${name}.jsonl`);
  writeFileSync(file, list.map((i) => JSON.stringify(i)).join("\n"));
  return { list, file, out: (f: string) => path.join(dir, `${name}-${f}`) };
}
const linesOf = (file: string) => parseLines(readFileSync(file, "utf8"), (v) => v as ResultLine);
const good = JSON.stringify({
  what: "停产",
  places: [
    { code: "CL", role: "direct", quote: "in Chile. Teck of Canada will buy", article: 1 },
    { code: "CA", role: "linked", quote: "Teck of Canada will buy 12,000 tonnes", article: 1 },
  ],
  figures: [{ what: "采购量", value: "1.2万吨", quote: "will buy 12,000 tonnes", article: 1 }],
});
/** What the half-hourly job last read from the provider's balance page. */
const balance = (
  yuan: number,
  at = new Date(),
) => sql`INSERT INTO settings(key, value) VALUES ('models.balance', ${sql.json({ deepseek: { yuan, at: at.toISOString() } })})
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
async function withProvider<T>(answer: Parameters<typeof stub>[0], work: (provider: Awaited<ReturnType<typeof stub>>) => Promise<T>, registered = true) {
  const provider = await stub(answer),
    before = { DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL, DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY };
  Object.assign(process.env, { DEEPSEEK_BASE_URL: `${provider.url}/v1`, DEEPSEEK_API_KEY: "test-key" });
  try {
    if (registered) for (const { key } of ARMS) await installUsageFixtureForModel(key);
    else await installUsageProtectionFixture();
    await balance(1_000);
    return await work(provider);
  } finally {
    for (const [k, v] of Object.entries(before))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    await provider.close();
  }
}

test("three contenders get the same request; the cap stops before the money is over; a second run pays only for what is missing", async () => {
  const q = await questions("cap", 3),
    second = await article(`cap-extra-${tag()}`, "Codelco said Chile's regulator let Andina restart. ".repeat(4));
  // One of the three is an event with two reports.
  q.list[2] = { ...q.list[2]!, item: "cap-event", kind: "event", articles: [...q.list[2]!.articles, second.id] };
  writeFileSync(q.file, q.list.map((i) => JSON.stringify(i)).join("\n"));
  await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, relevance, category, subjects, score, selected, title_zh, summary_zh, output)
    VALUES (${q.list[0]!.articles[0]!}, 1, 'model', 'deepseek-flash', 'v', 'pass', 'production', '{}', 70, true, '标题', '导读',
      ${sql.json({ geography: { state: "ok", assignments: [{ code: "CL", role: "event_location", quote: "in Chile" }] } })})`;
  const analyses = async () => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM analyses`)[0]!.n;
  const before = await analyses();
  const bodies: { model: string; messages: unknown; max_tokens: number; thinking?: { type: string } }[] = [];
  await withProvider(
    (_hit, req) => {
      const body = JSON.parse(req.body);
      bodies.push(body);
      return asJson(good, body.model);
    },
    async (provider) => {
      const samples = q.out("samples.json"),
        sample = await freeze({ items: q.file, out: samples });
      assert.equal(sample.items.length, 3);
      assert.deepEqual(sample.skipped, []);
      // Output only, the event counted half as long again: 3.5 × (800 + 3,300 at flash's price, 3,300 at pro's) = 0.21.
      assert.ok(sample.estimate >= 0.21 && sample.estimate < 0.25, String(sample.estimate));
      assert.equal(provider.hits(), 0, "freezing asks no model");
      assert.equal(sample.items.find((i) => i.item === "cap-1")!.stored?.places[0]?.code, "CL");

      // An item bills 2 × 0.008 + 0.0315 = 0.0475 yuan here, but may cost 0.84 at the peak price: one fits, two do not.
      const first = await run({ sample: samples, out: q.out("first.jsonl"), cap: 0.86, clock: SATURDAY });
      assert.deepEqual([first.stopReason, first.asked, first.left], ["yuan_cap", 1, 2]);
      assert.equal(provider.hits(), 3);
      const [a, b, c] = bodies;
      assert.deepEqual(new Set([a!, b!, c!].map(contender)), new Set([BASE, THINK, PRO]));
      assert.deepEqual(a!.messages, b!.messages);
      assert.deepEqual(a!.messages, c!.messages);
      assert.deepEqual(Object.fromEntries([a!, b!, c!].map((x) => [contender(x), x.max_tokens])), { [BASE]: 4_000, [THINK]: 16_000, [PRO]: 16_000 });

      const again = await run({ sample: samples, out: q.out("again.jsonl"), clock: SATURDAY });
      assert.deepEqual([again.asked, again.left, again.stopReason], [3, 0, null]);
      assert.equal(provider.hits(), 9, "what was answered is not asked again");
      const event = bodies.find((x) => JSON.stringify(x.messages).includes("cap-extra"))!;
      assert.match(JSON.stringify(event.messages), /以上共 2 篇/);
      const lines = linesOf(q.out("again.jsonl"));
      for (const item of q.list) assert.equal(lines.filter((l) => l.item === item.item && l.arm !== STORED_ARM && l.answer).length, 3, item.item);
      assert.deepEqual(
        lines.filter((l) => l.arm === STORED_ARM).map((l) => l.item),
        ["cap-1"],
      );
      const one = lines.find((l) => l.arm === PRO)!;
      assert.deepEqual(one.checks, { places: [true, true], figures: ["ok"] });
      assert.deepEqual(one.usage, { tokensIn: 4_000, cached: 0, tokensOut: 1_000, reasoning: 0 });
      assert.ok(one.seconds !== null);
      assert.equal(again.spent.total.toFixed(4), (3 * (2 * 0.008 + 0.0315)).toFixed(4));
      assert.equal(sheetOf(q.list, lines).length, 3);
      await assert.rejects(run({ sample: samples, out: q.out("again.jsonl"), clock: SATURDAY }), /已存在/);
      // What was answered never goes near the gateway again, where another address would make it a new request.
      process.env.DEEPSEEK_BASE_URL = `${provider.url}/v2`;
      const moved = await run({ sample: samples, out: q.out("moved.jsonl"), clock: SATURDAY });
      assert.deepEqual([moved.asked, provider.hits()], [3, 9]);
      assert.deepEqual(linesOf(q.out("moved.jsonl")), lines);
      // Another prompt, model, limit or price since the freeze is another comparison.
      writeFileSync(q.out("other.json"), JSON.stringify({ ...sample, recipe: "other" } satisfies Sample));
      await assert.rejects(run({ sample: q.out("other.json"), out: q.out("other.jsonl"), clock: SATURDAY }), /价格改过/);
      // The money was approved once: questions frozen again start from what was spent already.
      await freeze({ items: q.file, out: q.out("refrozen.json") });
      const refrozen = await run({ sample: q.out("refrozen.json"), out: q.out("refrozen.jsonl"), cap: 0.86, clock: SATURDAY });
      assert.deepEqual([refrozen.stopReason, refrozen.asked, provider.hits()], ["yuan_cap", 0, 9]);
      assert.equal(refrozen.spent.total, again.spent.total);
      await freeze({ items: q.file, out: q.out("thrice.json") });
      await assert.rejects(run({ sample: q.out("thrice.json"), out: q.out("thrice.jsonl"), cap: 0.3, clock: SATURDAY }), /已花 0\.14 元.*没有开始/);
      await assert.rejects(run({ sample: samples, out: q.out("more.jsonl"), cap: APPROVED_YUAN + 1, clock: SATURDAY }), /先问 Owner/);
    },
  );
  assert.equal(await analyses(), before, "no analysis is written");
  const receipts = await sql<
    { purpose: string | null }[]
  >`SELECT request->>'usage_purpose' AS purpose FROM receipts WHERE subject LIKE 'evaluation:dossier:cap-%'`;
  assert.equal(receipts.length, 9);
  assert.ok(receipts.every((r) => r.purpose === "evaluation"));
});

test("nothing is sent in peak hours or just before them, over the estimate, at an old price, beside another process, or on changed material", async () => {
  const q = await questions("quiet", 2);
  await withProvider(
    (_hit, req) => asJson(good, JSON.parse(req.body).model),
    async (provider) => {
      const samples = q.out("samples.json"),
        sample = await freeze({ items: q.file, out: samples });
      // Friday: the Beijing afternoon peak starts at 06:00 UTC.
      for (const at of ["2026-12-25T05:50:00Z", "2026-12-25T07:00:00Z"]) {
        const r = await run({ sample: samples, out: q.out(`${at.slice(11, 13)}.jsonl`), clock: { now: () => new Date(at), isPeak: isProviderPeak } });
        assert.deepEqual([r.stopReason, r.asked], ["peak_hours", 0]);
      }
      writeFileSync(q.out("dear.json"), JSON.stringify({ ...sample, estimate: APPROVED_YUAN + 0.5 } satisfies Sample));
      await assert.rejects(run({ sample: q.out("dear.json"), out: q.out("dear.jsonl"), clock: SATURDAY }), /没有开始/);
      const later = { now: () => new Date("2027-02-06T12:00:00Z"), isPeak: isProviderPeak };
      await assert.rejects(run({ sample: samples, out: q.out("old.jsonl"), clock: later }), /官方价格是 2026-12-22 核对的，过了 45 天/);
      const holder = await sql.reserve();
      try {
        await holder`SELECT pg_advisory_lock(hashtext('eval-dossier'))`;
        await assert.rejects(run({ sample: samples, out: q.out("two.jsonl"), clock: SATURDAY }), /另一个进程/);
      } finally {
        await holder`SELECT pg_advisory_unlock_all()`;
        holder.release();
      }
      // The site's own money comes first: an old reading, or too little left for three more days, starts nothing.
      await balance(1_000, new Date(Date.now() - 4 * 3_600_000));
      await assert.rejects(run({ sample: samples, out: q.out("stale.jsonl"), clock: SATURDAY }), /读不到 DeepSeek 账户的最新余额/);
      const yesterday = new Date(Date.now() + 8 * 3_600_000 - 86_400_000).toISOString().slice(0, 10);
      await sql`INSERT INTO ai.usage_sums(kind, key, context, settled_micros, unknown_micros)
        VALUES ('day', ${yesterday}, '{}'::jsonb, 10000000, 0) ON CONFLICT (kind, key) DO UPDATE SET settled_micros = EXCLUDED.settled_micros`;
      await balance(APPROVED_YUAN + 29);
      await assert.rejects(run({ sample: samples, out: q.out("poor.jsonl"), clock: SATURDAY }), /不够线上再用 3 天/);
      await balance(APPROVED_YUAN + 31);
      assert.equal(provider.hits(), 0);
      // One article is corrected after the questions were frozen.
      const old = (await loadAnalyzeInput(q.list[0]!.articles[0]!))!;
      await upsertMaterial({
        sourceId: old.sourceId!,
        url: old.url,
        title: old.title,
        bodyText: "Corrected text. ".repeat(10),
        language: "en",
        bodyStatus: "ok",
        publishedAt: new Date("2026-12-20T00:00:00Z"),
        via: "fetch",
      });
      const r = await run({ sample: samples, out: q.out("changed.jsonl"), clock: SATURDAY });
      assert.deepEqual([r.asked, r.left, r.skipped], [1, 0, [{ item: "quiet-1", reason: "材料在定题之后改过" }]]);
      assert.equal(provider.hits(), 3);
      assert.ok(!linesOf(q.out("changed.jsonl")).some((l) => l.item === "quiet-1"));
    },
  );
});

test("an answer slower than its permit counts all the same, and unregistered models leave the site's spend known", async (t) => {
  // A permit lasts five minutes and an answer may take ten: the clock moves on once all three requests are out.
  t.mock.timers.enable({ apis: ["Date"], now: SATURDAY.now() });
  const q = await questions("slow", 1),
    allOut = gate();
  await withProvider(
    async (hit, req) => {
      if (hit === ARMS.length) {
        t.mock.timers.tick(6 * 60_000);
        allOut.open();
      }
      await allOut.promise;
      return asJson(good, JSON.parse(req.body).model);
    },
    async () => {
      await freeze({ items: q.file, out: q.out("samples.json") });
      const r = await run({ sample: q.out("samples.json"), out: q.out("results.jsonl"), clock: SATURDAY });
      assert.deepEqual([r.asked, r.left, r.failures], [1, 0, []]);
      assert.equal(linesOf(q.out("results.jsonl")).filter((l) => l.answer).length, 3);
      const spend = await sql`SELECT a.model, u.state, u.settled_micros::int AS micros FROM ai.usage_attempts u JOIN receipt_attempts a ON a.id = u.attempt_id
        JOIN receipts r ON r.id = a.receipt_id WHERE r.subject = 'evaluation:dossier:slow-1' ORDER BY micros`;
      assert.deepEqual(
        spend.map((s) => [s.model, s.state, s.micros]),
        [
          ["deepseek-flash", "settled", 8_000],
          ["deepseek-flash", "settled", 8_000],
          ["deepseek-v4-pro", "settled", 31_500],
        ],
      );
      assert.deepEqual((await evaluateUsageProtection()).missing, []);
    },
    false,
  );
});

test("a source closed to models and an article taken down since the freeze are skipped; they stop nothing", async () => {
  const q = await questions("closed", 4),
    takeDown = (id: string) => sql`INSERT INTO editorial_overrides (article_id, visibility, reason, version, updated_by)
      VALUES (${id}, 'withdrawn', 'synthetic', 1, 'test') ON CONFLICT (article_id) DO NOTHING`;
  let answering: string | null = null;
  await withProvider(
    async (_hit, req) => {
      if (answering) await takeDown(answering);
      return asJson(good, JSON.parse(req.body).model);
    },
    async (provider) => {
      const { items } = await freeze({ items: q.file, out: q.out("samples.json") });
      const [one, two, three] = items.map((i) => i.articles[0]!);
      for (const id of [one!, two!]) {
        const [article] = await sql<{ source_id: string }[]>`SELECT source_id FROM articles WHERE id = ${id}`,
          policy = (await readCurrentSourcePolicy(article!.source_id))!;
        await saveSourcePolicy(
          article!.source_id,
          {
            policy: { ...policy, permissions: { ...policy.permissions, external_model: "deny" } },
            expectedVersion: policy.permission_version,
            reason: "synthetic",
          },
          "test",
        );
      }
      await takeDown(three!);
      const r = await run({ sample: q.out("samples.json"), out: q.out("results.jsonl"), clock: SATURDAY });
      assert.deepEqual([r.stopReason, r.asked, r.left, r.failures, provider.hits()], [null, 1, 0, [], 3]);
      assert.deepEqual(
        r.skipped.map((s) => s.reason.split("：")[0]),
        ["来源现在不许交给模型", "来源现在不许交给模型", "稿件已被人工下架或拦下"],
      );
      assert.equal((await freeze({ items: q.file, out: q.out("again.json") })).items.length, 1);
      // Taken down while its three answers were being written: paid for, but not used.
      const late = await questions("late", 1);
      answering = late.list[0]!.articles[0]!;
      await freeze({ items: late.file, out: late.out("samples.json") });
      const unused = await run({ sample: late.out("samples.json"), out: late.out("results.jsonl"), clock: SATURDAY });
      assert.deepEqual([unused.asked, unused.failures, provider.hits()], [0, [], 6]);
      assert.deepEqual([unused.skipped.map((s) => s.reason), linesOf(late.out("results.jsonl"))], [["稿件已被人工下架或拦下"], []]);
    },
  );
});

test("a text DeepSeek turns down every time neither stops a run nor holds up the others; an answer counts under whichever address it came", async () => {
  const q = await questions("down", 6);
  let turnedDown: string[] = [];
  await withProvider(
    (_hit, req) => {
      const body = JSON.parse(req.body);
      return contender(body) === PRO && turnedDown.some((text) => req.body.includes(text))
        ? new Reply(400, { error: { message: "Content Exists Risk" } })
        : asJson(good, body.model);
    },
    async (provider) => {
      const { items } = await freeze({ items: q.file, out: q.out("samples.json") });
      turnedDown = [0, 1, 3].map((n) => `item-${items[n]!.item.split("-").at(-1)}-`);
      const step = async (name: string, address: string, limit?: number) => {
        process.env.DEEPSEEK_BASE_URL = `${provider.url}/${address}`;
        const hits = provider.hits(),
          r = await run({ sample: q.out("samples.json"), out: q.out(`${name}.jsonl`), limit, clock: SATURDAY });
        return [r.stopReason, r.asked, r.left, provider.hits() - hits];
      };
      assert.deepEqual(await step("first", "v1", 4), [null, 1, 5, 4 * 3], "two in a row, and one more after an answer");
      assert.deepEqual(await step("second", "v2"), ["repeated_error", 3, 3, 2 * 3 + 3], "the two not asked yet come first");
      turnedDown = [];
      assert.deepEqual(await step("third", "v1"), [null, 6, 0, 3]);
      assert.deepEqual(await step("fourth", "v2"), [null, 6, 0, 0]);
    },
  );
});

test("an answer nobody can read is final and its contender's; one broken off, lost or refused is nobody's, and may be asked again", async () => {
  const q = await questions("fail", 5);
  let mode: "ok" | "unreadable" | "broken off" | "lost" | "refused" = "unreadable",
    beforeRefusal = 2;
  const othersOut = gate();
  await withProvider(
    async (_hit, req) => {
      const { model, ...body } = JSON.parse(req.body);
      const strong = contender({ model, ...body }) === PRO;
      if (mode === "refused") {
        // Once refused, the gateway sends nothing more for some minutes: the other two are out first.
        if (strong) await othersOut.promise;
        else if (!--beforeRefusal) othersOut.open();
      }
      if (!strong || mode === "ok") return asJson(good, model);
      if (mode === "lost") return DROP_RESPONSE;
      if (mode === "refused") return new Reply(402, { error: { message: "Insufficient Balance" } });
      return mode === "unreadable" ? asJson("抱歉", model) : asJson('{"what":"停', model, "insufficient_system_resource");
    },
    async (provider) => {
      const samples = q.out("samples.json");
      await freeze({ items: q.file, out: samples });
      const step = async (name: string, limit?: number) => {
        const hits = provider.hits(),
          r = await run({ sample: samples, out: q.out(`${name}.jsonl`), limit, clock: SATURDAY });
        return { ...r, sent: provider.hits() - hits, lines: linesOf(q.out(`${name}.jsonl`)).filter((l) => l.arm === PRO) };
      };
      const unreadable = await step("unreadable", 1);
      assert.deepEqual([unreadable.asked, unreadable.sent, unreadable.stopReason, unreadable.failures], [1, 3, null, []]);
      const [bad] = unreadable.lines;
      assert.equal(bad!.answer, null);
      assert.match(bad!.error!, /No JSON object/);
      assert.equal(bad!.usage?.tokensOut, 1_000, "it was paid for");

      // The first item is not asked again; DeepSeek breaks off its own answer to the second.
      mode = "broken off";
      const broken = await step("broken", 2);
      assert.deepEqual([broken.asked, broken.left, broken.sent, broken.failures.length], [1, 4, 3, 1]);
      assert.deepEqual(broken.lines, unreadable.lines);

      // The second item now comes last. The strong model's answers to the third and the fourth are lost.
      mode = "lost";
      const lost = await step("lost");
      assert.deepEqual([lost.stopReason, lost.asked, lost.sent, lost.failures.length], ["repeated_error", 1, 3 + 3, 2]);
      assert.deepEqual(lost.lines, unreadable.lines);
      assert.ok(lost.spent.unsettled > 0, "a lost answer may have been billed: it holds the most it could cost");

      mode = "ok";
      const next = await step("next", 4);
      assert.deepEqual([next.asked, next.left, next.sent], [2, 3, 1], "only the strong model is asked about the second item again");
      assert.equal(next.failures.length, 2, "the two lost requests are not sent again while their outcome is unknown");

      // The last requests of this file, for the same reason.
      mode = "refused";
      const refused = await step("refused");
      assert.deepEqual([refused.stopReason, refused.asked, refused.sent], ["provider_refused", 2, 3]);
      assert.equal(refused.spent.unsettled, lost.spent.unsettled, "a refusal is not billed");
      assert.equal(refused.lines.length, 2);
    },
  );
});

test("the command line freezes, and turns result files into a sheet and a reading", async () => {
  const q = await questions("cli", 1);
  // The same article under another number asks nothing new.
  writeFileSync(q.file, ["cli-1", "cli-2"].map((item) => JSON.stringify({ ...q.list[0]!, item })).join("\n"));
  const node = (...args: string[]) => exec(process.execPath, ["scripts/eval-dossier.ts", ...args], { cwd: REPO_ROOT, timeout: 60_000 });
  const frozen = await node("freeze", "--items", q.file, "--out", q.out("samples.json"));
  assert.match(frozen.stdout, /题目 1 道（单篇 1，多篇报道的大事 0），跳过 1 道[\s\S]*要发 3 次请求[\s\S]*硬上限 18 元/);
  const { items: asked, skipped } = JSON.parse(readFileSync(q.out("samples.json"), "utf8")) as Sample;
  assert.deepEqual(
    skipped.map((s) => s.reason),
    [`材料和 ${asked[0]!.item} 一模一样`],
  );
  const jsonl = (name: string, rows: unknown[]) => {
    writeFileSync(q.out(name), rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
    return q.out(name);
  };
  const at = ["--items", jsonl("items.jsonl", items), "--results", jsonl("one.jsonl", results)];
  // A later file replaces the same contender's line about the same item.
  const later = ["--results", jsonl("two.jsonl", [line("a3", THINK, { AR: "direct" })])];
  await node("sheet", ...at, ...later, "--out", q.out("sheet.jsonl"));
  assert.equal(parseLines(readFileSync(q.out("sheet.jsonl"), "utf8"), (v) => v).length, 4);
  const written = labels.map((l) => ({ ...l, places: Object.fromEntries(Object.entries(l.places).map(([code, roles]) => [code, roles.join("|")])) }));
  const labelled = ["--labels", jsonl("labels.jsonl", written)];
  await node("score", ...at, ...later, ...labelled, "--out", q.out("report.md"));
  assert.match(readFileSync(q.out("report.md"), "utf8"), /\| 现用模型，先思考再答 \| 4 \| 4 \| 100%/);
  await assert.rejects(node("score", ...at, "--out", q.out("none.md")), /score 要给 --labels/);
});

test("production's one DeepSeek account serves the presets for this process; another provider's account does not", async () => {
  const names = ["DEEPSEEK_BASE_URL", "DEEPSEEK_API_KEY", "LLM_BASE_URL", "LLM_API_KEY"],
    before = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  try {
    for (const n of names) delete process.env[n];
    assert.throws(() => useDeepSeekAccount(), /没有可用的 DeepSeek 配置/);
    Object.assign(process.env, { LLM_BASE_URL: "https://dashscope.aliyuncs.com/compatible-mode/v1", LLM_API_KEY: "other" });
    assert.throws(() => useDeepSeekAccount(), /没有可用的 DeepSeek 配置/);
    Object.assign(process.env, { LLM_BASE_URL: "https://api.deepseek.com/v1", LLM_API_KEY: "same-account" });
    useDeepSeekAccount();
    assert.equal(process.env.DEEPSEEK_API_KEY, "same-account");
  } finally {
    for (const n of names)
      if (before[n] === undefined) delete process.env[n];
      else process.env[n] = before[n];
  }
});
