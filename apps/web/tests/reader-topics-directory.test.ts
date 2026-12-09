// The topic directory's arithmetic (TASK-0945): what is listed and in what order, the bars, the tints, the find box's
// matching, the two columns, and the English names.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ANCHORS,
  arrange,
  barWidth,
  count,
  GROUPS,
  groupOf,
  halves,
  initial,
  matches,
  nameWidth,
  needle,
  SYMBOLS,
  type Topic,
  type TopicSummary,
  tint,
} from "../reader/topics/directory.ts";
import { topicLabel } from "../reader/topics/names.ts";
import { topicsWords } from "../reader/topics/words.ts";

const topic = (slug: string, name: string, group: TopicSummary["group"], recent: number, total = recent + 1): TopicSummary => ({
  slug,
  name,
  group,
  definition: `${name}的合成定义`,
  total,
  recent,
  indexable: true,
  latestAt: null,
  basis: "all",
});
const labelled = (summary: TopicSummary, label = summary.name): Topic => ({ ...summary, label });

test("topics are listed by group, busiest first; one nothing was ever filed under is left out", () => {
  const groups = arrange([
    topic("b", "乙国", "genre", 5),
    topic("a", "甲国", "genre", 5),
    topic("c", "丙国", "genre", 90),
    topic("never", "从未", "genre", 0, 0),
    topic("quiet", "安静", "genre", 0, 3),
    topic("copper", "铜", "field", 7),
    topic("zijin", "紫金矿业", "company", 1),
    topic("mine", "合成项目", "project", 2),
  ]);
  // The last 30 days decide the order; the Chinese name breaks a tie (jiǎ before yǐ); a quiet topic with history stays.
  assert.deepEqual(
    groups.genre.map((each) => each.slug),
    ["c", "a", "b", "quiet"],
  );
  assert.deepEqual(
    GROUPS.map((group) => groups[group].length),
    [4, 1, 1, 1],
  );
  assert.deepEqual(arrange([]), { genre: [], field: [], company: [], project: [] });
  // Every group has a section address and a heading in both languages; the old `?g=` values name them.
  for (const group of GROUPS) {
    assert.match(ANCHORS[group], /^[a-z]+$/);
    assert.equal(groupOf(group), group);
    for (const locale of ["zh", "en"] as const) assert.ok(topicsWords(locale).groups[group]);
  }
  assert.equal(new Set(Object.values(ANCHORS)).size, GROUPS.length);
  for (const value of [null, "", "all", "GENRE", "constructor"]) assert.equal(groupOf(value), null);
});

test("a bar is in proportion to the busiest and a tile's tint follows the square root", () => {
  assert.equal(barWidth(402, 402), 100);
  assert.equal(barWidth(201, 402), 50);
  assert.equal(barWidth(327, 402), 81.3);
  // Too small to draw in proportion is still seen; nothing is nothing; a count past the busiest never overflows.
  assert.equal(barWidth(1, 402), 1.5);
  assert.equal(barWidth(0, 402), 0);
  assert.equal(barWidth(5, 0), 0);
  assert.equal(barWidth(900, 402), 100);
  assert.equal(tint(2035, 2035), 0.25);
  assert.equal(tint(0, 2035), 0.05);
  assert.equal(tint(3, 0), 0.05);
  assert.equal(tint(9999, 2035), 0.25);
  // A quarter of the busiest is half way up, not a quarter: the quiet metals do not all look alike.
  assert.equal(tint(25, 100), 0.15);
  const shades = [2035, 724, 363, 60, 1].map((recent) => tint(recent, 2035));
  assert.deepEqual(
    shades,
    [...shades].sort((a, b) => b - a),
  );
  assert.equal(new Set(shades).size, shades.length);
  assert.equal(count(2035), "2,035");
  assert.equal(count(0), "0");
});

test("the find box matches either name, the address and the symbol, whatever the case or width", () => {
  const copper = labelled(topic("copper", "铜", "field", 1), "Copper");
  const southern = labelled(topic("southern-copper", "南方铜业", "company", 1), "Southern Copper");
  const ore = labelled(topic("iron-ore", "铁矿石", "field", 1));
  const congo = labelled(topic("dr-congo", "刚果（金）", "genre", 1), "DR Congo");
  const all = [copper, southern, ore, congo];
  const found = (text: string) => all.filter((each) => matches(each, text)).map((each) => each.slug);
  assert.deepEqual(found(""), ["copper", "southern-copper", "iron-ore", "dr-congo"]);
  assert.deepEqual(found("   "), ["copper", "southern-copper", "iron-ore", "dr-congo"]);
  assert.deepEqual(found("铜"), ["copper", "southern-copper"]);
  assert.deepEqual(found(" COPPER "), ["copper", "southern-copper"]);
  // A symbol is matched whole: "cu" is copper, and does not find every name with those letters in it.
  assert.deepEqual(found("Cu"), ["copper"]);
  assert.deepEqual(found("ＣＵ"), ["copper"]);
  assert.deepEqual(found("fe"), ["iron-ore"]);
  assert.deepEqual(found("iron ore"), ["iron-ore"]);
  assert.deepEqual(found("iron-ore"), ["iron-ore"]);
  // Full-width and half-width brackets are the same text.
  assert.deepEqual(found("刚果(金)"), ["dr-congo"]);
  assert.deepEqual(found("congo"), ["dr-congo"]);
  assert.deepEqual(found("不存在"), []);
  assert.equal(needle("  ＡbＣ "), "abc");
  for (const slug of Object.keys(SYMBOLS)) assert.match(SYMBOLS[slug]!, /^[A-Z][A-Za-z]?$/, slug);
});

test("a ranking splits into two columns read downwards, and its name column fits its longest name", () => {
  assert.deepEqual(halves([1, 2, 3, 4, 5]), [
    [1, 2, 3],
    [4, 5],
  ]);
  assert.deepEqual(halves([1]), [[1], []]);
  assert.deepEqual(halves([]), [[], []]);
  assert.equal(nameWidth(["智利", "吉尔吉斯斯坦"]), 6);
  assert.equal(nameWidth(["智利"]), 3);
  assert.equal(nameWidth([]), 3);
  // Latin letters are about half as wide; a very long name is cut by the page rather than given the row.
  assert.equal(nameWidth(["United States"]), 8);
  assert.equal(nameWidth(["Chile", "Ghana"]), 3);
  assert.equal(nameWidth(["一个特别特别特别长的合成国家名称"]), 8);
  assert.equal(initial("紫金矿业"), "紫");
  assert.equal(initial(" zijin mining"), "Z");
  assert.equal(initial("𠮷野"), "𠮷");
  assert.equal(initial(""), "");
});

test("the English interface names countries, metals and companies in English where the industry package knows them", () => {
  const label = (slug: string, name: string, group: TopicSummary["group"]) => topicLabel({ slug, name, group }, "en");
  assert.equal(label("chile", "智利", "genre"), "Chile");
  assert.equal(label("dr-congo", "刚果（金）", "genre"), "DR Congo");
  assert.equal(label("copper", "铜", "field"), "Copper");
  assert.equal(label("pgm", "铂族金属", "field"), "Platinum group");
  assert.equal(label("zijin", "紫金矿业", "company"), "Zijin Mining");
  assert.equal(label("bhp", "必和必拓", "company"), "BHP");
  // What is not known keeps its Chinese name, and an address that happens to be a property name finds nothing.
  assert.equal(label("synthetic", "合成国", "genre"), "合成国");
  assert.equal(label("synthetic", "合成金属", "field"), "合成金属");
  assert.equal(label("constructor", "合成矿企", "company"), "合成矿企");
  assert.equal(label("mine", "合成项目", "project"), "合成项目");
  for (const [slug, name, group] of [
    ["chile", "智利", "genre"],
    ["copper", "铜", "field"],
    ["zijin", "紫金矿业", "company"],
  ] as const)
    assert.equal(topicLabel({ slug, name, group }, "zh"), name);
});
