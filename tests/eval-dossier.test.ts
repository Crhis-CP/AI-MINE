// TASK-1044 强模型同题对比: the question, the program checks, the blind sheet and the reading (pure); and, with an
// isolated database and a local DeepSeek stub, a run that asks the three contenders the same thing, stays under the
// approved money, pays nothing twice, waits out peak hours and writes no analysis.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { REPO_ROOT } from "@amp/backend/config";
import { upsertMaterial } from "@amp/backend/content/materials";
import { closeDb, sql } from "@amp/backend/db";
import { loadAnalyzeInput } from "@amp/backend/editorial/analyze";
import { stopBoss } from "@amp/backend/jobs/queue";
import { isProviderPeak } from "@amp/backend/providers/llm";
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
import { DROP_RESPONSE, Reply, stub, tag } from "./setup.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";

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
  assert.deepEqual([pair.onlyArm, pair.onlyAgainst, pair.gain, pair.wrong, pair.againstWrong], [3, 1, 0.5, 1, 0]);
  const strong = r.pairs.find((p) => p.arm === PRO && p.against === THINK)!;
  assert.deepEqual([strong.items, strong.onlyArm, strong.onlyAgainst, strong.gain], [4, 1, 1, 0]);
  assert.equal(passes(pair), false, "one more wrong figure");
  assert.equal(readResults(items, results, labels, "event").items, 1);
  const text = renderReading(items, results, labels);
  assert.match(text, /只有一方判过，是临时读数/);
  assert.match(text, /\| 强模型 比 现用模型 \| 4 \| 2 \| 0 \| \+50（/);
  // A country a contender gave must have been judged.
  assert.throws(() => readResults(items, results, [label("a2", { PE: "direct" })]), /判定里缺 US/);
  assert.throws(() => readResults(items, results, [label("a1", { CL: "direct", CA: "linked", PE: "none" }, ["f3"])]), /f3 不在表上/);
});

test("the pass line: ten points more right with the interval above zero, and no more wrong figures", () => {
  const p = { arm: PRO, against: BASE, items: 160, onlyArm: 30, onlyAgainst: 10, gain: 0.125, low: 0.05, high: 0.2, wrong: 3, againstWrong: 3 };
  assert.equal(passes(p), true);
  assert.equal(passes({ ...p, gain: 0.09 }), false);
  assert.equal(passes({ ...p, low: 0 }), false);
  assert.equal(passes({ ...p, wrong: 4 }), false);
});

test("two judges: a role either accepts is right, a figure is wrong only when both say so, the later label of one replaces the earlier", () => {
  const second = [label("a1", { CL: "direct", CA: "none", PE: "none" }, [], "codex"), label("a2", { PE: "direct|linked", US: "linked" }, [], "codex")];
  const r = readResults(items, results, [label("a1", { CL: "none", CA: "none", PE: "none" }), ...labels, ...second]);
  assert.deepEqual([r.items, r.twice, r.judges], [4, 2, ["claude", "codex"]]);
  const arm = (key: string) => r.arms.find((a) => a.arm === key)!;
  // Canada may be left out of a1; Peru may be either end of a2; the United States may be there.
  assert.equal(arm(BASE).right, 3);
  assert.equal(arm(PRO).right, 4);
  assert.equal(arm(THINK).figures.wrong, 0);
  assert.throws(() => label("a1", { CL: "host" }), /两可/);
});

test("a bad line is named by its number", () => {
  assert.throws(() => parseLines('{"item":"a"}\n\n{bad', (v) => v, "labels.jsonl"), /labels\.jsonl 第 3 行/);
});

// ---- with a database and a local provider stub ---------------------------------------------------------------------

const SATURDAY: Clock = { now: () => new Date("2026-12-26T12:00:00Z"), isPeak: isProviderPeak };
const usage = { prompt_tokens: 4_000, completion_tokens: 1_000, prompt_tokens_details: { cached_tokens: 0 } };
const asJson = (content: string, model: string) => ({ model, choices: [{ message: { content }, finish_reason: "stop" }], usage });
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
async function withProvider<T>(answer: Parameters<typeof stub>[0], work: (provider: Awaited<ReturnType<typeof stub>>) => Promise<T>) {
  const provider = await stub(answer),
    before = { DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL, DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY };
  Object.assign(process.env, { DEEPSEEK_BASE_URL: `${provider.url}/v1`, DEEPSEEK_API_KEY: "test-key" });
  try {
    for (const { key } of ARMS) await installUsageFixtureForModel(key);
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
      // The money was approved once: questions frozen again start from what was spent already.
      await freeze({ items: q.file, out: q.out("refrozen.json") });
      const refrozen = await run({ sample: q.out("refrozen.json"), out: q.out("refrozen.jsonl"), cap: 0.86, clock: SATURDAY });
      assert.deepEqual([refrozen.stopReason, refrozen.asked, provider.hits()], ["yuan_cap", 0, 9]);
      assert.equal(refrozen.spent.total, again.spent.total);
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

test("nothing is sent in peak hours or just before them, over the estimate, beside another process, or on changed material", async () => {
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
      assert.deepEqual([r.asked, r.left], [1, 0]);
      assert.equal(provider.hits(), 3);
      assert.ok(!linesOf(q.out("changed.jsonl")).some((l) => l.item === "quiet-1"));
    },
  );
});

test("an answer nobody can read counts against its contender; a lost or refused request counts against nobody and stops the run", async () => {
  const q = await questions("fail", 4);
  let mode: "ok" | "unreadable" | "lost" | "refused" = "unreadable";
  await withProvider(
    (_hit, req) => {
      const body = JSON.parse(req.body);
      if (contender(body) !== PRO || mode === "ok") return asJson(good, body.model);
      return mode === "unreadable"
        ? asJson("抱歉", body.model)
        : mode === "lost"
          ? DROP_RESPONSE
          : new Reply(402, { error: { message: "Insufficient Balance" } });
    },
    async (provider) => {
      const samples = q.out("samples.json");
      await freeze({ items: q.file, out: samples });
      const step = async (name: string, limit?: number) => {
        const hits = provider.hits(),
          r = await run({ sample: samples, out: q.out(`${name}.jsonl`), limit, clock: SATURDAY });
        return { ...r, sent: provider.hits() - hits, lines: linesOf(q.out(`${name}.jsonl`)) };
      };
      const unreadable = await step("unreadable", 1);
      assert.deepEqual([unreadable.asked, unreadable.sent, unreadable.stopReason], [1, 3, null]);
      const bad = unreadable.lines.find((l) => l.arm === PRO)!;
      assert.equal(bad.answer, null);
      assert.match(bad.error!, /unusable output/);
      assert.equal(bad.usage?.tokensOut, 1_000, "it was paid for");

      // The first item's unreadable answer is asked again; that and the next item's request are lost.
      mode = "lost";
      const lost = await step("lost");
      assert.deepEqual([lost.stopReason, lost.asked, lost.sent, lost.failures.length], ["repeated_error", 0, 1 + 3, 2]);
      assert.ok(!lost.lines.some((l) => l.arm === PRO));
      assert.ok(lost.spent.unsettled > 0, "a lost answer may have been billed: it holds the most it could cost");

      mode = "ok";
      const next = await step("next", 3);
      assert.deepEqual([next.asked, next.left, next.sent], [1, 3, 3]);
      assert.equal(next.failures.length, 2, "the two lost requests are not sent again while their outcome is unknown");

      mode = "refused";
      const refused = await step("refused");
      assert.deepEqual([refused.stopReason, refused.asked, refused.sent], ["provider_refused", 1, 3]);
      assert.equal(refused.spent.unsettled, lost.spent.unsettled, "a refusal is not billed");
      assert.equal(refused.lines.filter((l) => l.arm === PRO).length, 1);
    },
  );
});

test("the command line freezes, and turns result files into a sheet and a reading", async () => {
  const q = await questions("cli", 1);
  const node = (...args: string[]) => exec(process.execPath, ["scripts/eval-dossier.ts", ...args], { cwd: REPO_ROOT, timeout: 60_000 });
  const frozen = await node("freeze", "--items", q.file, "--out", q.out("samples.json"));
  assert.match(frozen.stdout, /题目 1 道（单篇 1，多篇报道的大事 0），跳过 0 道[\s\S]*要发 3 次请求[\s\S]*硬上限 18 元/);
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
