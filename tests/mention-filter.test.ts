// Country filters use current evidenced locations; mention searches and mineral/company aliases stay broad.
// 精选 filters stay inside 精选 and withdrawn content stays hidden.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { loadPool, POOL_PAGE_SIZE } from "@amp/backend/publication/pool";
import { loadTimeline } from "@amp/backend/publication/timeline";
import { JURISDICTIONS, jurisdictionDescendants } from "@amp/industry/jurisdictions";
import { jurisdictionHits } from "../packages/backend/src/publication/items.ts";
import { foldMention, mentionByFold, mentionByTag, textHits, topicMatcher } from "../packages/backend/src/publication/mentions.ts";
import { geographyRecipe } from "../packages/backend/src/editorial/geography.ts";

const SOURCE = `test-mentions-${tag()}`;
const NOW = new Date("2026-10-10T04:00:00.000Z");

after(async () => {
  await closeDb();
});

test("刚果金, 刚果（金） and DRC are one country, and 金 is not", () => {
  assert.equal(foldMention("刚果（金）"), foldMention("刚果金"));
  assert.equal(mentionByFold(foldMention("刚果金"))?.id, "CD");
  assert.equal(mentionByFold("drc")?.id, "CD");
  assert.equal(mentionByTag("刚果（金）")?.id, "CD");
  assert.equal(mentionByFold("zambia")?.id, "ZM");
  assert.equal(mentionByTag("钴")?.id, "钴");
  assert.equal(mentionByFold("cmoc")?.id, "cmoc");
  assert.equal(mentionByTag("黄金")?.id, "金");
  assert.notEqual(mentionByTag("刚果（金）")?.id, "金");
  const gold = mentionByTag("金")!;
  assert.equal(textHits("紫金矿业公布钴配额", gold.needles), false);
  assert.equal(textHits("刚果（金）矿业部发布消息", gold.needles), false);
  assert.equal(textHits("金矿项目开工", gold.needles), true);
  assert.equal(textHits("山东黄金产量上升", gold.needles), true);
  assert.equal(textHits("智利国家铜业下调产量", mentionByTag("铜")!.needles), true);
  const lead = mentionByTag("铅")!;
  assert.equal(textHits("the minister will lead the review", lead.needles), false);
  assert.equal(textHits("leading the committee", lead.needles), false);
  assert.equal(textHits("lead metal output rose", lead.needles), true);
  assert.equal(textHits("铅锭价格上涨", lead.needles), true);
  assert.equal(textHits("精炼铅出口增加", lead.needles), true);
});

test("a report counts once for every place whose filter covers it", () => {
  const covering = (code: string) => JURISDICTIONS.filter((place) => jurisdictionDescendants(place.id).includes(code)).map((place) => place.id);
  for (const { id } of JURISDICTIONS) assert.deepEqual(jurisdictionHits([id]), covering(id), id);
  assert.deepEqual(jurisdictionHits(["CN-YN", "CN", "CN-XJ", "AR"]), ["CN", "CN-YN", "CN-XJ", "AR"]);
  assert.deepEqual(jurisdictionHits(["not-a-place"]), []);
});

test("a topic goes by one country's places, or by the tags and names of its metals and companies", () => {
  const china = topicMatcher(["中国"]);
  assert.equal(china([], "", ["CN-YN"]), true);
  assert.equal(china(["中国"], "中国", ["CL"]), false);
  assert.equal(china(["中国"], "中国", null), false);
  const gold = topicMatcher(["金"]);
  assert.equal(gold(["金"], "", null), true);
  assert.equal(gold([], "山东黄金产量上升", null), true);
  assert.equal(gold([], "紫金矿业公布钴配额，资金到位", null), false);
  const mixed = topicMatcher(["铜", "没有这个名字"]);
  assert.equal(mixed([], "copper output rose", ["CL"]), true);
  assert.equal(mixed(["没有这个名字"], "", null), true);
  assert.equal(mixed([], "coppery", null), false);
});

async function item(
  name: string,
  opts: { search: string; tags?: string[]; jurisdictions?: string[]; selected?: boolean; visibility?: string; eligible?: boolean },
) {
  const id = `${SOURCE}-${name}`;
  const at = new Date(NOW.getTime() - 86_400_000);
  const url = `https://example.invalid/${id}`;
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at, language, body_text, raw)
    VALUES (${id}, ${SOURCE}, ${id}, ${url}, ${name}, ${at}, ${at}, 'zh', 'body', '{}')`;
  await sql`INSERT INTO publications (article_id, title, summary, search_text, source_id, channel, url, discovered_at, timeline_at, sort_at,
      visibility, eligible, selected, selection_candidate, visible_after, tags)
    VALUES (${id}, ${name}, ${opts.search}, ${opts.search.toLowerCase()}, ${SOURCE}, 'news', ${url}, ${at}, ${at}, ${at},
      ${opts.visibility ?? "public"}, ${opts.eligible ?? true}, ${opts.selected ?? false}, ${opts.selected ?? false}, ${at}, ${opts.tags ?? []})`;
  if (opts.jurisdictions)
    await sql`INSERT INTO publication.news_geography(article_id,article_revision,analysis_id,recipe,state,jurisdictions)
      VALUES(${id},1,NULL,${geographyRecipe()},'identified',${opts.jurisdictions})`;
  return id;
}

const poolIds = async (query: { jurisdiction?: string; tag?: string; q?: string }) =>
  new Set(
    (
      await loadPool({
        channel: "all",
        category: null,
        tag: query.tag ?? null,
        jurisdiction: query.jurisdiction ?? null,
        q: query.q,
        now: NOW,
      })
    ).items.map((item) => item.id),
  );

test("country, mineral and company filters keep public articles and leave 精选, withdrawn and lookalikes alone", async () => {
  await sql`INSERT INTO sources (id, name, kind, config) VALUES (${SOURCE}, 'Mention fixture', 'rss', '{}')`;
  const listed = await item("listed-drc", { search: "刚果（金）矿业部 · 新闻 刚果（金）矿业周开幕", jurisdictions: ["CD"] });
  const alias = await item("alias-drc", { search: "刚果金矿业部发布新的出口安排", jurisdictions: ["CD"] });
  const featured = await item("featured-drc", { search: "Democratic Republic of the Congo updates cobalt rules", selected: true, jurisdictions: ["CD"] });
  const tagged = await item("tagged-drc", { search: "出口配额调整", tags: ["刚果（金）"], jurisdictions: ["CD"] });
  const withdrawn = await item("withdrawn-drc", { search: "刚果（金）矿业部撤回稿", visibility: "withdrawn", jurisdictions: ["CD"] });
  const hidden = await item("ineligible-drc", { search: "刚果（金）未公开稿", eligible: false, jurisdictions: ["CD"] });
  const unconfirmed = await item("unconfirmed-drc", { search: "材料背景提及刚果金，但没有作用地证据", tags: ["刚果（金）"] });
  const zambia = await item("zambia", { search: "赞比亚政府规划矿业投资", jurisdictions: ["ZM"] });
  const inner = await item("inner-mongolia", { search: "内蒙古自治区出让矿业权", jurisdictions: ["CN-NM"] });
  const cobalt = await item("cobalt", { search: "钴价上涨，库存下降" });
  const featuredCobalt = await item("featured-cobalt", { search: "cobalt output recovered", selected: true });
  const gold = await item("gold", { search: "黄金价格走高" });
  const cmoc = await item("cmoc", { search: "洛阳钼业公布产量" });

  const congo = await poolIds({ jurisdiction: "CD" });
  for (const id of [listed, alias, featured, tagged]) assert.ok(congo.has(id), id);
  assert.equal(congo.has(withdrawn), false);
  assert.equal(congo.has(hidden), false);
  assert.equal(congo.has(unconfirmed), false);
  assert.equal(congo.has(gold), false);
  assert.equal((await poolIds({ tag: "金" })).has(listed), false);
  assert.equal((await poolIds({ tag: "金" })).has(gold), true);

  const featuredIds = new Set(
    (await loadTimeline({ channel: "all", category: null, tag: null, jurisdiction: "CD", now: NOW })).cards.map((card) => card.item.id),
  );
  assert.equal(featuredIds.has(featured), true);
  assert.equal(featuredIds.has(listed), false, "全部里的非精选不进精选筛选");
  assert.equal(featuredIds.has(withdrawn), false);

  assert.equal((await poolIds({ q: "刚果金" })).has(listed), true);
  assert.equal((await poolIds({ q: "刚果金矿业部" })).has(listed), true);
  assert.equal((await poolIds({ q: "DRC" })).has(alias), true);
  assert.equal((await poolIds({ q: "DRC" })).has(unconfirmed), true);
  assert.equal((await poolIds({ q: "Zambia" })).has(zambia), true);
  assert.equal((await poolIds({ jurisdiction: "ZM" })).has(zambia), true);
  assert.equal((await poolIds({ jurisdiction: "MN" })).has(inner), false);
  assert.equal((await poolIds({ jurisdiction: "CN-NM" })).has(inner), true);
  assert.equal((await poolIds({ tag: "钴" })).has(cobalt), true);
  assert.equal((await poolIds({ q: "cobalt" })).has(cobalt), true);
  assert.equal((await poolIds({ tag: "洛阳钼业" })).has(cmoc), true);
  assert.equal((await poolIds({ q: "CMOC" })).has(cmoc), true);

  const cobaltFeatured = new Set((await loadTimeline({ channel: "all", category: null, tag: "钴", now: NOW })).cards.map((card) => card.item.id));
  assert.equal(cobaltFeatured.has(featuredCobalt), true);
  assert.equal(cobaltFeatured.has(cobalt), false);
});

test("country selection queries all country candidates before paging, with the same selection and withdrawal rules", async () => {
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${SOURCE},'Mention fixture','rss','{}') ON CONFLICT(id) DO NOTHING`;
  const selected = await item("country-selected", { search: "合成阿根廷铜矿审批", selected: true, jurisdictions: ["AR"] });
  const ordinary = await item("country-ordinary", { search: "合成阿根廷普通动态", jurisdictions: ["AR"] });
  await item("country-withdrawn", { search: "合成撤回内容", selected: true, jurisdictions: ["AR"], visibility: "withdrawn" });
  for (let i = 0; i < POOL_PAGE_SIZE; i++) {
    const id = await item(`country-newer-${i}`, { search: "合成其他国家精选", selected: true, jurisdictions: ["CL"] });
    await sql`UPDATE publications SET timeline_at=${new Date(NOW.getTime() - 60_000)},sort_at=${new Date(NOW.getTime() - 60_000)} WHERE article_id=${id}`;
  }
  const query = { channel: "news" as const, category: null, tag: null, source: SOURCE, now: NOW };
  const general = await loadPool({ ...query, selected: true });
  assert.equal(
    general.items.some((item) => item.id === selected),
    false,
    "the country item is outside the first global page",
  );
  const country = await loadPool({ ...query, jurisdiction: "AR", selected: true });
  assert.deepEqual(
    country.items.map((item) => item.id),
    [selected],
    "country membership does not promote ordinary or withdrawn content",
  );
  const all = await loadPool({ ...query, jurisdiction: "AR", selected: false });
  assert.deepEqual(new Set(all.items.map((item) => item.id)), new Set([selected, ordinary]));
});
