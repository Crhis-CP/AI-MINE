// The story key (TASK-1041; packages/backend/src/pipeline/events/story-key.ts and scripts/story-key-replay.ts): which
// keys a card offers, which pairs of stories they tie and which they leave alone, the story a group of pairs ends in,
// and the replay over a partition set whose files scripts/exam.ts reads as candidates.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildIndex } from "../packages/backend/src/pipeline/entities/link.ts";
import { seedRows } from "../packages/backend/src/pipeline/entities/seed.ts";
import {
  cardKeys,
  converge,
  eventWording,
  headlineNames,
  type KeyCard,
  KEY_WINDOW_DAYS,
  storyPairs,
  TWIN_WINDOW_HOURS,
  twinKey,
} from "../packages/backend/src/pipeline/events/story-key.ts";
import { readSets } from "../scripts/exam.ts";
import { readCards, replay } from "../scripts/story-key-replay.ts";

const seed = seedRows();
const index = buildIndex(seed.entities, seed.statements, seed.relations);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.parse("2026-12-01T00:00:00Z");

let serial = 0;
/** Characters no other call returns: copy that overlaps with nothing. */
function filler(length: number): string {
  serial++;
  return Array.from({ length }, (_, k) => String.fromCodePoint(0x4e00 + serial * 100 + k)).join("");
}
/**
 * A card that shares no key with any other unless the test gives it one. Like a real card it has a summary several
 * times its title, so a name two titles share is a small part of the copy compared.
 */
function card(over: Partial<KeyCard> & { story: string }): KeyCard {
  const id = `c${++serial}`;
  return { id, title: filler(12), summary: filler(90), originalTitle: null, source: `source-${id}`, at: T0, ...over };
}
/** The kinds of reason each pair carries, as "a~b:kind+kind". */
const kinds = (pairs: ReturnType<typeof storyPairs>) =>
  pairs.map((pair) => `${pair.a}~${pair.b}:${[...new Set(pair.ties.map((tie) => tie.kind))].sort().join("+")}`);

test("an original headline is one key however the copies space, accent and punctuate it; a short one is no key", () => {
  assert.equal(
    twinKey("Congo’s cobalt miners fear deeper hardship — after export ban"),
    twinKey("CONGO'S COBALT MINERS FEAR DEEPER HARDSHIP: AFTER EXPORT BAN"),
  );
  assert.equal(twinKey("Perú elimina Reinfo: fin de 12 años"), "peru elimina reinfo fin de 12 anos");
  assert.equal(twinKey("Copper price update"), null);
  assert.equal(twinKey("自然资源部公布《矿业权登记暂行办法》"), "自然资源部公布 矿业权登记暂行办法");
  assert.equal(twinKey("铜价周评"), null);
  assert.equal(twinKey(null), null);
});

test("a reader title's names are the Latin proper names the library does not know as a company", () => {
  // The company is known and dropped, in Chinese and in brackets; the mine stays, though the register knows it too.
  assert.deepEqual([...headlineNames("英美资源（Anglo American）Los Bronces铜矿再发溢流", index)], ["los bronces"]);
  // Accents fold; a figure ends the run; a capitalised acronym counts from four letters.
  assert.deepEqual([...headlineNames("Vicuña一期获批，LithCo 30%股权易主，REINFO年底关闭", index)].sort(), ["lithco", "reinfo", "vicuna"]);
  // Units, currencies and short acronyms name nothing.
  assert.deepEqual([...headlineNames("铜价跌至US$ 11,479/吨，资源量增至12 Moz，产量指引890-980 kt，EU与UK跟进，EBITDA下滑", index)], []);
  // A capitalised acronym is a name of its own inside a longer run.
  assert.deepEqual([...headlineNames("总统颁布小规模与手工采矿法（Ley MAPE）", index)].sort(), ["ley mape", "mape"]);
  // Otherwise the whole run is one name: two companies that share a word share no key.
  assert.deepEqual([...headlineNames("Northern Star 拟收购金矿", index)], ["northern star"]);
  assert.deepEqual([...headlineNames("澳大利亚起诉 Northern Minerals 股东", index)], ["northern minerals"]);
});

test("a card's sums are the money its title states, its parties the companies and its assets the mines its title names", () => {
  const keys = cardKeys(
    { title: "嘉能可（Glencore）拟向阿根廷Los Azules铜矿投资135亿美元", summary: "锂价回落至每吨1万美元，产量增长12%。", originalTitle: null },
    index,
  );
  assert.deepEqual([...keys.sums], ["usd:13500000000"]);
  assert.deepEqual([...keys.parties], ["glencore"]);
  assert.deepEqual([...keys.names], ["los azules"]);
  assert.deepEqual([...keys.assets], ["los-azules"]);
  // A mine that carries its owner's name is the mine and the owner both; a part of a mine is filed under the whole.
  const andina = cardKeys({ title: "Codelco Andina 分部因暴雪停产", summary: "", originalTitle: null }, index);
  assert.deepEqual([[...andina.parties], [...andina.assets], [...andina.names]], [["codelco"], ["codelco-andina"], []]);
  assert.deepEqual([...cardKeys({ title: "何塞玛丽亚铜矿环评获批", summary: "", originalTitle: null }, index).assets], ["vicuna"]);
  // A company that carries a mine's name is no mine, and neither is a spelling the register is not sure of.
  assert.deepEqual([...cardKeys({ title: "Marimaca Copper Corp 完成融资", summary: "", originalTitle: null }, index).assets], []);
  assert.deepEqual([...cardKeys({ title: "Candelaria 工会宣布罢工", summary: "", originalTitle: null }, index).assets], []);
  // The title only: a mine the summary names in passing is no key.
  assert.deepEqual([...cardKeys({ title: "铁矿石期货收跌", summary: "分析师称西芒杜铁矿投产后供应将转向宽松。", originalTitle: null }, index).assets], []);
});

test("twins are two known sources carrying one headline within the window; the same source, an unknown one or a later day is no twin", () => {
  const headline = "Congo artisanal cobalt miners fear deeper hardship after export ban";
  const a = card({ story: "A", originalTitle: headline, source: "wire-one" });
  const b = card({ story: "B", originalTitle: `${headline}.`, source: "wire-two", at: T0 + 17_000 });
  const pairs = storyPairs([b, a], index);
  assert.deepEqual(kinds(pairs), ["A~B:twin"]);
  assert.equal(pairs[0]!.certain, true);
  assert.deepEqual(pairs[0]!.ties, [{ kind: "twin", key: twinKey(headline), a: a.id, b: b.id }]);
  // A source repeating its own headline is a column, not a copy.
  assert.deepEqual(storyPairs([a, card({ story: "C", originalTitle: headline, source: "wire-one", at: T0 + HOUR })], index), []);
  assert.deepEqual(storyPairs([a, card({ story: "D", originalTitle: headline, source: "wire-two", at: T0 + (TWIN_WINDOW_HOURS + 1) * HOUR })], index), []);
  // A card whose source is not known proves no second source, whichever of the two it is.
  const unknown = card({ story: "E", originalTitle: headline, source: null, at: T0 + HOUR });
  assert.deepEqual(storyPairs([a, unknown], index), []);
  assert.deepEqual(storyPairs([unknown, card({ story: "F", originalTitle: headline, source: null, at: T0 + 2 * HOUR })], index), []);
});

test("a shared mine or law ties two stories inside the window; a shared company alone ties nothing", () => {
  const spill = card({ story: "S1", title: "英美资源（Anglo American）确认 Los Bronces 选矿厂停电后向河道排放工艺水" });
  const same = card({ story: "S1", title: "圣地亚哥水务公司因上游 Los Bronces 来水浑浊启用备用水源", at: T0 + 2 * DAY });
  const halt = card({ story: "S2", title: "环保监管机构申请法院下令 Los Bronces 停产三十天", at: T0 + 9 * DAY });
  const late = card({ story: "S3", title: "国家防卫委员会就 Los Bronces 一案起诉矿方高管", at: T0 + 19 * DAY });
  const gone = card({ story: "S5", title: "Los Bronces 明年产量指引下调", at: T0 + 19 * DAY + (KEY_WINDOW_DAYS + 1) * DAY });
  const coal = card({ story: "S4", title: "英美资源（Anglo American）完成澳大利亚炼焦煤资产出售，回笼三十八亿美元", at: T0 + DAY });
  const pairs = storyPairs([gone, late, coal, halt, spill, same], index);
  // S3 is outside the window of both S1 cards and inside S2's: a long story is reached through its latest cards.
  // S5 is outside every window, and the company S4 shares with S1 is no key. The mine is in the register and written
  // in Latin letters by both titles, so it ties them twice: as a name and as an asset.
  assert.deepEqual(kinds(pairs), ["S1~S2:asset+name", "S2~S3:asset+name"]);
  assert.equal(pairs[0]!.certain, false);
  // One tie per key and pair of stories: the first two cards that show it. An asset tie says which register read it.
  assert.deepEqual(pairs[0]!.ties, [
    { kind: "name", key: "los bronces", a: spill.id, b: halt.id },
    { kind: "asset", key: "los-bronces", a: spill.id, b: halt.id, version: index.assetVersion },
  ]);
  // A law is in no register: the name alone ties it.
  const law = card({ story: "L1", title: "参议院通过法案，REINFO 登记年底关闭" });
  const lawAgain = card({ story: "L2", title: "REINFO 关闭在即，小矿主涌向地方办事处", at: T0 + DAY });
  assert.deepEqual(storyPairs([law, lawAgain], index)[0]!.ties, [{ kind: "name", key: "reinfo", a: law.id, b: lawAgain.id }]);
});

test("the register ties what the spelling does not: one mine in Chinese and in Latin letters, a part and its whole", () => {
  const zh = card({ story: "A1", title: "西芒杜铁矿首船矿石启运，力拓（Rio Tinto）称年底前达产" });
  const latin = card({ story: "A2", title: "几内亚政府确认 Simandou 铁路全线贯通", at: T0 + DAY });
  const part = card({ story: "B1", title: "何塞玛丽亚铜矿环评获批", at: T0 + 2 * DAY });
  const whole = card({ story: "B2", title: "Vicuña 资源量翻倍，跻身全球十大铜矿", at: T0 + 3 * DAY });
  const other = card({ story: "B3", title: "Filo del Sol 钻探见矿", at: T0 + 4 * DAY });
  const pairs = storyPairs([zh, latin, part, whole, other], index);
  assert.deepEqual(kinds(pairs), ["A1~A2:asset", "B1~B2:asset", "B1~B3:asset", "B2~B3:asset"]);
  assert.deepEqual(pairs[0]!.ties, [{ kind: "asset", key: "simandou", a: zh.id, b: latin.id, version: index.assetVersion }]);
  assert.deepEqual(pairs[1]!.ties, [{ kind: "asset", key: "vicuna", a: part.id, b: whole.id, version: index.assetVersion }]);
  // Where the register is sure in one title only (a mine word beside the name), the spelling still ties the two.
  const sure = card({ story: "C1", title: "Candelaria 铜矿工会宣布罢工，要求提高井下作业津贴" });
  const bare = card({ story: "C2", title: "阿塔卡马大区政府呼吁 Candelaria 劳资双方回到谈判桌前", at: T0 + DAY });
  assert.deepEqual(storyPairs([sure, bare], index)[0]!.ties, [{ kind: "name", key: "candelaria", a: sure.id, b: bare.id }]);
  // The company two mines belong to, and the country they stand in, tie nothing.
  const one = card({ story: "D1", title: "英美资源（Anglo American）Los Bronces 铜矿三季度产量下滑" });
  const two = card({ story: "D2", title: "英美资源（Anglo American）Quellaveco 铜矿获准扩建", at: T0 + DAY });
  assert.deepEqual(storyPairs([one, two], index), []);
});

test("the mines the library holds change nothing but the asset tie: every other tie is the one the companies alone give", () => {
  const companies = buildIndex(
    seed.entities.filter((row) => row.kind !== "asset"),
    seed.statements.filter((row) => seed.entities.some((entity) => entity.id === row.entityId && entity.kind !== "asset")),
  );
  const cards = [
    card({ story: "E1", title: "英美资源（Anglo American）确认 Los Bronces 选矿厂停电后向河道排放工艺水" }),
    card({ story: "E2", title: "环保监管机构申请法院下令 Los Bronces 停产三十天", at: T0 + DAY }),
    card({ story: "E3", title: "Codelco Andina 分部因暴雪停产", at: T0 + DAY }),
    card({ story: "E4", title: "智利国家铜业（Codelco）发行十五亿美元债券", at: T0 + 2 * DAY }),
    card({ story: "E5", title: "Minera Escondida 与工会达成协议，罢工结束", at: T0 + 2 * DAY }),
    card({ story: "E6", title: "必和必拓（BHP）上调 Escondida 铜矿全年产量指引", at: T0 + 3 * DAY }),
    card({ story: "E7", title: "紫金矿业卡莫阿-卡库拉铜矿三季度产量公布", at: T0 + 3 * DAY }),
    card({ story: "E8", title: "卡莫阿-卡库拉铜矿三季度产量公布，紫金矿业上调全年指引", at: T0 + 4 * DAY }),
    card({ story: "E9", title: "嘉能可（Glencore）拟向阿根廷Los Azules铜矿投资135亿美元", at: T0 + 4 * DAY }),
    card({ story: "E10", title: "圣胡安省迎来最大单笔矿业投资：嘉能可（Glencore）出资135亿美元", at: T0 + 5 * DAY }),
  ];
  const ties = (index: Parameters<typeof storyPairs>[1]) =>
    storyPairs(cards, index)
      .flatMap((pair) => pair.ties.filter((tie) => tie.kind !== "asset").map((tie) => `${pair.a}~${pair.b}:${tie.kind}:${tie.key}:${tie.a}:${tie.b}`))
      .sort();
  assert.deepEqual(ties(index), ties(companies));
  // And the sample is one where both the companies' ties and the register's show.
  assert.deepEqual(kinds(storyPairs(cards, companies)).sort(), ["E1~E2:name", "E7~E8:wording", "E9~E10:amount"]);
  assert.deepEqual(kinds(storyPairs(cards, index)).sort(), ["E1~E2:asset+name", "E5~E6:asset", "E7~E8:asset+wording", "E9~E10:amount"]);
});

test("a named document, the same company with the same sum, and alike wording each tie two stories", () => {
  const rule = card({ story: "D1", title: "自然资源部公布《矿业权登记暂行办法》，探矿权采矿权登记有了全国统一规则" });
  const reading = card({ story: "D2", summary: `${filler(40)}配套印发的《矿业权登记暂行办法》明确登记机关。${filler(40)}`, at: T0 + 6 * DAY });
  const bet = card({ story: "M1", title: "嘉能可（Glencore）押注南美铜矿扩张，承诺投入135亿美元", at: T0 + DAY });
  const azules = card({ story: "M2", title: "圣胡安省迎来最大单笔矿业投资：嘉能可（Glencore）出资135亿美元", at: T0 + DAY + 5 * HOUR });
  const otherSum = card({ story: "M3", title: "嘉能可（Glencore）转让两座钴矿，作价30亿美元", at: T0 + DAY + 6 * HOUR });
  const ban = card({ story: "W1", title: "刚果（金）钴出口禁令落地，钴系产品全线拉涨", at: T0 + 2 * DAY });
  const banAgain = card({ story: "W2", title: "刚果（金）钴出口禁令落地，下游企业抢购库存", at: T0 + 3 * DAY });
  const pairs = storyPairs([rule, reading, bet, azules, otherSum, ban, banAgain], index);
  assert.deepEqual(kinds(pairs).sort(), ["D1~D2:document", "M1~M2:amount", "W1~W2:wording"]);
  assert.equal(pairs.find((pair) => pair.a === "M1")!.ties[0]!.key, "glencore usd:13500000000");
  assert.equal(pairs.find((pair) => pair.a === "D1")!.ties[0]!.key, "矿业权登记暂行办法");
});

test("the wording is compared without the companies the library knows", () => {
  const first = { title: "英美资源（Anglo American）完成澳大利亚炼焦煤资产出售", summary: "英美资源（Anglo American）称交易已交割。" };
  assert.deepEqual(eventWording(first, index), { title: "完成澳大利亚炼焦煤资产出售", text: "完成澳大利亚炼焦煤资产出售。称交易已交割。" });
  // Two doings of one company, in short titles the name would fill: no tie.
  const sale = card({ story: "C1", ...first });
  const probe = card({ story: "C2", title: "欧盟延长对英美资源（Anglo American）镍业务交易的审查", at: T0 + DAY });
  assert.deepEqual(storyPairs([sale, probe], index), []);
});

test("pairs come with the certain ones first, then those with the most kinds of reason; the earlier story is a", () => {
  const headline = "Chile sanctions miner over irregular discharges at Los Bronces";
  const fine = "矿业监管机构就 Los Bronces 违规排放开出罚单";
  const first = card({ story: "late-name", title: fine, originalTitle: headline, source: "one", at: T0 + DAY });
  const copy = card({ story: "early-name", title: `${fine}，金额同日公布`, originalTitle: headline, source: "two", at: T0 });
  const other = card({ story: "third", title: "众议院表决通过成立 Los Bronces 事件调查委员会", at: T0 + 2 * DAY });
  const law = card({ story: "fourth", title: "参议院通过法案，REINFO 登记年底关闭", at: T0 + 3 * DAY });
  const lawAgain = card({ story: "fifth", title: "REINFO 关闭在即，小矿主涌向地方办事处", at: T0 + 4 * DAY });
  const pairs = storyPairs([lawAgain, first, law, copy, other], index);
  assert.deepEqual(kinds(pairs), [
    "early-name~late-name:asset+name+twin+wording",
    "early-name~third:asset+name",
    "late-name~third:asset+name",
    "fourth~fifth:name",
  ]);
  assert.deepEqual(
    pairs.map((pair) => pair.certain),
    [true, false, false, false],
  );
});

test("stories taken as one end in the story founded first, whatever order the pairs come in", () => {
  const cards = [
    card({ story: "B", at: T0 + DAY }),
    card({ story: "A", at: T0 }),
    card({ story: "C", at: T0 + 2 * DAY }),
    card({ story: "D", at: T0 + 3 * DAY }),
    card({ story: "E", at: T0 + 4 * DAY }),
  ];
  const ends = (pairs: Array<{ a: string; b: string }>) => Object.fromEntries([...converge(pairs, cards)].sort());
  const expected = { A: "A", B: "A", C: "A", D: "D", E: "D" };
  assert.deepEqual(
    ends([
      { a: "B", b: "C" },
      { a: "A", b: "B" },
      { a: "D", b: "E" },
    ]),
    expected,
  );
  assert.deepEqual(
    ends([
      { a: "E", b: "D" },
      { a: "C", b: "A" },
      { a: "C", b: "B" },
    ]),
    expected,
  );
  assert.deepEqual(ends([]), {});
});

function partitionSet(
  root: string,
  cards: Array<{ item: string; title: string; story: string | null; original: string; publisher: string; at: string; event: string }>,
) {
  const dir = path.join(root, "exams", "grouping", "b1");
  mkdirSync(dir, { recursive: true });
  const lines = (rows: unknown[]) => `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
  writeFileSync(path.join(dir, "set.json"), JSON.stringify({ set: "grouping", batch: "b1", kind: "partition", title: "测试题" }));
  writeFileSync(
    path.join(dir, "items.jsonl"),
    lines(cards.map((c) => ({ item: c.item, title: c.title, guide: filler(90), publisher: c.publisher, first_public_at: c.at }))),
  );
  writeFileSync(path.join(dir, "recorded.story.jsonl"), lines(cards.map((c) => ({ item: c.item, group: c.story }))));
  writeFileSync(path.join(dir, "originals.jsonl"), lines(cards.map((c) => ({ item: c.item, original_title: c.original }))));
  writeFileSync(
    path.join(dir, "labels.claude.jsonl"),
    lines(cards.map((c) => ({ item: c.item, judge: "claude", event: c.event, judged_at: "2026-12-22T00:00:00Z" }))),
  );
  return dir;
}

test("the replay reads a partition set without its labels and writes groupings the exam reads as candidates", () => {
  const root = mkdtempSync(path.join(tmpdir(), "story-key-"));
  const headline = "Congo artisanal cobalt miners fear deeper hardship after export ban";
  const dir = partitionSet(root, [
    {
      item: "k1",
      title: "出口禁令生效后，手工采矿者担忧生计更艰难",
      story: null,
      original: headline,
      publisher: "甲社",
      at: "2026-12-04T13:01:49Z",
      event: "ban",
    },
    { item: "k2", title: "钴矿石滞销，个体矿工称卖矿越来越难", story: null, original: headline, publisher: "乙社", at: "2026-12-04T13:02:06Z", event: "ban" },
    {
      item: "k3",
      title: "英美资源（Anglo American）确认 Los Bronces 选矿厂停电后向河道排放工艺水",
      story: "s-spill",
      original: "Mina Los Bronces descarga agua",
      publisher: "丙社",
      at: "2026-12-04T18:00:00Z",
      event: "spill",
    },
    {
      item: "k4",
      title: "环保监管机构申请法院下令 Los Bronces 停产三十天",
      story: "s-halt",
      original: "SMA solicita paralizar Los Bronces",
      publisher: "丁社",
      at: "2026-12-10T18:00:00Z",
      event: "spill",
    },
    {
      item: "k5",
      title: "与 Los Bronces 同处一条山谷的另一座矿山获准扩建",
      story: "s-other",
      original: "Aprueban otra expansión",
      publisher: "丁社",
      at: "2026-12-11T18:00:00Z",
      event: "expansion",
    },
    {
      item: "k6",
      title: "秘鲁能矿部公布年度投资计划",
      story: null,
      original: "Minem presenta plan",
      publisher: "戊社",
      at: "2026-12-11T19:00:00Z",
      event: "plan",
    },
  ]);
  const result = replay(readCards(dir));
  assert.equal(result.pairs.length, 4);
  assert.deepEqual(result.byKind, { twin: 1, name: 3, asset: 3, document: 0, amount: 0, wording: 0 });
  // The twins become one story under the id of the card seen first; nothing else moves.
  assert.deepEqual(Object.fromEntries(result.twins), { k1: "alone:k1", k2: "alone:k1", k3: "s-spill", k4: "s-halt", k5: "s-other", k6: "alone:k6" });
  // Every question answered yes: the name gathers the three stories, the right one and the wrong one alike.
  assert.deepEqual(Object.fromEntries(result.askedYes), { k1: "alone:k1", k2: "alone:k1", k3: "s-spill", k4: "s-spill", k5: "s-spill", k6: "alone:k6" });

  // Written as the replay command writes them, the exam holds both against the labels beside production's own grouping.
  const lines = (groups: Map<string, string>) =>
    `${result.cards.map((c) => JSON.stringify({ item: c.id, group: groups.get(c.id) === `alone:${c.id}` && [...groups.values()].filter((g) => g === groups.get(c.id)).length === 1 ? null : groups.get(c.id) })).join("\n")}\n`;
  writeFileSync(path.join(root, "twins.jsonl"), lines(result.twins));
  writeFileSync(path.join(root, "asked-yes.jsonl"), lines(result.askedYes));
  const {
    partitions: [set],
  } = readSets(root, [
    { set: "grouping", batch: "b1", name: "twins", file: path.join(root, "twins.jsonl") },
    { set: "grouping", batch: "b1", name: "asked-yes", file: path.join(root, "asked-yes.jsonl") },
  ]);
  const reading = Object.fromEntries(set!.groupings.map((g) => [g.name, [g.reading.rows, g.reading.split.missed, g.reading.merged.wrong]]));
  // Two joins are due (the twins, the spill's two cards). Production misses both; the twins give back one for certain;
  // every question answered yes gives back both and merges one story that the judge has to refuse.
  assert.deepEqual(reading, { card: [6, 2, 0], story: [6, 2, 0], twins: [5, 1, 0], "asked-yes": [3, 0, 1] });
});

test("a card production recorded no story for is refused only when its row is missing altogether", () => {
  const root = mkdtempSync(path.join(tmpdir(), "story-key-"));
  const dir = partitionSet(root, [
    { item: "k1", title: "某矿复产", story: null, original: "Mine restarts", publisher: "甲社", at: "2026-12-04T13:00:00Z", event: "e" },
  ]);
  assert.equal(readCards(dir)[0]!.story, "alone:k1");
  writeFileSync(path.join(dir, "recorded.story.jsonl"), `${JSON.stringify({ item: "other", group: null })}\n`);
  assert.throws(() => readCards(dir), /recorded\.story\.jsonl has no row for k1/);
});
