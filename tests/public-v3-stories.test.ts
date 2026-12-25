// TASK-1043: events for the event page, the tracking board and the calendar. The event's own read is the site page's
// under v3 names; the batch read of many events says of each what its page says, in every state its text can be in.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { closeDb, sql } from "@amp/backend/db";
import { loadStoryDetail } from "@amp/backend/publication/stories";
import { v3EventDetail, V3Moved } from "@amp/backend/publication/v3-collections";
import { v3Milestones, v3Stories, v3Story } from "@amp/backend/publication/v3-stories";
import { V3ReadError } from "@amp/backend/publication/v3-error";
import { V3Milestones, V3Stories, V3Story } from "@amp/contracts/http/v3";
import { grantDateFixture } from "./source-date-fixture.ts";
import { buildApp } from "./site-app.ts";
import { v3StoryCard, v3StoryFromSite } from "../apps/web/tests/v3-from-site.ts";

after(closeDb);
const now = new Date("2026-12-22T14:00:00Z");
const HOUR = 3_600_000;

interface Report {
  fact: number;
  source: number;
  hoursAgo: number;
  title: string;
  original?: string;
  firstParty?: boolean;
  featured?: boolean;
  post?: boolean;
  /** When the site first had it public; left out for one from before it kept the time. */
  publicAgo?: number;
}
const REPORTS: Report[] = [
  { fact: 0, source: 0, hoursAgo: 50, title: "合成报道：矿区发生外溢", original: "Derrame sintético en la faena minera" },
  { fact: 0, source: 1, hoursAgo: 49, title: "合成通报：企业确认外溢", firstParty: true },
  // A reprint of the first report: one report, listed once.
  { fact: 0, source: 2, hoursAgo: 48.5, title: "合成报道：矿区发生外溢（转载）", original: "Derrame sintético en la faena minera" },
  { fact: 1, source: 0, hoursAgo: 20, title: "合成报道：监管部门立案，罚款上限由100万美元提至300万美元", featured: true },
  { fact: 1, source: 2, hoursAgo: 19, title: "合成报道：监管部门宣布调查" },
  { fact: 2, source: 1, hoursAgo: 3, title: "合成通报：企业提交整改方案", firstParty: true },
];
const DETAIL = {
  keyChanges: [{ item: "合成罚款上限", before: "100万美元", after: "300万美元" }],
  next: [
    { what: "合成听证会", when: "1月10日至15日" },
    { what: "合成复产", when: "2027年第一季度" },
  ],
};

async function story(reports: Report[] = REPORTS, opts: { origin?: string; digest?: boolean; detail?: unknown; latest?: Date } = {}) {
  const key = `v3-story-${tag()}`;
  const sources: string[] = [];
  for (let n = 0; n <= Math.max(...reports.map((r) => r.source)); n++) {
    const id = `${key}-s${n}`;
    await sql`INSERT INTO sources(id,name,kind,config,participation_mode) VALUES(${id},${`合成来源${n + 1} ${key}`},'rss','{}','editorial')`;
    // A post's source has no grant to show its words: readers see only whose post it is.
    if (!reports.some((r) => r.source === n && r.post)) await grantDateFixture(id, ["https://example.invalid/article"]);
    sources.push(id);
  }
  const at = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * HOUR);
  const publicId = randomUUID(),
    withDigest = opts.digest ?? true;
  const [s] = await sql<
    { id: number }[]
  >`INSERT INTO stories(public_id,title,summary,origin,version,first_report_at,latest_at,digest,latest,digest_detail,digest_updated_at,updated_at)
    VALUES(${publicId},'合成事件：矿区外溢后被立案','合成事实说明',${opts.origin ?? "model"},2,${at(Math.max(...reports.map((r) => r.hoursAgo)))},
      ${opts.latest ?? at(Math.min(...reports.map((r) => r.hoursAgo)))},${withDigest ? "合成综述：外溢后监管部门立案，企业已提交整改方案。" : null},${withDigest ? "企业已提交整改方案。" : null},
      ${withDigest ? sql.json((opts.detail ?? DETAIL) as never) : null},${withDigest ? now : null},${new Date(now.getTime() - HOUR)}) RETURNING id`;
  const facts: { id: number; public_id: string }[] = [];
  for (let n = 0; n <= Math.max(...reports.map((r) => r.fact)); n++) {
    const [f] = await sql<{ id: number; public_id: string }[]>`INSERT INTO facts(public_id,story_id,title,occurred_at)
      VALUES(${`${key}-f${n}`},${s!.id},${`合成进展${n + 1}`},${n === 1 ? at(21) : null}) RETURNING id,public_id`;
    facts.push(f!);
  }
  const ids: string[] = [];
  for (const [n, r] of reports.entries()) {
    const id = `${key}-${n}`,
      url = `https://example.invalid/${id}`,
      time = at(r.hoursAgo),
      source = sources[r.source]!;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,language,body_text,raw)
      VALUES(${id},${source},${id},${url},${r.title},${time},${time},'zh','合成正文','{}')`;
    await sql`INSERT INTO publications(article_id,title,original_title,summary,source_id,channel,url,discovered_at,published_at,timeline_at,sort_at,visibility,eligible,selected,selection_candidate,visible_after,first_party,tags,fact_id,story_id,is_original_post,original_post_admission_required,first_publication_observed,first_public_at)
      VALUES(${id},${r.title},${r.original ?? null},${`合成导读${n + 1}`},${source},'news',${url},${time},${time},${time},${time},'public',true,${!!r.featured},${!!r.featured},${r.featured ? time : null},${!!r.firstParty},${[key]},${facts[r.fact]!.id},${s!.id},${!!r.post},${r.post ? false : null},${r.publicAgo !== undefined},${r.publicAgo === undefined ? null : at(r.publicAgo)})`;
    await sql`INSERT INTO fact_articles(fact_id,article_id,role,input_revision) VALUES(${facts[r.fact]!.id},${id},'primary',1)`;
    ids.push(id);
  }
  return { key, id: Number(s!.id), publicId, facts, ids, sources };
}

const read = async (publicId: string) => V3Story.parse(await v3Story(publicId, now));
const batch = async (...ids: string[]) => V3Stories.parse(await v3Stories(ids, now));

/** What the event page reads of an answer. */
const pageOf = ({
  content_version: _version,
  generated_at: _at,
  events: _events,
  timeline: _timeline,
  sources: _sources,
  ...page
}: Awaited<ReturnType<typeof read>>) => page;

test("an event's v3 read is its site page under v3 names, and credits the same sources its items name", async () => {
  const f = await story();
  const site = (await loadStoryDetail(f.id, now))!,
    v3 = await read(f.publicId);
  assert.equal(v3.title, site.title);
  assert.equal(v3.summary, site.digest);
  assert.equal(v3.summary_kind, "digest");
  assert.equal(v3.summary_updated_at, site.digestUpdatedAt);
  assert.equal(v3.latest, "合成进展3", "where it stands is its newest step, in that step's words");
  assert.deepEqual([v3.report_count, v3.source_count, v3.official_count], [5, 3, 2], "the reprint counts once");
  assert.deepEqual([v3.first_report_at, v3.latest_at, v3.status], [site.firstReportAt, site.latestAt, site.status]);
  assert.deepEqual(v3.key_changes, [{ ...DETAIL.keyChanges[0]!, report_id: f.ids[3] }]);
  assert.deepEqual(v3.next, [
    { ...DETAIL.next[0]!, day: { start: "2027-01-10", end: "2027-01-15", by: false } },
    { ...DETAIL.next[1]!, day: null },
  ]);
  assert.deepEqual(
    v3.developments.map((d) => [d.fact_id, d.title, d.occurred_at, d.first_report_at, d.report_count, d.representative_id]),
    site.developments.map((d) => [d.factId, d.title, d.occurredAt, d.firstReportAt, d.reportCount, d.representative.id]),
  );
  assert.deepEqual(
    v3.developments.map((d) => [d.title, d.day]),
    [
      ["合成进展3", "2026-12-22"],
      ["合成进展2", "2026-12-22"],
      ["合成进展1", "2026-12-20"],
    ],
    "newest first, each under its Beijing day",
  );
  assert.deepEqual(
    v3.reports.map((r) => [r.id, r.title, r.summary, r.publisher.name, r.publisher.first_party, r.at, r.featured, r.fact_id, r.original_url]),
    site.timeline.map((r) => [r.id, r.title, r.summary, r.source.name, r.source.firstParty, r.publishedAt, r.selected, r.factId, r.originalUrl]),
  );
  assert.deepEqual(v3.activity, {
    outlets_48h: site.whyHot.participants48h,
    new_outlets_6h: site.whyHot.newParticipants6h,
    reports_24h: site.whyHot.recentReports24h,
    observation_complete: site.whyHot.observationComplete,
    hot_rank: site.whyHot.rank,
  });
  // The credits were once collected from every report's own card, one item read each.
  const event = await v3EventDetail(f.publicId, now);
  assert.deepEqual(v3.sources, [...new Map(event.items.flatMap((item) => item.attributions).map((source) => [source.url, source])).values()]);
  assert.equal(v3.events[0]!.member_count, event.items.length);
  const { content_version: _version, generated_at: _at, items: _items, relations: _relations, ...card } = event;
  assert.deepEqual(v3.events[0], card);
  assert.doesNotMatch(JSON.stringify(v3), /"(?:heat|trend|spark|whyHot|participantCount)"/, "no heat value in a public answer (AC-OUT-22)");
  // The web tests feed the page from site answers through a stand-in of their own: it says what the real read says.
  assert.deepEqual(pageOf(v3StoryFromSite(site)), { ...pageOf(v3), next: v3.next.map((next) => ({ ...next, day: null })) });
});

test("an event without a digest says whose words it opens with", async () => {
  const f = await story(REPORTS, { digest: false });
  await sql`UPDATE stories SET version=1 WHERE id=${f.id}`;
  const stated = await read(f.publicId);
  assert.deepEqual([stated.summary, stated.summary_kind, stated.summary_updated_at, stated.excerpt], ["合成事实说明", "stated", null, null]);
  await sql`UPDATE stories SET summary=NULL WHERE id=${f.id}`;
  const excerpt = await read(f.publicId);
  assert.deepEqual([excerpt.summary, excerpt.summary_kind], [null, null]);
  assert.match(excerpt.excerpt!.publisher_name, /^合成来源[12] /);
  assert.match(excerpt.excerpt!.text, /^合成导读[12]$/);
  assert.deepEqual([excerpt.latest, excerpt.key_changes, excerpt.next], ["合成进展3", [], []], "its newest step says where it stands");
  assert.deepEqual(pageOf(v3StoryFromSite((await loadStoryDetail(f.id, now))!)), pageOf(excerpt));
});

test("an event stands where its newest step does, by the day it happened; an event of one step where its digest says", async () => {
  // First reported today, and it happened before the step reported yesterday.
  const late = await story();
  await sql`UPDATE facts SET occurred_at=${new Date("2026-12-15T00:00:00Z")} WHERE id=${late.facts[2]!.id}`;
  const page = await read(late.publicId);
  assert.deepEqual(
    page.developments.map((d) => [d.title, d.day]),
    [
      ["合成进展2", "2026-12-22"],
      ["合成进展1", "2026-12-20"],
      ["合成进展3", "2026-12-15"],
    ],
  );
  assert.equal(page.latest, "合成进展2");
  const [card] = (await batch(late.publicId)).items;
  assert.deepEqual([card!.latest, card!.developments.map((d) => d.day)], ["合成进展2", page.developments.map((d) => d.day)]);
  assert.deepEqual(pageOf(v3StoryFromSite((await loadStoryDetail(late.id, now))!)).developments, page.developments);
  const single = await story(REPORTS.filter((r) => r.fact === 0));
  assert.equal((await read(single.publicId)).latest, "企业已提交整改方案。");
  assert.equal((await batch(single.publicId)).items[0]!.latest, "企业已提交整改方案。");
});

test("a step says when the site first had it: with the first of its reports, a reprint folded away included, and nothing where one is from before that was kept", async () => {
  const f = await story([
    // Reported fifty hours ago; the site had the reprint first, and the report itself an hour later.
    { fact: 0, source: 0, hoursAgo: 50, title: "合成报道：矿区发生外溢", original: "Derrame sintético en la faena minera", publicAgo: 5 },
    { fact: 0, source: 2, hoursAgo: 48.5, title: "合成报道：矿区发生外溢（转载）", original: "Derrame sintético en la faena minera", publicAgo: 6 },
    { fact: 1, source: 0, hoursAgo: 20, title: "合成报道：监管部门立案", publicAgo: 19.5 },
    { fact: 1, source: 2, hoursAgo: 19, title: "合成报道：监管部门宣布调查" },
    { fact: 2, source: 1, hoursAgo: 3, title: "合成通报：企业提交整改方案", publicAgo: 2.5 },
  ]);
  const had = [2.5, null, 6].map((hours) => hours && new Date(now.getTime() - hours * HOUR).toISOString());
  const page = await read(f.publicId),
    [card] = (await batch(f.publicId)).items;
  assert.deepEqual(
    page.developments.map((d) => d.first_public_at),
    had,
  );
  assert.deepEqual(
    card!.developments.map((d) => d.first_public_at),
    had,
  );
  assert.deepEqual(await standIn(f.id), withoutDays(card!));
});

test("a change names the report it rests on, however the digest worded the value, and none where no report gives it", async () => {
  const change = (item: string, before: string, after: string) => ({ item, before, after });
  const f = await story(
    [
      { fact: 0, source: 0, hoursAgo: 40, title: "合成公司：年产量看到 1,200 万吨" },
      { fact: 0, source: 1, hoursAgo: 30, title: "合成公司把年产量指引从900万吨上调到1200万吨" },
      { fact: 1, source: 2, hoursAgo: 20, title: "法院批准合成矿山停产10天，监管部门原申请停产30天" },
      { fact: 1, source: 0, hoursAgo: 10, title: "合成矿山成本升至每磅2.44美元，产量12.5万吨" },
    ],
    {
      detail: {
        keyChanges: [
          change("年产量指引", "900万吨", "1200万吨"),
          change("停产时长", "30天（申请）", "10天（法院批准）"),
          change("单位成本", "2.25美元/磅", "2.44美元/磅"),
          change("产量", "2万吨", "5万吨"),
        ],
        next: [],
      },
    },
  );
  assert.deepEqual(
    (await read(f.publicId)).key_changes.map((c) => [c.item, c.report_id]),
    [
      ["年产量指引", f.ids[1]],
      ["停产时长", f.ids[2]],
      ["单位成本", f.ids[3]],
      ["产量", null],
    ],
    "the report that gives both values before an earlier one that gives the new value alone; 12.5万吨 is not 5万吨",
  );
});

test("official reports older than the hundred an answer lists still come with it, and a change may rest on one", async () => {
  const f = await story([
    { fact: 0, source: 1, hoursAgo: 200, title: "合成通告：罚款上限由100万美元提至300万美元", firstParty: true },
    { fact: 0, source: 1, hoursAgo: 190, title: "合成通告：企业确认外溢", firstParty: true },
    ...Array.from({ length: 100 }, (_, n) => ({ fact: 1, source: n % 3 === 0 ? 0 : 2, hoursAgo: 100 - n / 2, title: `合成报道第${n + 1}篇` })),
  ]);
  const page = await read(f.publicId);
  assert.deepEqual([page.report_count, page.official_count, page.reports.length], [102, 2, 100]);
  assert.ok(page.reports.every((r) => !r.publisher.first_party));
  assert.deepEqual(
    page.earlier_official_reports.map((r) => [r.id, r.publisher.first_party, r.fact_id]),
    [f.ids[1], f.ids[0]].map((id) => [id, true, f.facts[0]!.public_id]),
    "newest first, under the step they report",
  );
  assert.deepEqual(
    page.key_changes.map((c) => c.report_id),
    [f.ids[0]],
  );
  assert.deepEqual((await read((await story()).publicId)).earlier_official_reports, [], "none is said twice");
});

// The web tests feed the board from site answers through the same stand-in as the event page; the day a step is due on is
// the backend's to read, so it is left out of the comparison.
type Card = (typeof V3Stories)["_output"]["items"][number];
const standIn = async (id: number) => v3StoryCard(v3StoryFromSite((await loadStoryDetail(id, now))!));
const withoutDays = (item: Card): Card => ({ ...item, next: item.next.map((next) => ({ ...next, day: null })) });

test("the batch read says of each event what its page says: current, waiting for a rewrite, touched by a withdrawal, fenced by a post's grant", async () => {
  const current = await story(),
    waiting = await story(),
    withdrawn = await story(REPORTS, { origin: "manual" }),
    fenced = await story([...REPORTS, { fact: 2, source: 3, hoursAgo: 2, title: "合成原帖：企业再发声明", post: true }]);
  await sql`UPDATE stories SET updated_at=digest_updated_at + interval '1 minute' WHERE id=${waiting.id}`;
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${withdrawn.ids[3]!}`;
  const all = [current, waiting, withdrawn, fenced];
  const result = await batch(...all.map((f) => f.publicId));
  assert.deepEqual(
    result.items.map((item) => item.id),
    all.map((f) => f.publicId),
    "in the order asked",
  );
  assert.deepEqual([result.moved, result.unavailable_ids], [[], []]);
  for (const [n, f] of all.entries()) {
    const page = await read(f.publicId),
      item = result.items[n]!;
    const { developments, first_development, development_count, ...card } = item;
    // Only the page names the report each change rests on.
    const told = { ...page, key_changes: page.key_changes.map(({ report_id: _id, ...change }) => change) };
    assert.deepEqual(card, Object.fromEntries(Object.keys(card).map((key) => [key, told[key as keyof typeof told]])), `event ${n}`);
    assert.equal(development_count, page.developments.length);
    assert.equal(first_development, null, "every step is already listed");
    assert.deepEqual(
      developments,
      page.developments.map(({ representative_id: _id, ...step }) => step),
    );
    assert.deepEqual(await standIn(f.id), withoutDays(item), `event ${n} as the web tests' stand-in answers it`);
  }
  // The states differ where they should.
  assert.equal(result.items[0]!.title, "合成事件：矿区外溢后被立案");
  assert.deepEqual([result.items[1]!.title, result.items[1]!.latest, result.items[1]!.next], ["合成通报：企业提交整改方案", "合成进展3", []]);
  assert.equal(result.items[2]!.title, "合成通报：企业提交整改方案", "an operator's title goes with a withdrawn report");
  assert.equal(result.items[2]!.developments[1]!.title, "合成报道：监管部门宣布调查", "a step is named by a report that is still public");
  assert.match(result.items[3]!.title, /的原帖$/, "a post without a summary grant is named by its author only");
});

test("a long event lists its newest twelve steps and its first one", async () => {
  const f = await story(Array.from({ length: 15 }, (_, n) => ({ fact: n, source: 0, hoursAgo: 60 - n, title: `合成报道第${n + 1}篇` })));
  const [item] = (await batch(f.publicId)).items;
  assert.equal(item!.development_count, 15);
  assert.equal(item!.developments.length, 12);
  assert.equal(item!.developments[0]!.fact_id, f.facts[14]!.public_id);
  assert.equal(item!.first_development!.fact_id, f.facts[0]!.public_id);
  assert.deepEqual(await standIn(f.id), withoutDays(item!), "the web tests' stand-in cuts it short alike");
});

test("a merged event answers as the surviving one, and one that is not public is named unavailable", async () => {
  const kept = await story(),
    merged = await story(),
    hidden = await story(),
    alias = randomUUID(),
    unknown = randomUUID();
  await sql`UPDATE stories SET merged_into=${kept.id} WHERE id=${merged.id}`;
  await sql`INSERT INTO story_aliases(public_id,story_id) VALUES(${alias},${merged.id})`;
  await sql`UPDATE publications SET visibility='withdrawn' WHERE story_id=${hidden.id}`;
  const upper = kept.publicId.toUpperCase();
  const result = await batch(merged.publicId, alias, upper, hidden.publicId, unknown, "not-an-event", unknown);
  assert.deepEqual(
    result.items.map((item) => item.id),
    [kept.publicId],
    "one entry however many of its ids were asked for",
  );
  assert.deepEqual(result.moved, [
    { from: merged.publicId, to: kept.publicId },
    { from: alias, to: kept.publicId },
  ]);
  assert.deepEqual(result.unavailable_ids, [hidden.publicId, unknown, "not-an-event"]);
  await assert.rejects(v3Story(merged.publicId, now), (e: unknown) => e instanceof V3Moved && e.target === kept.publicId);
  await assert.rejects(v3Story(hidden.publicId, now), (e: unknown) => e instanceof V3ReadError && e.status === 404);
});

test("the calendar lists dated next steps of events with a featured report, soonest first", async () => {
  const next = (what: string, when: string) => ({ keyChanges: [], next: [{ what, when }] });
  const plain = REPORTS.map((r) => ({ ...r, featured: false }));
  const january = await story(REPORTS, { detail: { keyChanges: [], next: [...DETAIL.next, { what: "合成报告截止", when: "2026年12月31日前" }] } }),
    today = await story(REPORTS, { detail: next("合成当天到期", "12月22日") });
  const left = [
    await story(plain, { detail: next("合成未入选", "12月24日") }),
    await story(REPORTS, { detail: next("合成已过去", "12月20日") }),
    await story(REPORTS, { detail: next("合成太远", "2027年6月30日前") }),
    await story(REPORTS, { detail: next("合成没写到日", "2027年1月") }),
    await story(REPORTS, { detail: next("合成久未更新", "12月25日"), latest: new Date(now.getTime() - 130 * 24 * HOUR) }),
  ];
  const stale = await story(REPORTS, { detail: next("合成等待重写", "12月23日") });
  await sql`UPDATE stories SET updated_at=digest_updated_at + interval '1 minute' WHERE id=${stale.id}`;
  const mine = new Set<string>([january, today, stale, ...left].map((f) => f.publicId));
  const list = async (query: { days: number; limit: number }) => V3Milestones.parse(await v3Milestones(query, now));
  const calendar = await list({ days: 75, limit: 60 });
  assert.equal(calendar.today, "2026-12-22");
  const shown = calendar.items.filter((item) => mine.has(item.event.id));
  assert.deepEqual(
    shown.map((item) => [item.event.id, item.what, item.when, item.day]),
    [
      [today.publicId, "合成当天到期", "12月22日", { start: "2026-12-22", end: null, by: false }],
      [january.publicId, "合成报告截止", "2026年12月31日前", { start: "2026-12-31", end: null, by: true }],
      [january.publicId, "合成听证会", "1月10日至15日", { start: "2027-01-10", end: "2027-01-15", by: false }],
    ],
  );
  assert.equal(shown[0]!.event.title, "合成事件：矿区外溢后被立案");
  const starts = calendar.items.map((item) => item.day.start);
  assert.deepEqual(starts, [...starts].sort());
  assert.deepEqual((await list({ days: 75, limit: 1 })).items, calendar.items.slice(0, 1), "the soonest ones, whatever the limit");
  // Events whose digests wait for a rewrite announce nothing, however many come first: the soonest of the others is listed.
  const waiting = await Promise.all(
    Array.from({ length: 21 }, () =>
      story(
        REPORTS.slice(3, 4).map((r) => ({ ...r, fact: 0, source: 0 })),
        { detail: next("合成等待重写", "12月22日") },
      ),
    ),
  );
  await sql`UPDATE stories SET updated_at=digest_updated_at + interval '1 minute' WHERE id=ANY(${waiting.map((f) => f.id)})`;
  assert.deepEqual((await list({ days: 75, limit: 1 })).items, calendar.items.slice(0, 1));
  assert.ok((await list({ days: 180 + 10, limit: 100 })).items.some((item) => item.what === "合成太远"));
});

test("the public routes check their questions and send a merged event's readers on", async () => {
  const kept = await story(),
    merged = await story();
  await sql`UPDATE stories SET merged_into=${kept.id} WHERE id=${merged.id}`;
  const app = await buildApp();
  try {
    const get = (url: string, headers = {}) => app.inject({ method: "GET", url, headers });
    const list = await get(`/api/v3/stories?ids=${kept.publicId},${randomUUID()}`);
    assert.equal(list.statusCode, 200, list.body);
    assert.equal(list.json().items[0].id, kept.publicId);
    assert.equal(list.json().unavailable_ids.length, 1);
    assert.equal((await get(`/api/v3/stories?ids=${kept.publicId}`, { "if-none-match": "x" })).statusCode, 200);
    const again = await get(`/api/v3/stories?ids=${kept.publicId}`);
    assert.equal((await get(`/api/v3/stories?ids=${kept.publicId}`, { "if-none-match": again.headers.etag as string })).statusCode, 304);
    for (const bad of ["", "?ids=", `?ids=${Array.from({ length: 61 }, () => randomUUID()).join(",")}`, "?ids=a%20b", "?ids=a&ids=b", "?ids=a&page=2"])
      assert.equal((await get(`/api/v3/stories${bad}`)).statusCode, 400, bad);
    const one = await get(`/api/v3/stories/${kept.publicId}`);
    assert.equal(one.statusCode, 200, one.body);
    assert.equal(one.json().developments.length, 3);
    const moved = await get(`/api/v3/stories/${merged.publicId}`);
    assert.deepEqual([moved.statusCode, moved.headers.location], [308, `/api/v3/stories/${kept.publicId}`]);
    const calendar = await get("/api/v3/milestones");
    assert.equal(calendar.statusCode, 200, calendar.body);
    for (const bad of ["days=0", "days=181", "limit=0", "limit=101", "from=2026-12-22"])
      assert.equal((await get(`/api/v3/milestones?${bad}`)).statusCode, 400, bad);
  } finally {
    await app.close();
  }
});
