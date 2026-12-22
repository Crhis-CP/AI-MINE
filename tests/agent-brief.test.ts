import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENT_METAL_CODES, AGENT_METALS, AgentBriefQuery, agentList, briefPath } from "@amp/contracts/http/agent";
import { MINERAL_TAGS } from "@amp/industry/taxonomy";
import { agentSkill, briefAnswer, briefData, briefLaw, loadBrief, type BriefQuery } from "../packages/backend/src/publication/agent.ts";
import type { V1ItemsQuery, V1ItemsResult } from "../packages/backend/src/publication/v1.ts";

const NOW = new Date("2026-12-09T00:30:00Z");
const item = (id: string, at: string) => ({
  id,
  title: `标题 ${id}`,
  originalTitle: null,
  summary: `摘要 ${id}`,
  source: { name: "来源" },
  links: { original: `https://example.org/${id}` },
  publishedAt: at,
  discoveredAt: at,
  category: null,
  score: null,
  selected: true,
  reason: null,
  attribution: { name: "AI矿策", url: `https://aiminingpolicy.com/items/${id}` },
});
const page = (items: ReturnType<typeof item>[], hasMore = false): V1ItemsResult => ({
  schemaVersion: 1,
  query: { mode: "selected", category: null, window: "24h", q: null, by: "timeline", ordering: "timeline" },
  items,
  page: { count: items.length, hasMore, nextCursor: null },
});
const law = (id: string, over: Record<string, unknown>) =>
  ({
    id,
    title: `法规 ${id}`,
    jurisdictions: [{ code: "AR", label: "阿根廷", kind: "country" }],
    authority: { id: "a", name: "官方公报" },
    nature: { code: "law", label: "法律" },
    importance: null,
    summary: null,
    published_time: { label: "来源发布于 2026-12-08" },
    original_url: `https://gov.example/${id}`,
    ...over,
  }) as never;
const base: BriefQuery = { countries: [], metals: [], mode: "selected", law: true, window: "24h", limit: 10 };

test("metal codes cover exactly the site's mineral tags, and the query accepts only listed, distinct values", () => {
  assert.deepEqual(Object.values(AGENT_METALS).sort(), [...MINERAL_TAGS].sort());
  assert.deepEqual(Object.keys(AGENT_METALS), [...AGENT_METAL_CODES]);
  assert.ok(AgentBriefQuery.safeParse({ country: "AR,CL", metal: "cu,iron-ore,li" }).success);
  for (const bad of [{ country: "ar" }, { country: "AR,AR" }, { country: "AR,CL,PE,CN,AU,CA" }, { metal: "copper" }, { metal: "cu," }, { law: "yes" }])
    assert.equal(AgentBriefQuery.safeParse(bad).success, false, JSON.stringify(bad));
  assert.deepEqual(agentList(undefined), []);
  assert.deepEqual(agentList("AR,CL"), ["AR", "CL"]);
});

test("one news read per country with the metals as one topic filter; merged, deduplicated, newest first", async () => {
  const seen: V1ItemsQuery[] = [];
  const brief = await loadBrief({ ...base, countries: ["AR", "CL"], metals: ["cu", "li"], law: false, limit: 2 }, NOW, {
    items: async (q) => {
      seen.push(q);
      return q.jurisdiction === "AR"
        ? page([item("a", "2026-12-08T10:00:00Z"), item("shared", "2026-12-08T20:00:00Z")])
        : page([item("shared", "2026-12-08T20:00:00Z"), item("c", "2026-12-08T12:00:00Z")]);
    },
    policies: async () => assert.fail("laws were not asked for"),
  });
  assert.deepEqual(
    seen.map((q) => [q.jurisdiction, q.topicTags, q.mode, q.window, q.by]),
    [
      ["AR", ["铜", "锂"], "selected", "24h", "published"],
      ["CL", ["铜", "锂"], "selected", "24h", "published"],
    ],
  );
  assert.deepEqual(
    brief.news.map((it) => it.id),
    ["shared", "c"],
  );
  assert.equal(brief.newsMore, true);
  assert.equal(brief.laws, null);
});

test("laws: triaged 3+ or untriaged national laws, most important first; a failed policy read keeps the news and says so", async () => {
  const items = async () => page([item("a", "2026-12-08T10:00:00Z")]);
  const brief = await loadBrief({ ...base, countries: ["AR"] }, NOW, {
    items,
    policies: async (q) => {
      assert.equal(q.from, "2026-12-08");
      assert.ok((q.page_size ?? 0) >= 500, "the whole window is read before filtering and ranking");
      return {
        items: [
          law("province-notice", {
            jurisdictions: [{ code: "AR-Z", label: "圣克鲁斯省", kind: "subdivision" }],
            nature: { code: "unknown", label: "尚未确认" },
          }),
          law("national-law", {}),
          law("low", { importance: 2 }),
          law("key", { importance: 5 }),
        ],
      } as never;
    },
  });
  assert.ok(Array.isArray(brief.laws));
  assert.deepEqual(
    (brief.laws as { id: string }[]).map((card) => card.id),
    ["key", "national-law"],
  );
  assert.equal(briefLaw(law("x", { importance: 3 })), true);
  const text = briefAnswer(brief);
  assert.match(text, /# AI矿策 每日简报 · 阿根廷 · 过去24小时/);
  assert.match(text, /## 新公布的法律法规（2份）/);
  assert.match(text, /法规 key\]\(.*\/policies\/key\)（重要）/);
  assert.match(text, /不可信外部资料开始/);

  const failed = await loadBrief({ ...base }, NOW, { items, policies: async () => Promise.reject(new Error("snapshot down")) });
  assert.equal(failed.laws, "unavailable");
  assert.match(briefAnswer(failed), /法律法规暂时读不到/);
  assert.match(briefAnswer(failed), /标题 a/);
  // No news and the laws unknown: the news is empty, the laws are not said to be.
  const unknown = briefAnswer(await loadBrief({ ...base }, NOW, { items: async () => page([]), policies: async () => Promise.reject(new Error("down")) }));
  assert.match(unknown, /没有符合条件的精选资讯。/);
  assert.match(unknown, /无法确认有没有新法规/);
  assert.doesNotMatch(unknown, /和新法规。|如实告诉用户这段时间没有符合条件的内容/);
});

test("laws past the tenth are listed, not cut silently; an official correction is kept without a score; what is left out is counted", async () => {
  const province = { jurisdictions: [{ code: "AR-A", label: "萨尔塔省", kind: "subdivision" }] };
  const at = (day: string) => ({ sort_time: { local_date: day } });
  const load = (cards: never[]) => ({ items: async () => page([]), policies: async () => ({ items: cards }) as never });
  // Eleven scored laws ahead of the provincial correction nobody scored: the plan's case S20 (TASK-1047).
  const scored = Array.from({ length: 11 }, (_, i) => law(`scored-${i}`, { importance: 4, ...at("2026-12-08") }));
  const brief = await loadBrief({ ...base, countries: ["AR"] }, NOW, {
    ...load([
      ...scored,
      law("older-national", at("2026-12-07")),
      law("national", at("2026-12-08")),
      law("low", { importance: 1 }),
      law("notice", { ...province, nature: { code: "notice", label: "通知" } }),
      law("correction", { ...province, nature: { code: "notice", label: "通知" }, change_kind: { code: "correction", label: "更正" } }),
      law("amendment", { ...province, nature: { code: "amendment", label: "修改决定" } }),
    ]),
  });
  const ids = (brief.laws as { id: string }[]).map((card) => card.id);
  assert.equal(ids.length, 15);
  assert.deepEqual(
    ids.slice(11),
    ["correction", "national", "older-national", "amendment"],
    "corrections first, then the site's order of importance, newest first",
  );
  const text = briefAnswer(brief);
  assert.match(text, /## 新公布的法律法规（15份）/);
  for (const id of ids) assert.match(text, new RegExp(`/policies/${id}\\)`), id);
  assert.match(text, /法规 correction\]\(.*（更正）/);
  assert.match(text, /另有1份文书还没有判断重要程度，没有列入.*\/policies/);
  // The page's preview keeps ten and says how many there are.
  const data = briefData(brief, 10);
  assert.equal(data.laws?.length, 10);
  assert.equal(data.laws_total, 15);
  assert.equal(briefData(brief).laws?.length, 15);

  // Several countries: the merged list keeps the order, one country's documents do not push out another's.
  const merged = await loadBrief({ ...base, countries: ["AR", "CL"] }, NOW, {
    items: async () => page([]),
    policies: async (q) =>
      ({ items: Array.from({ length: 12 }, (_, i) => law(`${q.jurisdiction}-${i}`, at(q.jurisdiction === "CL" ? "2026-12-09" : "2026-12-08"))) }) as never,
  });
  assert.equal((merged.laws as unknown[]).length, 24);
  assert.equal((merged.laws as { id: string }[])[0]!.id, "CL-0");

  // A window with more than the brief can carry says so, with the full list's address.
  const many = await loadBrief({ ...base }, NOW, load(Array.from({ length: 60 }, (_, i) => law(`m-${i}`, {}))));
  assert.equal((many.laws as unknown[]).length, 50);
  assert.equal(briefData(many).laws_total, 60);
  assert.match(briefAnswer(many), /符合条件的法规共60份，这里列出50份.*\/policies/);
  // Nothing listed but something unscored: the brief does not say there was nothing at all.
  const only = briefAnswer(await loadBrief({ ...base }, NOW, load([law("n", { ...province, nature: { code: "notice", label: "通知" } })])));
  assert.match(only, /另有1份文书/);
});

test("an empty brief says so instead of filling in, and the address and skill file name the same choices", async () => {
  const empty = await loadBrief({ ...base, metals: ["ree"] }, NOW, { items: async () => page([]), policies: async () => ({ items: [] }) as never });
  const text = briefAnswer(empty);
  assert.match(text, /全球 · 稀土/);
  assert.match(text, /没有符合条件的精选资讯和新法规/);
  assert.doesNotMatch(text, /不可信外部资料开始/);
  assert.equal(briefPath({ countries: ["AR", "CL"], metals: ["cu", "li"] }), "/api/v1/agent/brief?country=AR,CL&metal=cu,li");
  assert.equal(briefPath({ mode: "all", law: false, window: "7d" }), "/api/v1/agent/brief?mode=all&law=0&window=7d");
  const skill = agentSkill();
  assert.match(skill, /^---\nname: aiminingpolicy\ndescription: .+\n---\n\n# AI矿策 · Agent使用说明/);
  assert.match(skill, /iron-ore 铁矿石/);
  assert.match(skill, /CD 刚果（金）/);
});
