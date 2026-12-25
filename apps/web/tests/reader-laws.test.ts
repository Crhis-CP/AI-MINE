// 法律法规 rewritten (TASK-1071): what is new, the rules as they stand, one set of them, every document, one document.
// First what the pages work out before they draw. Then the pages in their own build, on the register's real contents
// (e2e/demo-laws.ts, whose “today” is fixed): what they say is held against what the API answered, so new contents
// need no change here. Run after `npm run build --workspace @amp/web`.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, type TestContext, test } from "node:test";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import {
  type LawDocumentRef,
  type LawListed,
  type LawRuleState,
  type LawStep,
  LawStatus,
  V3LawBrief,
  V3LawChanges,
  V3LawDates,
  V3LawDocuments,
  V3LawProgress,
  V3LawRuleSet,
  V3LawRuleSets,
} from "@amp/contracts/http/laws";
import { PolicyTheme } from "@amp/contracts/http/public";
import { addDays } from "@amp/contracts/time";
import { z } from "zod";
import { filtersOf, lawsPath, oldListPath } from "../reader/laws/address.ts";
import { documentGroups, type LawEntry, monthBeads, nextNote, periodName, setsByCountry } from "../reader/laws/lists.ts";
import { wordsFor } from "../reader/i18n/locale.ts";
import {
  axisPlaces,
  changedWords,
  daysAhead,
  localOn,
  placeName,
  placeOn,
  type RuleSet,
  ruleOn,
  rulesBegin,
  setOutline,
  sinceStep,
  standingOn,
  usedIn,
} from "../reader/laws/model.ts";
import { articleOf, findWords, locate, type TextBlock } from "../reader/laws/text-model.ts";
import { titleParts } from "../reader/laws/title.server.ts";
import { lawWords } from "../reader/laws/words.ts";
import { hold, plain } from "../reader/lib/held.ts";
import { hidesTabBar } from "../reader/shell/nav.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { startDemo, startWeb, type Web } from "./web-server.ts";

const TODAY = "2026-12-23";
const zh = lawWords("zh"),
  en = lawWords("en");

// ── What the pages work out before they draw.

test("a list keeps the conditions it knows, and drops what it cannot read", () => {
  const read = (list: "changes" | "rules" | "documents", query: string) => filtersOf(list, new URLSearchParams(query));
  const all = "jurisdiction=AR-A&theme=tax_finance&status=repealed&q=%20RIGI%20&month=2026-11&page=3";
  assert.deepEqual(read("changes", all), { jurisdiction: "AR-A", theme: "tax_finance" });
  assert.deepEqual(read("rules", all), { jurisdiction: "AR-A", q: "RIGI" });
  assert.deepEqual(read("documents", all), { jurisdiction: "AR-A", theme: "tax_finance", status: "repealed", q: "RIGI", month: "2026-11" });
  assert.deepEqual(read("documents", "jurisdiction=<x>&theme=mining&status=constructor&month=2026-13&before=x"), {});
  assert.deepEqual(read("documents", "month=2026-11&before=2025-01"), { month: "2026-11" }, "one month, or all before one");
  assert.equal(lawsPath("documents", { jurisdiction: "AR", q: "RIGI" }, { jurisdiction: null }), "/policies/all?q=RIGI");
  assert.equal(lawsPath("rules", { jurisdiction: "AR", theme: "tax_finance" }), "/policies/rules?jurisdiction=AR", "a set of rules has no topic");
  // Every topic and state of the contract is one the address can name.
  for (const theme of PolicyTheme.options) assert.equal(read("changes", `theme=${theme}`).theme, theme);
  for (const status of LawStatus.options) assert.equal(read("documents", `status=${status}`).status, status);
});

test("the old page's filtered lists lead to the list of every document", () => {
  const moved = (query: string) => oldListPath(new URLSearchParams(query));
  assert.equal(moved(""), null);
  assert.equal(moved("jurisdiction=AR&theme=tax_finance"), null, "a country and a topic narrow the new page as well");
  assert.equal(moved("theme=all"), "/policies/all");
  assert.equal(moved("jurisdiction=AR&q=RIGI&page=2"), "/policies/all?jurisdiction=AR&q=RIGI");
  assert.equal(moved("stage=consultation"), "/policies/all?status=consultation");
  assert.equal(moved("from=2026-11-01&to=2026-11-30"), "/policies/all?month=2026-11");
  assert.equal(moved("from=2026-10-01&to=2026-11-30"), "/policies/all", "two months are no month");
  assert.equal(moved("week=2026-W48"), "/policies/all?month=2026-11");
});

const entry = (published: string | null): LawEntry => ({ id: `d-${published}`, published }) as LawEntry;
test("documents stand by the week, then the month, then the year, the oldest together, and no week is split between two", () => {
  const groups = (days: Array<string | null>, narrowed = false) =>
    documentGroups(days.map(entry), TODAY, narrowed).map(({ period, documents }) => [periodName(period, TODAY, zh, false), documents.length]);
  assert.deepEqual(
    groups([
      "2026-12-16",
      "2026-12-14",
      "2026-12-01",
      "2026-11-30",
      "2026-11-01",
      "2026-10-31",
      "2026-10-02",
      "2025-01-05",
      "2024-07-08",
      "2022-12-01",
      "1997-05-30",
      null,
    ]),
    [
      ["12月14日至20日", 2],
      ["11月30日至12月6日", 2],
      ["11月1日", 1],
      ["10月", 2],
      ["2025年1月", 1],
      ["2024年", 1],
      ["2022年和更早", 2],
      ["公布日期没核实", 1],
    ],
  );
  assert.deepEqual(groups(["2026-06-30", "2026-06-02"], true), [
    ["6月29日至30日", 1],
    ["6月1日至7日", 1],
  ]);
  assert.equal(periodName({ from: "2026-11-30", to: "2026-12-06" }, TODAY, en, true), "Nov 30 – Dec 6");
});

test("a month's bead grows with its count, one document never looks like a flood, and older ones are counted", () => {
  const { beads, older } = monthBeads(
    [
      { month: "1994-03", count: 1 },
      { month: "2024-12", count: 2 },
      { month: "2025-01", count: 1 },
      { month: "2026-12", count: 4 },
    ],
    TODAY,
  );
  assert.equal(beads.length, 24);
  assert.deepEqual([beads[0]!.month, beads.at(-1)!.month], ["2025-01", "2026-12"]);
  assert.deepEqual([beads[0]!.size, beads[1]!.size, beads.at(-1)!.size], [20, 4, 30]);
  assert.deepEqual(older, { before: "2025-01", count: 3 });
});

test("a row says how long is left only while there is reason to hurry", () => {
  const note = (kind: string, date: string, words = zh) => nextNote({ kind, date, what: "x" } as never, TODAY, words);
  assert.equal(note("comment", "2026-12-25"), "还能提意见 2 天");
  assert.equal(note("comment", TODAY), "今天是提意见的最后一天");
  assert.equal(note("effective", "2027-01-01"), "9 天后施行");
  assert.equal(note("pay", "2026-12-31", en), "8 days left");
  assert.equal(note("effective", "2027-07-01"), null, "half a year off");
  assert.equal(note("comment", "2026-12-22"), null, "gone by");
  assert.equal(nextNote(null, TODAY, zh), null);
});

test("sets of rules stand under their country, a province's among them, the country with the most first", () => {
  const country = (code: string) => ({ code, label: code, label_en: code, parent: null });
  const set = (id: string, place: object) => ({ id, place }) as never;
  const salta = { code: "AR-A", label: "萨尔塔省", label_en: "Salta", parent: { code: "AR", label: "AR", label_en: "AR" } };
  assert.deepEqual(
    setsByCountry([set("c1", country("CN")), set("a1", country("AR")), set("a2", salta)]).map(({ country, sets }) => [country.code, sets.map(({ id }) => id)]),
    [
      ["AR", ["a1", "a2"]],
      ["CN", ["c1"]],
    ],
  );
});

const step = (on: string, now: string | null, extra: Partial<LawStep> = {}): LawStep =>
  ({
    on,
    until: null,
    now,
    change: "changed",
    before: null,
    before_state: "unknown",
    document: { id: on, label: on, headline: on, published: on, original_changed: false },
    ...extra,
  }) as LawStep;
test("a rule reads as it did on any day: before it began, after it changed, and as announced for later", () => {
  const rule: Pick<LawRuleState, "steps" | "proposed"> = {
    steps: [
      step("2024-08-23", "两年", { before_state: "none", change: "new" }),
      step("2026-02-20", "三年", { before_state: "earlier", before: "两年" }),
      step("2026-06-01", "三年", { change: "restated", before_state: "same" }),
      step("2027-01-01", "四年", { before_state: "earlier", before: "三年" }),
    ],
    proposed: [],
  };
  const on = (day: string) => ruleOn(rule, day, TODAY);
  assert.deepEqual([on("2024-01-01").now, on("2024-01-01").missing], [null, "not_yet"]);
  assert.deepEqual([on("2025-01-01").now, on("2025-01-01").fresh], ["两年", false]);
  assert.deepEqual([on("2026-02-20").now, on("2026-02-20").fresh, on("2026-02-20").next], ["三年", true, null], "an earlier day does not tell the future");
  const today = on(TODAY);
  assert.deepEqual(
    [today.now, today.since?.on, today.fresh, today.next?.on],
    ["三年", "2026-02-20", true, "2027-01-01"],
    "rewritten word for word, it keeps the day it changed",
  );
  assert.equal(sinceStep(rule.steps, 2)?.on, "2026-02-20");
  // The earlier text of the first step we have is what held before it.
  assert.equal(ruleOn({ steps: [step("2026-05-03", "允许", { before_state: "earlier", before: "禁止" })], proposed: [] }, "2020-01-01", TODAY).now, "禁止");
  assert.equal(ruleOn({ steps: [step("2026-05-03", "允许")], proposed: [] }, "2020-01-01", TODAY).missing, "unseen");
  // A document with a term holds through its last day; after it the wording is the last one known, and no news.
  const term = { steps: [step("2026-06-01", "按人口分", { until: "2026-12-31", before_state: "earlier", before: "平分" })], proposed: [] };
  const last = ruleOn(term, "2026-12-31", "2026-12-31"),
    after = ruleOn(term, "2027-01-01", "2027-01-01");
  assert.deepEqual([last.now, last.lapsed, last.fresh], ["按人口分", null, true]);
  assert.deepEqual([after.now, after.lapsed, after.fresh], ["按人口分", "2026-12-31", false]);
});

test("the row of days has today on it, in order, and a day between two changes belongs to the earlier", () => {
  const places = axisPlaces(
    [
      { date: "2024-08-23", rules: 9 },
      { date: "2026-02-20", rules: 2 },
      { date: "2027-01-01", rules: 1 },
    ],
    TODAY,
  );
  assert.deepEqual(
    places.map(({ date, today }) => [date, today]),
    [
      ["2024-08-23", false],
      ["2026-02-20", false],
      [TODAY, true],
      ["2027-01-01", false],
    ],
  );
  assert.ok(places.every(({ x }, i) => x > 0 && x < 1 && (i === 0 || x > places[i - 1]!.x)));
  assert.equal(placeOn(places, "2025-06-01"), 0);
  assert.equal(placeOn(places, "2020-01-01"), -1);
});

test("between two days of the row a province's own rule may begin, or a term run out: the day picked is read as it was", () => {
  const own = step("2026-06-08", "省里另定", { until: "2028-06-07" });
  const on = (day: string) => localOn([own], day).length;
  assert.deepEqual([on("2026-06-07"), on("2026-06-08"), on("2028-06-07"), on("2028-06-08")], [0, 1, 1, 0]);
  const rule = (steps: LawStep[], local: LawStep[] = []) => ({ id: "x", item: "x", about: null, at: null, proposed: [], steps, local });
  // The first document's term is overtaken by the second, whose own has run out with nothing after it.
  const steps = [step("2025-07-01", "五年", { until: "2026-08-31" }), step("2026-06-15", "十年", { until: "2026-11-30" })];
  const standing = (day: string) => standingOn([{ title: "x", title_en: "x", rules: [rule(steps, [own])] }], day, TODAY);
  assert.deepEqual(standing("2025-12-01"), { from: "2025-07-01", to: "2026-06-07" });
  assert.deepEqual(standing("2026-06-10"), { from: "2026-06-08", to: "2026-06-14" });
  assert.deepEqual(standing("2026-07-01"), { from: "2026-06-15", to: "2026-11-30" });
  assert.deepEqual(standing("2026-12-10"), { from: "2026-12-01", to: null }, "the province's own ends in 2028: nothing is said of the time until then");
  // Of the days ahead only what is known: a change announced, and a term over by the day asked about.
  steps.push(step("2028-09-01", "二十年"));
  assert.deepEqual(standing("2028-06-01"), { from: "2026-12-01", to: null });
  assert.deepEqual(standing("2028-07-01"), { from: "2028-06-08", to: "2028-08-31" });
});

test("the copied text says what a province has of its own, also where nothing is laid down for the whole country", () => {
  const place = { code: "CN-XJ", label: "新疆维吾尔自治区", label_en: "Xinjiang", parent: { code: "CN", label: "中国", label_en: "China" } };
  const own = step("2026-06-08", "省里另定", { place, clause: "第十条" } as Partial<LawStep>);
  const rule = (item: string, steps: LawStep[]) => ({ id: item, item, about: null, at: null, proposed: [], steps, local: [own] });
  const set = {
    as_of: TODAY,
    set: { id: "x", name: "用地", name_en: "Land", place: place.parent, summary: "一句话。" },
    groups: [{ title: "期限", title_en: "Terms", rules: [rule("一期多久", [step("2025-07-01", "五年")]), rule("多久能再报", [])] }],
  } as unknown as RuleSet;
  const copied = (on: string) => setOutline(set, on, zh, "https://x.test", { date: (day) => day, place: ({ label }) => label, english: false }).split("\n");
  assert.deepEqual(copied("2026-06-07").slice(3, -2), ["", "期限", "· 一期多久：五年（2025-07-01）"]);
  assert.deepEqual(copied(TODAY).slice(3, -2), [
    "",
    "期限",
    "· 一期多久：五年（2025-07-01）",
    "  新疆维吾尔自治区：省里另定（2026-06-08 第十条）",
    "· 多久能再报",
    "  新疆维吾尔自治区：省里另定（2026-06-08 第十条）",
  ]);
});

test("the words a rule did not have before are marked, none is lost, and another wording is left as it is", () => {
  const fresh = (before: string, now: string) => {
    const parts = changedWords(before, now);
    assert.equal(parts.map(({ text }) => text).join(""), now);
    return parts.filter((part) => part.fresh).map(({ text }) => text);
  };
  assert.deepEqual(fresh("每个矿区每年 17,740.09 比索", "每个矿区每年 23,624.04 比索"), ["23,624.04"], "a number is new as a whole");
  assert.deepEqual(fresh("2026年7月8日；政府可以再延 1 次，最多 1 年", "2027年7月8日，不能再延"), ["2027", "不能再延"]);
  assert.deepEqual(fresh("至少投 2 亿美元", "至少投 2 亿美元"), []);
  assert.deepEqual(fresh("禁止探矿和采矿", "只禁止会明显改变冰川或供水作用的；是否明显，由省里的环评判断"), []);
});

test("a deadline is said the way the official words say it, with whose it is and how we got to it", () => {
  const day = (more: object) =>
    daysAhead(
      [{ date: "2027-03-31", kind: "file", what: "填报", who: null, every: null, condition: null, derived: null, quote: null, ...more } as never],
      TODAY,
      zh,
    )[0]!;
  assert.deepEqual([day({}).when, day({ quote: "应当于每年3月31日前填报" }).when], ["最迟2027年3月31日", "2027年3月31日前"]);
  assert.equal(day({ date: "2027-01-15" }).when, "最迟1月15日", "near enough to need no year");
  assert.equal(day({ kind: "effective", what: "开始施行" }).when, "2027年3月31日");
  assert.equal(day({ what: "填报的最后一天" }).when, "2027年3月31日", "its own words say it is the last");
  assert.equal(day({ who: "矿权人", every: "year" }).what, "矿权人：填报（每年）");
  assert.equal(day({ who: "矿权人", what: "矿权人填报" }).what, "矿权人填报");
  assert.equal(day({ derived: "公布满 8 天" }).note, "公布满 8 天");
});

test("new rules that all begin on a later day say so once; a figure we worked out says where it is used", () => {
  const rules = (...from: Array<string | null>) => rulesBegin({ effective: "2026-12-10", changes: from.map((from) => ({ from })) } as never);
  assert.equal(rules("2027-01-01", "2027-01-01"), "2027-01-01");
  assert.equal(rules("2027-01-01", null), null, "some hold at once");
  assert.equal(rules("2026-12-10"), null);
  assert.equal(rules(), null);
  const brief = {
    effective: "2026-12-10",
    expires: null,
    comment_until: null,
    comment_how: null,
    changes: [{ item: "第一类矿的年费", now: "每个矿区每年 23,624.04 比索", before: null, note: null, from: "2027-01-01" }],
    duties: [],
    dates: [{ date: "2027-06-30", what: "交半年的年费" }],
    project: null,
    why: null,
    open: [],
    headline: hold("2027 年采矿年费涨到每个矿区 23,624 比索，涨 33.1%"),
    summary: "按过去 12 个月的物价调整",
  } as never;
  const where = (value: string) => usedIn(brief, value, zh)?.text;
  assert.deepEqual(
    ["2026-12-10", "2027-01-01", "2027-06-30", "33.1", "12", "3.1"].map(where),
    [zh.effectiveOn, "第一类矿的年费", zh.next, zh.usedIn.headline, zh.usedIn.summary, undefined],
    "a part of a number is not the number",
  );
  assert.deepEqual(
    ["2027-01-01", "33.1", "12", "23,624.04"].map((value) => usedIn(brief, value, zh)?.figure),
    ["2027-01-01", "33.1%", "12 个月", "23,624.04 比索"],
    "said with what it counts",
  );
});

test("a headline breaks where its words end, and a number stays with what it counts", () => {
  const parts = (title: string) => titleParts(hold(title)).map(plain);
  assert.ok(parts("2027 年采矿年费涨到每个矿区 23,624 比索").some((part) => part.startsWith("每个")));
  for (const [title, whole] of [
    ["非煤矿山安全怎么查、怎么罚，征求意见到 2027年1月14日", "征求意见"],
    ["买下非煤矿山以后，安全生产许可证要照延期的要求重新换", "非煤矿山"],
    ["争取 2025年底前，在产非煤矿山都用自己的采掘队伍或整体托管", "年底前"],
    ["维库尼亚铜矿换了免税进口清单（第 2 次），新增 23 个税号", "维库尼亚"],
    ["矿权登记改发不动产权证书，20 个工作日内办完", "不动产权证书"],
  ] as const) {
    assert.ok(
      parts(title).some((part) => part.includes(whole)),
      `${whole} in one piece of ${parts(title).join("|")}`,
    );
    assert.equal(parts(title).join(""), title);
  }
  assert.match(hold("第90/2023号决议第3条"), /^第\u206090\/2023\u2060号决议第\u20603\u2060条$/);
  // Where a line must not end, shown as ‿: within the number of a document or an article, and within a day.
  assert.deepEqual(
    ["自然资规〔2026〕7号", "第四十二条", "168-E/2026", "2026年12月15日", "次年3月31日"].map((text) => hold(text).replaceAll("\u2060", "‿")),
    ["自然资规〔2026〕‿7‿号", "第‿四‿十‿二‿条", "168-‿E/2026", "2026‿年‿12‿月‿15‿日", "次年3‿月‿31‿日"],
  );
});

test("a quotation is found in the text by its own words, whatever the spaces, marks and lines between them", () => {
  const text = "ARTÍCULO 3°.- El plazo  será de\n“CINCO (5) años”, prorrogable.";
  const found = findWords(text, "el plazo será de cinco (5) años");
  assert.equal(found && text.slice(found[0], found[1]).replace(/\s+/g, " "), "El plazo será de “CINCO (5) años");
  assert.equal(findWords(text, "el plazo será de seis años"), null);
  const row = (id: string, says: string) => ({ block_id: id, kind: "paragraph", text: says }) as unknown as TextBlock;
  const rows = [row("a", "ARTÍCULO 1°.- Apruébase el régimen."), row("b", text)];
  assert.equal(locate(rows, { quote: "El plazo será de “CINCO (5) años” … prorrogable", clause: "第3条" }), "b");
  assert.equal(locate(rows, { quote: "No está en el texto de ningún modo", clause: null }), null);
  assert.equal(articleOf("第十二条　矿业权人应当……"), "第十二条");
});

test("both languages say everything, and the English says it in English", () => {
  const says = (value: unknown): string[] =>
    typeof value === "string"
      ? [value]
      : typeof value === "function"
        ? [String((value as (...args: unknown[]) => unknown)("2026-12", 2, 1))]
        : value && typeof value === "object"
          ? Object.values(value).flatMap(says)
          : [];
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  for (const line of says(en)) assert.doesNotMatch(line, /[\u4e00-\u9fff]/, line);
});

// ── The pages themselves.

/** Addresses the API does not answer for the moment, and those of what is not public any more. */
let down: RegExp | null = null;
let gone: RegExp | null = null;
/** An address's answer with some of its fields changed on the way. */
const laidOver = new Map<string, Partial<V3LawBrief> | Partial<V3LawRuleSet>>();
const briefOf = (id: string) => `/api/v3/policies/${id}/brief`;
let demo: Web, web: Web, browser: Browser;
const api = createServer((req, res) => {
  const send = (status: number, code: string) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ code, message: code, request_id: "fixture" }));
  };
  if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(204).end();
  if (down?.test(req.url!)) return send(503, "temporarily_unavailable");
  if (gone?.test(req.url!)) return send(410, "withdrawn");
  const fields = laidOver.get(req.url!);
  if (fields) {
    res.writeHead(200, { "content-type": "application/json" });
    return void asked(req.url!, z.record(z.string(), z.unknown())).then((answer) => res.end(JSON.stringify({ ...answer, ...fields })));
  }
  const upstream = request(new URL(req.url!, demo.origin), { method: req.method }, (answer) => {
    res.writeHead(answer.statusCode!, answer.headers);
    answer.pipe(res);
  });
  upstream.on("error", () => send(502, "fixture"));
  upstream.end();
});
const asked = async <T>(path: string, schema: { parse: (value: unknown) => T }): Promise<T> =>
  schema.parse(await (await fetch(new URL(path, demo.origin))).json());

before(async () => {
  demo = await startDemo();
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  web = await startWeb(`http://127.0.0.1:${(api.address() as AddressInfo).port}`, { release: "laws" });
  browser = await chromium.launch({ executablePath: browserExecutable() });
});
after(async () => {
  await browser?.close();
  await web?.stop();
  api.closeAllConnections();
  api.close();
  await demo?.stop();
});

const WIDE = 1440,
  PHONE = 390;
/** A page of a reader's own; what goes wrong on it fails the test that opened it. */
async function pageAt(t: TestContext, width: number): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce", hasTouch: width === PHONE, isMobile: width === PHONE });
  await isolateBrowser(context, [web.origin]);
  const page = await context.newPage(),
    errors: string[] = [];
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  return page;
}
const get = (path: string) => fetch(`${web.origin}${path}`, { redirect: "manual" });
/** How wide a page draws itself. A phone zooms out to fit a page that is too wide, so its own window says nothing. */
const widthOf = (page: Page) => page.evaluate(() => document.scrollingElement!.scrollWidth);
/** What a page says, its marks and spaces aside. */
const said = (html: string) =>
  html
    .replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[\s\u2060]+/g, "");
function holds(html: string, ...lines: Array<string | null | undefined>) {
  const page = said(html);
  for (const line of lines) if (line) assert.ok(page.includes(line.replace(/\s+/g, "")), `the page does not say: ${line}`);
}
const rows = (page: Page) => page.locator("main ol > li, main ul > li").filter({ has: page.locator("button[aria-expanded]") });

test("what is new says the change that matters most with what was before it, then the rest by weight, then the months", async (t) => {
  const news = await asked("/api/v3/policies/changes?months=3", V3LawChanges);
  assert.ok(news.lead && news.recent.length > 1 && news.earlier.length > 1, "the register has news to show");
  const response = await get("/policies"),
    html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /<link rel="canonical" href="https:\/\/example\.com\/policies"/);
  assert.doesNotMatch(html, /noindex/);
  holds(html, news.lead.headline, news.lead.summary, ...news.recent.slice(0, 10).map(({ headline }) => headline));
  for (const { item, before, before_state, now } of news.lead.changes.slice(0, 3)) holds(html, item, now, before_state === "earlier" ? `原来${before}` : null);
  // The month that the last thirty days reach into is not all listed under its name.
  const since = addDays(TODAY, 1 - news.days);
  for (const { month, items } of news.earlier) {
    const name = `${Number(month.slice(5))}月`;
    holds(html, `${month === since.slice(0, 7) ? zh.earlierIn(name) : name}${items.length}份文件`);
  }

  const page = await pageAt(t, PHONE);
  await page.goto(`${web.origin}/policies`);
  assert.equal(await widthOf(page), PHONE, "the page is wider than a phone");
  // A row opens in place, and is read from then on.
  const first = news.recent.find(({ changes }) => changes.some(({ now }) => now))!;
  const row = rows(page).filter({ hasText: first.headline });
  await row.getByRole("button", { name: zh.whatIsIn(first.headline) }).click();
  await expect(row).toContainText(first.changes.find(({ now }) => now)!.now!);
  await expect(row.getByRole("link", { name: /官方原文/ })).toHaveAttribute("href", first.url);
  // Coming back from the document finds it open, and those read can be left out.
  await row.getByRole("link", { name: /看这份文件|还有 \d+ 条变化/ }).click();
  await expect(page.locator("h1")).toBeVisible();
  await expect(page).toHaveURL(`${web.origin}/policies/${first.id}`);
  await page.goBack();
  await expect(row).toContainText(first.changes.find(({ now }) => now)!.now!);
  await page.getByRole("switch", { name: zh.unreadOnly }).click();
  await expect(rows(page).filter({ hasText: first.headline })).toHaveCount(0);
});

test("the old page's addresses, and a list turned to another, keep the reader's conditions", async (t) => {
  for (const [from, to] of [
    ["/policies?q=RIGI&page=2", "/policies/all?q=RIGI"],
    ["/en/policies?theme=all&jurisdiction=AR", "/en/policies/all?jurisdiction=AR"],
  ] as const) {
    const response = await get(from);
    assert.deepEqual([response.status, response.headers.get("location")], [302, to], from);
  }
  const page = await pageAt(t, WIDE);
  await page.goto(`${web.origin}/policies?theme=tax_finance`);
  await page.getByRole("combobox", { name: zh.placeLabel }).selectOption("AR");
  await expect(page).toHaveURL(`${web.origin}/policies?jurisdiction=AR&theme=tax_finance`);
  await page.getByRole("navigation", { name: zh.listsLabel }).getByRole("link", { name: zh.lists.documents }).click();
  await expect(page).toHaveURL(`${web.origin}/policies/all?jurisdiction=AR&theme=tax_finance`);
  await expect(page.getByRole("combobox", { name: zh.themeLabel })).toHaveValue("tax_finance");
  await page.getByRole("link", { name: zh.clearFilters }).click();
  await expect(page).toHaveURL(`${web.origin}/policies/all`);
});

test("narrowed to a province, every list also shows what holds there from the whole country", async () => {
  const at = "AR-Y",
    { places, lead, nationwide } = await asked(`/api/v3/policies/changes?months=3&jurisdiction=${at}`, V3LawChanges);
  const name = places.find(({ place }) => place.code === at)!.place.label;
  assert.ok(lead && nationwide.length > 0);
  const news = await (await get(`/policies?jurisdiction=${at}`)).text();
  holds(news, lead.headline, `${zh.nationwideToo(name)}${nationwide.length}份文件`, ...nationwide.slice(0, 5).map(({ headline }) => headline));
  const sets = await asked(`/api/v3/policies/rule-sets?jurisdiction=${at}`, V3LawRuleSets);
  assert.deepEqual([sets.items, sets.nationwide.length > 0], [[], true]);
  holds(await (await get(`/policies/rules?jurisdiction=${at}`)).text(), zh.noSets(name), zh.nationwideToo(name), ...sets.nationwide.map((set) => set.name));
  holds(await (await get(`/policies/all?jurisdiction=${at}`)).text(), zh.nationwideDocuments(name, "阿根廷"));
  assert.ok(!said(await (await get("/policies?jurisdiction=AR")).text()).includes(said(zh.nationwideToo(name))));
});

test("the English pages say that what each law says is told in Chinese", async () => {
  holds(await (await get("/en/policies")).text(), en.contentNote);
  for (const path of ["/en/policies/ar-decreto-749-2024", "/en/policies/rules/ar-rigi"]) holds(await (await get(path)).text(), en.contentNoteShort);
});

test("a search over everything names each law it finds with where it holds, its number and whether it is in force", async () => {
  const { items } = await asked(`/api/v3/policies/documents?q=RIGI&page_size=3`, V3LawDocuments);
  for (const [path, words] of [
    ["/all?q=RIGI", zh],
    ["/en/all?q=RIGI", en],
  ] as const) {
    const html = await (await get(path)).text();
    for (const { headline, place, label, status } of items)
      holds(html, `${headline}${placeName(place, words === en)}·${label === headline ? "" : `${label}·`}${words.status[status]}`);
  }
});

test("with no network the page stays and says so; a read that never reached the site is not called its fault", async (t) => {
  const page = await pageAt(t, PHONE),
    words = wordsFor("zh");
  const lists = page.getByRole("navigation", { name: zh.listsLabel });
  await page.goto(`${web.origin}/policies`, { waitUntil: "networkidle" });
  await page.context().setOffline(true);
  await expect(page.getByRole("alert")).toHaveText(words.offline);
  await lists.getByRole("link", { name: zh.lists.documents }).click();
  await expect(page.getByRole("alert")).toHaveText(words.offlinePressed);
  await expect(page).toHaveURL(`${web.origin}/policies`);
  await expect(page.locator("#law-lead")).toBeVisible();
  await page.context().setOffline(false);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await lists.getByRole("link", { name: zh.lists.documents }).click();
  await expect(page).toHaveURL(`${web.origin}/policies/all`);
  // A search that could not go goes by itself once it can.
  await page.context().setOffline(true);
  await page.getByRole("searchbox").first().fill("铜");
  await expect(page.getByRole("alert")).toHaveText(words.offlinePressed);
  await page.context().setOffline(false);
  await expect(page).toHaveURL(`${web.origin}/policies/all?q=${encodeURIComponent("铜")}`);
  // The browser takes itself to be online, and nothing arrives all the same.
  await page.route(/\.data(?:\?|$)/, (route) => route.abort());
  await lists.getByRole("link", { name: zh.lists.rules }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(words.unreached);
  await expect(page.locator("body")).not.toContainText("Application Error");
});

test("the rules as they stand: a card for every set, and a search that answers while one types and opens the rule", async (t) => {
  const { items } = await asked("/api/v3/policies/rule-sets", V3LawRuleSets);
  const html = await (await get("/policies/rules")).text();
  for (const { name, facts } of items) holds(html, name, ...facts.map(({ item }) => item), ...facts.map(({ now }) => now));

  const page = await pageAt(t, WIDE);
  await page.goto(`${web.origin}/policies/rules`);
  const field = page.getByRole("searchbox", { name: zh.searchRules });
  await field.click();
  await field.pressSequentially("年费", { delay: 20 });
  const { matches } = await asked(`/api/v3/policies/rule-sets?q=${encodeURIComponent("年费")}`, V3LawRuleSets);
  assert.ok(matches?.length);
  await expect(page.getByRole("heading", { level: 2, name: zh.found("年费", matches.length) })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "年费" })).toHaveText(zh.found("年费", matches.length));
  await expect(page).toHaveURL(`${web.origin}/policies/rules?q=${encodeURIComponent("年费")}`);
  await expect(field).toBeFocused();
  const [hit] = matches;
  await page.locator(`a[href$="#rule-${hit!.rule}"]`).click();
  const rule = page.locator(`#rule-${hit!.rule}`);
  await expect(rule.locator("button").first()).toHaveAttribute("aria-expanded", "true");
  await expect(rule).toBeInViewport();
  await expect(rule).toContainText(hit!.now!);
  await page.goBack();
  await expect(field).toHaveValue("年费");
  await field.fill("没有这样一条规定");
  await expect(page.getByText(zh.noneFound("没有这样一条规定")).last()).toBeVisible();
  await page.getByRole("button", { name: zh.clearSearch }).click();
  await expect(page).toHaveURL(`${web.origin}/policies/rules`);
  await expect(page.getByRole("heading", { level: 3 })).toHaveCount(items.length);
});

/** The rows of the list of documents, under a period or a search. */
const ENTRIES = 'section[aria-labelledby^="law-"] li > a';
test("every document: by when it was published, by the month pressed, by its number; the last page is never past the end", async (t) => {
  const list = await asked("/api/v3/policies/documents", V3LawDocuments);
  const html = await (await get("/policies/all")).text();
  holds(html, ...list.items.map(({ headline }) => headline));
  const past = await get("/policies/all?page=900");
  assert.deepEqual([past.status, past.headers.get("location")], [302, `/policies/all?page=${Math.ceil(list.total / list.page_size)}`]);
  assert.match(await (await get("/policies/all?status=repealed")).text(), /noindex/, "a narrowed list is not for search engines");
  assert.doesNotMatch(await (await get("/policies/all?page=2")).text(), /noindex/);

  const page = await pageAt(t, WIDE);
  await page.goto(`${web.origin}/policies/all`);
  const { month, count } = list.months.at(-2)!;
  const bead = page.getByRole("link", { name: zh.monthOf(zh.month(month, true), count) });
  await bead.click();
  await expect(page).toHaveURL(`${web.origin}/policies/all?month=${month}`);
  await expect(bead).toHaveAttribute("aria-current", "true");
  await expect(page.locator(`${ENTRIES} time`).first()).toHaveAttribute("datetime", new RegExp(`^${month}`));
  await expect(page.locator(ENTRIES)).toHaveCount(count);
  await bead.click();
  await expect(page).toHaveURL(`${web.origin}/policies/all`);
  await page.getByRole("searchbox", { name: zh.searchDocuments }).fill("1366/2026");
  await expect(page.locator(ENTRIES).first()).toContainText("1366/2026");
  await expect(page.getByRole("heading", { level: 2 })).toContainText("“1366/2026”找到");
});

test("a part that cannot be read says so where it stands, and the rest goes on; the page is not kept", async (t) => {
  t.after(() => {
    down = null;
  });
  for (const [path, unread, status, says, stays] of [
    ["/policies", /\/changes/, 503, zh.changesFailed, zh.rulesShort],
    ["/policies", /\/dates/, 200, zh.daysFailed, zh.leads],
    ["/policies", /\/rule-sets/, 200, zh.setsFailed, zh.leads],
    ["/policies/rules", /\/rule-sets/, 503, zh.setsPageFailed, zh.retry],
    ["/policies/all", /\/documents/, 503, zh.documentsFailed, zh.retry],
  ] as const) {
    down = unread;
    const response = await get(path);
    assert.deepEqual([response.status, response.headers.get("cache-control")?.includes("no-store")], [status, true], `${path} without ${unread}`);
    holds(await response.text(), says, stays, zh.retry);
  }
});

test("a document says each change with what was before it, its official words and where they stand; gone and unknown ones say so", async () => {
  const { items } = await asked("/api/v3/policies/documents", V3LawDocuments);
  const shown = [
    items.find(({ status }) => status === "in_force"),
    items.find(({ status }) => status === "consultation"),
    items.find(({ project }) => project),
  ];
  for (const { id } of shown as LawListed[]) {
    const brief = await asked(`/api/v3/policies/${id}/brief`, V3LawBrief);
    const html = await (await get(`/policies/${id}`)).text();
    holds(html, brief.headline, brief.summary, zh.status[brief.status]);
    assert.ok(html.includes(brief.url.replaceAll("&", "&amp;")), `${id} leads to its official text`);
    for (const { item, now, before, before_state, change } of brief.changes.filter(({ change }) => change !== "restated").slice(0, 5))
      holds(html, item, now ?? zh.change[change as "removed"], before_state === "earlier" ? before : null);
  }
  const missing = await get("/policies/no-such-document");
  assert.equal(missing.status, 404);
  holds(await missing.text(), zh.missing);
  const { id } = items[0]!;
  gone = new RegExp(briefOf(id));
  const withdrawn = await get(`/policies/${id}`);
  gone = null;
  assert.equal(withdrawn.status, 410);
  const text = await withdrawn.text();
  holds(text, zh.withdrawn);
  assert.ok(!text.includes(items[0]!.headline), "nothing is told of a withdrawn document");
});

test("a page left open says what the site says now: a change is read in, what was taken down goes, no answer changes nothing", async (t) => {
  t.after(() => {
    laidOver.clear();
    down = gone = null;
  });
  const { items } = await asked("/api/v3/policies/documents", V3LawDocuments);
  const { id } = items[0]!,
    { headline } = await asked(briefOf(id), V3LawBrief);
  const page = await pageAt(t, WIDE);
  await page.clock.install();
  await page.goto(`${web.origin}/policies/${id}`);
  const title = page.getByRole("heading", { level: 1 });
  const says = async (words: string) => expect.poll(async () => said(await title.innerText())).toBe(said(words));
  /** The reader is elsewhere for a little over a minute, and back. */
  const comeBack = async () => {
    const answer = page.waitForResponse((response) => response.url().endsWith(briefOf(id)));
    await page.clock.fastForward(61_000);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await answer;
  };
  // The page asks once its scripts run.
  await page.waitForFunction(() => Object.keys(document.documentElement).some((key) => key.startsWith("__reactFiber")));
  await says(headline);
  down = /brief$/;
  await comeBack();
  await says(headline);
  down = null;
  laidOver.set(briefOf(id), { content_version: "the-next-one", headline: "合成标题：这条规定刚改过" });
  await comeBack();
  await says("合成标题：这条规定刚改过");
  gone = new RegExp(briefOf(id));
  await comeBack();
  await says(zh.withdrawn);
  assert.ok(!(await page.locator("main").innerText()).includes("合成标题"), "nothing of it stays on the screen");
});

const TEXT = "#law-text";
/** The full text of one of the demo's documents made for reading it (e2e/demo-policy.ts), scrolled to. */
async function textOf(page: Page, address: string) {
  await page.goto(`${web.origin}${address}`);
  const section = page.locator(TEXT);
  await section.scrollIntoViewIfNeeded();
  return section;
}
const blocks = (section: ReturnType<Page["locator"]>) => section.locator(".law-block[id]");

test("the full text opens with its first paragraphs and reads itself on; what cannot be read is asked for again, and what was read stays", async (t) => {
  t.after(() => {
    down = null;
  });
  const sent = await (await get("/policies/demo-policy-plain")).text();
  holds(sent, zh.fullText, "第1条（演示数据）这是总则一章的第1条示例条文");
  assert.ok(!said(sent).includes("第22条（演示数据）"), "the rest is not sent with the page");
  const page = await pageAt(t, PHONE);
  down = /\/reading\?.*cursor=/;
  const section = await textOf(page, "/policies/demo-policy-plain");
  await expect(section.getByRole("alert")).toContainText(zh.restUnread);
  await expect(blocks(section)).toHaveCount(20);
  down = null;
  await section.getByRole("button", { name: zh.retry }).click();
  await expect(blocks(section)).toHaveCount(30);
  await expect(section).toContainText("第24条");
  await expect(section.getByRole("alert")).toHaveCount(0);
  assert.equal(await widthOf(page), PHONE);
});

test("a text that has moved on while it was read is read afresh with its page, once", async (t) => {
  t.after(() => {
    laidOver.clear();
    gone = null;
  });
  const page = await pageAt(t, WIDE);
  let reads = 0;
  page.on("request", (request) => {
    if (request.url().includes("/policies/demo-policy-plain.data")) reads++;
  });
  gone = /\/reading\?.*cursor=/;
  laidOver.set(briefOf("demo-policy-plain"), {});
  await page.goto(`${web.origin}/policies/demo-policy-plain`);
  laidOver.set(briefOf("demo-policy-plain"), { headline: "合成标题：换过一版" });
  await page.locator(TEXT).scrollIntoViewIfNeeded();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("换过一版");
  await expect(page.locator(TEXT).getByRole("alert")).toContainText(zh.restUnread);
  assert.equal(reads, 1);
});

test("a quotation leads to its words in the full text, however far down, and the reader back to where it was pressed", async (t) => {
  t.after(() => laidOver.clear());
  const { items } = await asked("/api/v3/policies/documents", V3LawDocuments);
  let quoted: V3LawBrief["changes"][number] | undefined;
  for (const { id } of items) if ((quoted = (await asked(briefOf(id), V3LawBrief)).changes.find(({ quote, quote_from }) => quote && !quote_from))) break;
  laidOver.set(briefOf("demo-policy-plain"), {
    changes: [{ ...quoted!, item: "合成条目", quote: "这是附则一章的第 2 条示例条文", quote_language: "zh-CN", clause: "第22条" }],
  });
  const page = await pageAt(t, WIDE);
  await page.goto(`${web.origin}/policies/demo-policy-plain`);
  const open = page.locator("#law-changes button[aria-expanded=false]").first();
  if (await open.count()) await open.click();
  const inText = page.getByRole("link", { name: zh.inText }).first();
  await inText.click();
  const found = page.locator(`${TEXT} [data-found]`);
  await expect(found).toContainText("第22条");
  await expect(found).toBeInViewport();
  await expect(found).toBeFocused();
  await page.getByRole("button", { name: zh.backToQuote }).click();
  await expect(inText).toBeFocused();
  await expect(inText).toBeInViewport();
});

test("original, translation and both side by side; a text half translated, cut short, not readable or only in its own language says so", async (t) => {
  const page = await pageAt(t, WIDE);
  let section = await textOf(page, "/policies/demo-policy-partial");
  const view = (name: string) => section.locator("label").filter({ hasText: new RegExp(`^${name}$`) });
  await expect(section).toContainText(zh.aiTranslation);
  await expect(blocks(section)).toHaveCount(6);
  await expect(section).toContainText(zh.stillTranslating(4));
  await view(zh.originalText).click();
  await expect(blocks(section)).toHaveCount(10);
  await expect(section).toContainText("Artículo 9.");
  await expect(blocks(section).first().locator("[lang]").first()).toHaveAttribute("lang", "es");
  await view(zh.sideBySide).click();
  const second = blocks(section).nth(1);
  await expect(second).toContainText("第1条");
  await expect(second).toContainText("Artículo 1.");

  section = await textOf(page, "/policies/demo-policy-excerpt");
  await expect(section).toContainText(zh.excerpt);
  section = await textOf(page, "/policies/demo-policy-original-only");
  await expect(section).toContainText("Pasal 3 (Contoh)");
  await expect(section).not.toContainText(zh.aiTranslation);
  // A scan nobody could read: no empty section, and still the way to the official page.
  await page.goto(`${web.origin}/policies/demo-policy-scan`);
  await expect(page.locator(TEXT)).toHaveCount(0);
  await expect(page.getByRole("link", { name: new RegExp(zh.original) }).first()).toBeVisible();
});

test("what the official page changed since our earlier copy: each article with what went and what came, and the copies themselves", async (t) => {
  const page = await pageAt(t, WIDE);
  const section = await textOf(page, "/policies/demo-policy-marks?compare_from=demo-policy-marks-v0-original-r1");
  const articles = section.locator("li.law-block");
  await expect(articles).toHaveCount(4);
  await expect(section).toContainText(zh.changeCounts({ added: 0, modified: 4, removed: 0 }));
  await expect(articles.nth(3)).toContainText("第22条");
  await expect(articles.first().locator("del")).toContainText("一次");
  await expect(articles.first().locator("ins")).toContainText("分批");
  await section.getByRole("link", { name: zh.allCopies }).click();
  await expect(page).toHaveURL(`${web.origin}/policies/demo-policy-marks/history`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("法规版本记录");
  await page.getByRole("link", { name: "演示版本一" }).click();
  await expect(page.locator(TEXT)).toBeVisible();
});

test("what later documents did to one stands at its top, each a way there; what nobody has verified is said to be so", async (t) => {
  t.after(() => laidOver.clear());
  const { items } = await asked("/api/v3/policies/documents?status=in_force", V3LawDocuments);
  const { id } = items[0]!;
  const others = items.slice(1, 5).map(({ id, label, headline, published }): LawDocumentRef => ({ id, label, headline, published, original_changed: false }));
  const [by] = others,
    amended_by = others.map((document) => ({ document, clause: "第4条" }));
  const heading = async (fields: Partial<V3LawBrief>, at = "") => {
    laidOver.set(briefOf(id), fields);
    const html = await (await get(`${at}/policies/${id}`)).text();
    return html.slice(html.indexOf("<main"), html.indexOf('id="law-info"'));
  };
  const settled = { status: "repealed", repealed_by: by, repealed_on: "2026-12-01" } as const;
  for (const [fields, line, silent] of [
    [settled, zh.repealedFrom("12月1日"), [zh.changing, zh.maybeRepealed]],
    [{ status: "in_force", repealed_by: by, repealed_on: "2027-03-01" }, zh.repealedFrom("2027年3月1日"), [zh.changing]],
    // The line itself says that it is still being looked into.
    [{ status: "unknown", repealed_by: by, repealed_on: null, original_changed: true }, zh.maybeRepealed, [zh.changing]],
    [{ amended_by, original_changed: true }, zh.amendedSince, [zh.changing, zh.amendedBy]],
    [{ amended_by, basis: "automatic" }, zh.amendedBy, [zh.amendedSince]],
    [{ status: "final_published", final_text: by }, zh.finalText, [zh.changing]],
    [{ ...settled, original_changed: true }, zh.repealedChecking("12月1日"), [zh.changing, zh.maybeRepealed]],
    [{ original_changed: true }, zh.changing, [zh.amendedSince, zh.maybeRepealed]],
  ] as Array<[Partial<V3LawBrief>, string, string[]]>) {
    const html = await heading(fields);
    holds(html, line);
    for (const other of silent) assert.ok(!said(html).includes(said(other)), `${line} … ${other}`);
    if (line !== zh.changing) assert.ok(html.includes(`href="/policies/${by!.id}"`), `${line}: a way there`);
  }
  // Of many the first three, each with the clauses concerned.
  holds(await heading({ amended_by }), `${others[2]!.label}（第4条）、${zh.andMore(1)}`);
  holds(await heading(settled, "/en"), `${en.repealedFrom("Dec 1")}${by!.label}`);
});

test("another language of the full text keeps the paragraph that is read where it stands; a line the text does not hold says so where it was pressed", async (t) => {
  t.after(() => laidOver.clear());
  const id = "demo-policy-royalty",
    { duties } = await asked(briefOf(id), V3LawBrief);
  laidOver.set(briefOf(id), { duties: [{ ...duties[0]!, quote: "（演示数据）全文里没有的一句话。" }] });
  const page = await pageAt(t, PHONE);
  await page.goto(`${web.origin}/policies/${id}`);
  const place = () => page.evaluate(() => scrollY);
  await page.locator("#law-duties button[aria-expanded]").first().tap();
  const link = page.locator("#law-duties").getByRole("link", { name: zh.inText });
  await link.evaluate((it) => it.scrollIntoView({ block: "center" }));
  const stood = await place();
  await link.tap();
  await expect(page.locator("#law-duties")).toContainText(zh.quoteNotFound);
  assert.equal(await place(), stood, "one who asked stays where the question was");

  const views = page.locator(".law-text-bar label"),
    bar = page.locator(".law-text-bar");
  // Not yet at the top of the screen, the switch itself stays under the finger.
  await bar.evaluate((it) => window.scrollBy(0, it.getBoundingClientRect().top - 300));
  for (const view of [3, 0]) {
    await views.nth(view).tap();
    await expect(views.nth(view).locator("input")).toBeChecked();
    const { y } = (await bar.boundingBox())!;
    assert.ok(Math.abs(y - 300) < 2, `the switch went from 300 to ${y}`);
  }

  // The first of them under the row of languages, with the text as far up as it goes.
  const paragraph = page.locator(
    `#${await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      const under = document.querySelector(".law-text-bar")!.getBoundingClientRect().bottom + 20;
      return [...document.querySelectorAll(".law-text > .law-block")].find((block) => block.getBoundingClientRect().bottom > under)!.id;
    })}`,
  );
  const top = async () => (await paragraph.boundingBox())!.y;
  for (const view of [1, 0]) {
    const [was, before] = [await paragraph.textContent(), await top()];
    await views.nth(view).tap();
    await expect(paragraph).not.toHaveText(was!);
    assert.ok(Math.abs((await top()) - before) < 2, `the paragraph went from ${before} to ${await top()}`);
  }
});

test("a set of rules names the new documents that are not worked into it yet", async (t) => {
  t.after(() => laidOver.clear());
  const [first] = (await asked("/api/v3/policies/rule-sets", V3LawRuleSets)).items;
  const path = `/api/v3/policies/rule-sets/${first!.id}`,
    { documents } = await asked(path, V3LawRuleSet);
  assert.ok(!said(await (await get(`/policies/rules/${first!.id}`)).text()).includes(zh.notWorkedIn), "all of them are");
  const news = { ...documents[0]!, id: "pol_synthetic_new", label: "总统令 999/2026", basis: "automatic" as const };
  laidOver.set(path, { documents: [news, ...documents] });
  const html = await (await get(`/policies/rules/${first!.id}`)).text();
  holds(html, `${zh.notWorkedIn}${news.label}`);
  assert.ok(html.includes(`href="/policies/${news.id}"`));
});

test("a long list opens with its first eight, a press shows the rest, and one who comes back finds them still there", async (t) => {
  t.after(() => laidOver.clear());
  const [first, other] = (await asked("/api/v3/policies/documents", V3LawDocuments)).items;
  const said = { clause: "第4条", quote: "Artículo 4", quote_language: "es", quote_from: null };
  const many = <T>(count: number, row: (n: number) => T) => Array.from({ length: count }, (_, i) => row(i + 1));
  const { id, label, headline, published } = other!;
  laidOver.set(briefOf(first!.id), {
    changes: [],
    duties: many(20, (n) => ({
      ...said,
      who: `企业${n}`,
      modality: "must" as const,
      action: "提交季度报告",
      when: null,
      otherwise: null,
      condition: null,
      exceptions: null,
    })),
    points: many(30, (n) => ({ ...said, text: `要点${n}` })),
    // One more than eight: a button would only take its place.
    open: many(9, (n) => `要留意的第${n}件`),
    relations: many(38, (n) => ({
      relation: "repeals" as const,
      title: `Resolución N° ${n}/2020`,
      clause: null,
      document: n === 12 ? { id, label, headline, published, original_changed: false } : null,
    })),
  });
  const page = await pageAt(t, PHONE);
  await page.goto(`${web.origin}/policies/${first!.id}`);
  const rows = (section: string) => page.locator(`#law-${section} ul > li`),
    repealed = page.locator("#law-info li").filter({ hasText: "Resolución N°" });
  const counts = () => Promise.all([rows("duties").count(), rows("points").count(), page.locator("#law-open p").count(), repealed.count()]);
  assert.deepEqual(await counts(), [8, 8, 9, 8]);
  const more = (n: number, words = zh.moreRules) => page.getByRole("button", { name: words(n), exact: true });
  await more(12).click();
  await expect(rows("duties").nth(8).getByRole("button")).toBeFocused();
  await more(30, zh.morePath).click();
  assert.deepEqual(await counts(), [20, 8, 9, 38]);
  assert.deepEqual([await widthOf(page), await tooSmall(page)], [PHONE, []]);
  await repealed.nth(11).getByRole("link").click();
  await expect(page).toHaveURL(`${web.origin}/policies/${id}`);
  await page.goBack();
  await expect(repealed).toHaveCount(38);
  assert.deepEqual(await counts(), [20, 8, 9, 38]);
  await page.getByRole("button", { name: zh.fewer, exact: true }).first().click();
  assert.deepEqual(await counts(), [8, 8, 9, 38]);
});

test("what stands beside a page goes along with it and is back in its place at the top; what is pressed there moves nothing above it", async (t) => {
  const page = await pageAt(t, WIDE);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  /** Goes to a place as a wheel does, a part at a time. */
  const go = (to: number) =>
    page.evaluate(async (to) => {
      const frame = () => new Promise(requestAnimationFrame);
      while (Math.abs(to - window.scrollY) > 1) {
        window.scrollBy(0, Math.max(-300, Math.min(300, to - window.scrollY)));
        await frame();
      }
      await frame();
    }, to);
  for (const path of ["/policies", "/policies/rules/ar-rigi"]) {
    await page.goto(`${web.origin}${path}`);
    const cards = page.locator("[data-side] > *");
    const button = (await cards.getByRole("button", { name: /^再看/ }).last().elementHandle())!,
      row = (await button.$("xpath=preceding::li[1]"))!;
    // Once nothing moves any more, and a frame later: the column takes up what opened after the callbacks of the last one.
    const stand = () =>
      page.evaluate(
        async ([cards, button, row]) => {
          await Promise.allSettled(cards.getAnimations({ subtree: true }).map((moving) => moving.finished));
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          const [at, pressed, above] = [cards, button, row].map((el) => el!.getBoundingClientRect().top);
          return { y: window.scrollY, page: document.documentElement.scrollHeight, cards: at!, button: pressed!, row: above! };
        },
        [cardsEl, button, row] as const,
      );
    /** A page's height is rarely a whole number: less than one pixel is the same place. */
    const same = (now: Record<string, number>, was: Record<string, number>, what: string) => {
      for (const [name, value] of Object.entries(now)) assert.ok(Math.abs(value - was[name]!) < 1, `${path}: ${what}: ${name} ${was[name]} -> ${value}`);
    };
    const cardsEl = (await cards.elementHandle())!;
    const first = await stand();
    const end = first.page - 900;
    assert.ok(end > 1000 && (await cardsEl.boundingBox())!.height > 900, `${path}: a long page, with more beside it than the window holds`);
    for (const stop of [end, end / 2, end / 2 + 200, 0]) await go(stop);
    same(await stand(), first, "back at the top");
    // At the end of the page there is no room to open into but what the page makes.
    await go(end);
    const before = await stand();
    await button.click();
    const { page: longer, button: lower, ...rest } = await stand();
    assert.ok(longer > before.page && lower > before.button);
    same(rest, before, "opened");
    await button.evaluate((el) => (el as HTMLElement).click());
    same(await stand(), before, "folded");
    await go(0);
    same(await stand(), first, "back at the top, after the presses");
  }
});

test("a sheet comes up from the foot of the screen every time it is opened", async (t) => {
  const page = await pageAt(t, PHONE);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${web.origin}/policies`);
  // Nothing moves while the page is still being put together.
  await page.waitForFunction(() => !("settling" in document.documentElement.dataset));
  for (const time of ["first", "second"]) {
    // Where its movement starts.
    const from = await page.getByRole("button", { name: zh.anyPlace }).evaluate(async (button) => {
      (button as HTMLElement).click();
      await new Promise(requestAnimationFrame);
      const panel = document.querySelector("dialog[open]")!.lastElementChild!;
      for (const moving of panel.getAnimations()) moving.currentTime = 0;
      return Math.round(panel.getBoundingClientRect().top);
    });
    assert.equal(from, 900, time);
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
  }
});

test("a set of rules reads as it did on the day the address names, and turns to another with the keyboard", async (t) => {
  const { items } = await asked("/api/v3/policies/rule-sets", V3LawRuleSets);
  const busiest = items.toSorted((a, b) => b.changed_months.length - a.changed_months.length)[0]!;
  const set = await asked(`/api/v3/policies/rule-sets/${busiest.id}`, V3LawRuleSet);
  const changed = set.changed_on.filter(({ date }) => date < TODAY).at(-1)!;
  const rule = set.groups
    .flatMap(({ rules }) => rules)
    .find(({ steps }) => steps.some(({ on, before_state, now }) => on === changed.date && before_state === "earlier" && now))!;
  const was = rule.steps.find(({ on }) => on === changed.date)!;
  const dayBefore = new Date(Date.parse(changed.date) - 86_400_000).toISOString().slice(0, 10);

  const page = await pageAt(t, WIDE);
  await page.goto(`${web.origin}/policies/rules/${set.set.id}?on=${dayBefore}`);
  const row = page.locator(`#rule-${rule.id}`);
  await expect(row).toContainText(was.before!);
  await expect(row).not.toContainText(was.now!);
  // Of a day past everything announced nothing is known: the page reads as it does now.
  await page.goto(`${web.origin}/policies/rules/${set.set.id}?on=2099-01-01`);
  await expect(page.getByRole("heading", { name: zh.rulesNow, exact: true })).toBeVisible();
  await page.goto(`${web.origin}/policies/rules/${set.set.id}`);
  await expect(row).toContainText(rule.steps.filter(({ on }) => on <= TODAY).at(-1)!.now!);
  const days = page.getByRole("slider");
  const at = (day: string) => new RegExp(`\\?on=${day}$`);
  await days.focus();
  await page.keyboard.press("Home");
  await expect(row).not.toContainText(was.now!);
  await expect(page).toHaveURL(at(set.changed_on[0]!.date));
  // A key chooses the day it comes to, and leaving the row does not go back on it.
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(at(set.changed_on[1]!.date));
  await page.keyboard.press("Tab");
  await expect(page).toHaveURL(at(set.changed_on[1]!.date));
  await days.focus();
  await page.keyboard.press("End");
  await expect(page).toHaveURL(`${web.origin}/policies/rules/${set.set.id}`);
});

test("a day between two changes is read as of that day: a province's own rule stands from the day it began", async (t) => {
  const { items } = await asked("/api/v3/policies/rule-sets", V3LawRuleSets);
  const page = await pageAt(t, WIDE);
  let seen = 0;
  for (const { id } of items) {
    const { groups, changed_on } = await asked(`/api/v3/policies/rule-sets/${id}`, V3LawRuleSet);
    const between = ({ on }: LawStep) => on > changed_on[0]!.date && on < TODAY && !changed_on.some(({ date }) => date === on);
    const rule = groups.flatMap(({ rules }) => rules).find(({ local }) => local.some(between));
    const own = rule?.local.find(between);
    if (!rule || !own) continue;
    seen++;
    const row = page.locator(`#rule-${rule.id}`);
    await page.goto(`${web.origin}/policies/rules/${id}?on=${own.on}`);
    await expect(row).toContainText(own.now!);
    await page.goto(`${web.origin}/policies/rules/${id}?on=${addDays(own.on, -1)}`);
    await expect(row).toBeVisible();
    await expect(row).not.toContainText(own.now!);
  }
  if (!seen) t.diagnostic("no province's own rule begins between two changes: nothing to look at");
});

test("the days of a set are pressed where they stand at the top of the screen, or any day is picked by its date", async (t) => {
  const page = await pageAt(t, WIDE);
  const { id } = (await asked("/api/v3/policies/rule-sets", V3LawRuleSets)).items.toSorted((a, b) => b.changed_months.length - a.changed_months.length)[0]!;
  const { changed_on } = await asked(`/api/v3/policies/rule-sets/${id}`, V3LawRuleSet);
  await page.goto(`${web.origin}/policies/rules/${id}`);
  const title = page.locator("#set-rules-title");
  await page.evaluate(() => window.scrollTo(0, 1500));
  const bead = (await page.locator(".law-axis > i").nth(3).boundingBox())!;
  assert.ok(bead.y >= 0 && bead.y < 80, `the row of days is at the top of the screen (${bead.y})`);
  const read = page.locator(
    `#${await page.evaluate(() => [...document.querySelectorAll("[id^=rule-]")].find((rule) => rule.getBoundingClientRect().bottom > 60)!.id)}`,
  );
  const stood = (await read.boundingBox())!.y;
  await page.mouse.click(bead.x + bead.width / 2, bead.y + bead.height / 2);
  await expect(page).toHaveURL(new RegExp(`\\?on=${changed_on[3]!.date}$`));
  // The address changes a moment before the page does.
  const [, pressedMonth, pressedDay] = changed_on[3]!.date.split("-").map(Number);
  await expect(title).toContainText(`${pressedMonth}\u2060月\u2060${pressedDay}\u2060日`);
  const stands = (await read.boundingBox())!.y;
  assert.ok(Math.abs(stands - stood) < 2, `the rule that was read stays where it was, whatever closes up above it (${stood}, ${stands})`);
  // What stands beside the long table does not end before it.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const beside = (await page.locator("aside").boundingBox())!;
  assert.ok(beside.y + beside.height > 0 && beside.y + beside.height <= 900, "the end of what stands beside is in view");
  const field = page.getByLabel(zh.pickDay);
  const [from, until] = [changed_on[0]!.date, changed_on[1]!.date];
  const between = new Date((Date.parse(from) + Date.parse(until)) / 2).toISOString().slice(0, 10);
  await field.fill(between);
  await expect(page).toHaveURL(new RegExp(`\\?on=${between}$`));
  const [, month, dayOfMonth] = between.split("-").map(Number);
  await expect(title).toContainText(`${month}\u2060月\u2060${dayOfMonth}\u2060日的规定`);
  await field.fill("1950-01-01");
  await expect(page, "before the first of its rules there is nothing to read").toHaveURL(new RegExp(`\\?on=${between}$`));
});

test("a set read again while one reads on leaves the page where it is, and its other language is of the same day", async (t) => {
  t.after(() => laidOver.clear());
  const { id } = (await asked("/api/v3/policies/rule-sets", V3LawRuleSets)).items.toSorted((a, b) => b.changed_months.length - a.changed_months.length)[0]!;
  const path = `/api/v3/policies/rule-sets/${id}`,
    { changed_on, set } = await asked(path, V3LawRuleSet);
  const page = await pageAt(t, WIDE);
  await page.clock.install();
  await page.goto(`${web.origin}/policies/rules/${id}`);
  await page.evaluate(() => window.scrollTo(0, 1500));
  const bead = (await page.locator(".law-axis > i").nth(3).boundingBox())!;
  await page.mouse.click(bead.x + bead.width / 2, bead.y + bead.height / 2);
  const day = `?on=${changed_on[3]!.date}`;
  await expect(page).toHaveURL(`${web.origin}/policies/rules/${id}${day}`);
  await expect(page.locator(`a[href="/en/policies/rules/${id}${day}"]`).first()).toBeAttached();
  await page.mouse.move(5, 600);
  await page.evaluate(() => window.scrollBy(0, 600));
  const stood = await page.evaluate(() => scrollY);
  // Something in it has changed meanwhile; an open page asks after five minutes.
  laidOver.set(path, { content_version: "f".repeat(64), set: { ...set, name: `${set.name}·新` } });
  await page.clock.fastForward(5 * 60_000 + 1);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("新");
  assert.equal(await page.evaluate(() => scrollY), stood);
});

test("a day ahead leads to the rule it is about, a row is pressed anywhere, and a page that is not there keeps the way on", async (t) => {
  const { items } = await asked("/api/v3/policies/dates", V3LawDates);
  const page = await pageAt(t, WIDE);
  await page.goto(`${web.origin}/policies`);
  const day = items.slice(0, 5).find(({ rule }) => rule)!;
  await page.locator(`#law-days a[href="/policies/rules/${day.rule!.set}#rule-${day.rule!.id}"]`).first().click();
  const rule = page.locator(`#rule-${day.rule!.id}`);
  await expect(rule.locator("button").first()).toHaveAttribute("aria-expanded", "true");
  await expect(rule).toBeInViewport();
  await page.goBack();
  const row = page
    .locator("main li")
    .filter({ has: page.locator("a.feed-title") })
    .first();
  await expect(row).toBeVisible();
  const under = await row
    .locator(".ev-facts li")
    .first()
    .evaluate((fact) => {
      fact.scrollIntoView({ block: "center" });
      const { left, top, height } = fact.getBoundingClientRect();
      return (
        document
          .elementFromPoint(left + 8, top + height / 2)
          ?.closest("a")
          ?.getAttribute("href") ?? null
      );
    });
  assert.match(under ?? "", /^\/policies\/[a-z]/, "the small line under a title leads where the title does");
  const small = await pageAt(t, PHONE);
  for (const path of ["/policies/no-such-document", "/policies/rules/no-such-set"]) {
    await small.goto(`${web.origin}${path}`);
    await expect(small.getByRole("navigation", { name: "底部导航" })).toBeVisible();
  }
  await small.goto(`${web.origin}/policies/${(await asked("/api/v3/policies/documents", V3LawDocuments)).items[0]!.id}`);
  await expect(small.getByRole("navigation", { name: "底部导航" })).toHaveCount(0);
});

test("the share menu is walked through with the arrows and gives the focus back", async (t) => {
  const page = await pageAt(t, WIDE);
  const [first] = (await asked("/api/v3/policies/documents", V3LawDocuments)).items;
  await page.goto(`${web.origin}/policies/${first!.id}`);
  const share = page.getByRole("button", { name: "分享", exact: true });
  await expect(async () => {
    await share.press("Enter");
    await expect(page.getByRole("menuitem").first()).toBeFocused({ timeout: 500 });
  }).toPass();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem").nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem").last()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  assert.equal(await page.evaluate(() => scrollY), 0, "the page does not move under it");
  await page.keyboard.press("Escape");
  await expect(share).toBeFocused();
  await expect(page.getByRole("menu")).toHaveCount(0);
});

type Marks = Record<string, { at: string; step?: string; into?: string }>;
/** What the browser holds before a page opens: tracked, each from the place the reader had got to in it. */
const tracks = (page: Page, marks: Marks) =>
  page.addInitScript(
    ([starred, tracking]) => {
      if (localStorage.getItem("amp-starred-items")) return;
      localStorage.setItem("amp-starred-items", starred!);
      localStorage.setItem("amp-tracking-v1", tracking!);
    },
    [
      JSON.stringify(Object.entries(marks).map(([id, { at }]) => ({ type: "policy", id, savedAt: at }))),
      JSON.stringify({ version: 1, marks, visit: null, check: null }),
    ],
  );
const kept = (page: Page) =>
  page.evaluate(() => ({
    refs: (JSON.parse(localStorage.getItem("amp-starred-items") ?? "[]") as Array<{ type: string; id: string }>).map(({ type, id }) => `${type}:${id}`),
    marks: (JSON.parse(localStorage.getItem("amp-tracking-v1") ?? "{}").marks ?? {}) as Marks,
  }));
const isProgress = (call: { url(): string }) => call.url().includes("/api/v3/policies/progress?");

test("what is tracked says at its top what has changed since the reader last saw it, and once seen it is not said again", { timeout: 60_000 }, async (t) => {
  t.after(() => {
    down = null;
    laidOver.clear();
  });
  const LAW = "ar-decreto-749-2024",
    OLDER = "pol_synthetic749";
  for (const { path, id, savedAs, width, words } of [
    { path: "/policies/rules/ar-rigi", id: "ar-rigi", savedAs: "ar-rigi", width: WIDE, words: zh },
    { path: `/en/policies/${LAW}`, id: LAW, savedAs: LAW, width: PHONE, words: en },
    { path: `/policies/${LAW}`, id: LAW, savedAs: OLDER, width: PHONE, words: zh },
  ]) {
    // The library has it as well, under a number of its own.
    if (savedAs === OLDER) laidOver.set(briefOf(id), { policy_id: OLDER });
    const [law] = (await asked(`/api/v3/policies/progress?ids=${id}`, V3LawProgress)).items,
      [newest, second, seen] = law!.developments;
    const place = { at: seen!.first_public_at!, step: seen!.fact_id };
    const page = await pageAt(t, width);
    let reads = 0;
    page.on("request", (request) => {
      if (isProgress(request)) reads++;
    });
    await tracks(page, { [savedAs]: place });
    // Not read: nothing is claimed, and the reader's place stays where it was.
    down = /\/progress/;
    await Promise.all([page.waitForResponse(isProgress), page.goto(web.origin + path)]);
    await expect(page.getByRole("button", { name: words.tracked, exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("[data-since-last]")).toHaveCount(0);
    assert.deepEqual((await kept(page)).marks[savedAs]?.step, seen!.fact_id);
    down = null;
    await page.reload();
    const news = page.locator('[data-since-last="2"]');
    await expect(news).toBeInViewport();
    await expect(news.getByRole("heading")).toHaveText(words.sinceLast);
    const lines = await news.getByRole("listitem").allTextContents();
    for (const [i, { title }] of [newest!, second!].entries()) assert.ok(said(lines[i]!).endsWith(said(title)), lines[i]);
    const link = news.getByRole("link").first();
    await expect(link).toHaveAttribute("href", `${words === en ? "/en" : ""}/policies/${newest!.document}`);
    assert.deepEqual((await kept(page)).marks[savedAs]?.step, newest!.fact_id, "seen from now on");
    if (width === PHONE) assert.deepEqual([await tooSmall(page), await torn(page)], [[], []]);
    // Read, and back: still in its place. Opened afresh there is nothing new.
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/policies/${newest!.document}$`));
    await expect(page.locator("[data-since-last]")).toHaveCount(0);
    await Promise.all([page.waitForResponse(isProgress), page.goBack()]);
    await expect(news).toBeVisible();
    const before = reads;
    await Promise.all([page.waitForResponse(isProgress), page.reload()]);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("[data-since-last]")).toHaveCount(0);
    assert.equal(reads, before + 1, "asked once");
    await expect(page.getByRole("button", { name: words.tracked, exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: words.tracked, exact: true }).click();
    assert.deepEqual((await kept(page)).refs, [], "one press, by whichever number it was saved");
  }
});

test("a document or a set of rules is tracked with one press where it is read, and nothing is asked about one that is not", async (t) => {
  const { lead } = await asked("/api/v3/policies/changes?months=3", V3LawChanges);
  const page = await pageAt(t, WIDE),
    reads: string[] = [];
  page.on("request", (request) => {
    if (isProgress(request)) reads.push(request.url());
  });
  for (const [path, id, name, says] of [
    ["/policies", lead!.id, zh.track, null],
    ["/policies/rules/ar-rigi", "ar-rigi", zh.trackSet, zh.nowTracked],
    ["/policies/ar-decreto-749-2024", "ar-decreto-749-2024", zh.trackDocument, zh.nowTracked],
  ] as const) {
    await page.goto(web.origin + path, { waitUntil: "networkidle" });
    assert.deepEqual([reads, (await kept(page)).refs], [[], []], path);
    const button = page.getByRole("button", { name, exact: true }).first();
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await button.click();
    const tracked = page.getByRole("button", { name: zh.tracked, exact: true });
    await expect(tracked).toHaveAttribute("aria-pressed", "true");
    if (says) await expect(page.getByRole("status").filter({ hasText: says })).toBeVisible();
    assert.deepEqual((await kept(page)).refs, [`policy:${id}`]);
    await tracked.click();
    await expect(tracked).toHaveCount(0);
    assert.deepEqual((await kept(page)).refs, []);
  }
});

/** Controls a finger would miss: under 44 pixels either way, counting the larger area drawn around small text. */
const tooSmall = (page: Page) =>
  page.evaluate(() => {
    const small: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("a, button, select, input, summary")) {
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height || el.closest("footer, .sr-only") || el.matches(".sr-only, [data-skip-link]")) continue;
      const parts = ["::before", "::after"].map((part) => getComputedStyle(el, part)).filter(({ position }) => position === "absolute");
      const [width, height] = (["width", "height"] as const).map((side) => Math.max(box[side], ...parts.map((part) => Number.parseFloat(part[side]) || 0)));
      if (width! < 43.5 || height! < 43.5) small.push(`${Math.round(width!)}×${Math.round(height!)} ${el.getAttribute("aria-label") ?? el.innerText}`);
    }
    return small;
  });

/** Days and figures that begin on one line and end on the next ("5月1 / 5日", "30 / 年"), official words aside. */
const torn = (page: Page) =>
  page.evaluate(() => {
    const pieces: string[] = [];
    const texts = document.createTreeWalker(document.querySelector("main")!, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode() as Text | null; text; text = texts.nextNode() as Text | null) {
      if (text.parentElement!.closest("blockquote, [lang=es]")) continue;
      for (const { 0: piece, index } of text.data.matchAll(/(?:\d+\u2060?月\u2060?)?\d+(?:\u2060?[年月日]|[ \u00a0]\p{Script=Han})/gu)) {
        const range = document.createRange();
        range.setStart(text, index);
        range.setEnd(text, index + piece.length);
        if (new Set(Array.from(range.getClientRects(), ({ top }) => Math.round(top))).size > 1) pieces.push(text.data);
      }
    }
    return pieces;
  });

test("on a phone no page is wider than the screen, no day is torn in two, and everything that can be pressed takes a finger", {
  timeout: 90_000,
}, async (t) => {
  const page = await pageAt(t, PHONE);
  const { items: sets } = await asked("/api/v3/policies/rule-sets", V3LawRuleSets);
  // A document of each state, and one of a single project.
  const documents = await Promise.all(
    LawStatus.options.map(async (status) => (await asked(`/api/v3/policies/documents?status=${status}`, V3LawDocuments)).items[0]?.id),
  );
  for (const path of [
    "/policies",
    "/en/policies",
    "/policies/rules",
    "/policies/rules?q=1",
    "/policies/all",
    "/en/policies/all",
    ...sets.slice(0, 2).map(({ id }) => `/policies/rules/${id}`),
    ...documents.filter((id) => id !== undefined).map((id) => `/policies/${id}`),
    // Its notes give an address in full.
    "/policies/cn-zrg-2026-9",
  ]) {
    await page.goto(web.origin + path, { waitUntil: "networkidle" });
    const fits = async (when: string) => {
      assert.equal(await widthOf(page), PHONE, `${path} is wider than a phone, ${when}`);
      assert.deepEqual([await tooSmall(page), await torn(page)], [[], []], `${path}, ${when}`);
    };
    await fits("as it opens");
    // Everything that opens in place, opened.
    await page.evaluate(() => {
      for (const button of document.querySelectorAll<HTMLElement>('main button[aria-expanded="false"]:not([aria-haspopup])')) button.click();
    });
    await page.waitForTimeout(300);
    await fits("with everything open");
  }
  // The lists keep the row of sections at the foot; reading pages have their own.
  assert.deepEqual(["/policies", "/policies/rules", "/policies/all?q=x", "/policies/rules/ar-rigi", "/policies/ar-decreto-749-2024"].map(hidesTabBar), [
    false,
    false,
    false,
    true,
    true,
  ]);
});
