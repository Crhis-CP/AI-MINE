// TASK-0798: the reading page's three side lists as /api/v3 reads. Each equals the old /api/site read with the item
// page's filters (none), under v3 names; a cursor binds its list and the revision it was read at.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { closeDb, sql } from "@amp/backend/db";
import { loadGroupReports } from "@amp/backend/publication/groups";
import { loadReportGroupReports } from "@amp/backend/publication/report-group-reading";
import { loadStoryFollowups } from "@amp/backend/publication/followups";
import { v3FactReports, v3ReportGroupReports, v3StoryFollowups } from "@amp/backend/publication/v3-group-lists";
import { V3ReadError } from "@amp/backend/publication/v3-error";
import { InvalidCursorError, encodeCursor } from "@amp/backend/lib/cursor";
import { V3GroupReports, V3StoryFollowups } from "@amp/contracts/http/v3";
import { promptVersion } from "../packages/backend/src/editorial/prompts.ts";
import { grantDateFixture } from "./source-date-fixture.ts";

after(closeDb);
const now = new Date("2026-10-26T12:00:00Z");
const NONE = { channel: "all" as const, category: null, tag: null, topic: null, topicTags: null, scope: "all" as const };

/** Three public reports from three outlets; `group` folds them into one reading group, `story` into one event. */
async function fixture(opts: { group?: boolean; story?: boolean }) {
  const key = `v3-lists-${tag()}`,
    groupId = randomUUID(),
    ids: string[] = [],
    sources: string[] = [];
  for (let n = 0; n < 3; n++) {
    const source = `${key}-s${n}`;
    await sql`INSERT INTO sources(id,name,kind,config,participation_mode) VALUES(${source},${source},'rss','{}','editorial')`;
    await grantDateFixture(source, ["https://example.invalid/article"]);
    sources.push(source);
    const id = `${key}-${n}`,
      at = new Date(now.getTime() - (n + 1) * 60000),
      url = `https://example.invalid/${id}`,
      title = `合成同阶段矿业报道 第${n + 1}篇`;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,language,body_text,raw)
      VALUES(${id},${source},${id},${url},${title},${at},${at},'zh','合成正文','{}')`;
    await sql`INSERT INTO publications(article_id,title,summary,source_id,channel,url,discovered_at,timeline_at,sort_at,visibility,eligible,selected,tags,representative_priority)
      VALUES(${id},${title},'合成公开导读',${source},'news',${url},${at},${at},${at},'public',true,${n === 0},${[key, "铜"]},${n === 0 ? 0 : 3})`;
    ids.push(id);
  }
  if (opts.group) {
    const binding = (n: number) => ({
      articleId: ids[n]!,
      sourceId: sources[n]!,
      materialRevision: 1,
      contentHash: "a".repeat(64),
      sourceDateVersion: 0,
      permissionVersion: 1,
      manualStateHash: "b".repeat(64),
    });
    for (const [n, id] of ids.entries())
      await sql`INSERT INTO publication.report_group_members(lane,article_id,group_id,anchor_article_id,article_binding,anchor_binding,article_publication_revision,anchor_publication_revision,recipe,input_fingerprint)
        VALUES('news',${id},${groupId},${ids[0]!},${sql.json(binding(n))},${sql.json(binding(0))},1,1,${promptVersion("report-group-identity")},${"c".repeat(64)})`;
  }
  let storyId = "",
    factIds: string[] = [];
  if (opts.story) {
    storyId = randomUUID();
    const [story] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${storyId},'合成事件') RETURNING id`;
    factIds = [`${key}-f0`, `${key}-f1`];
    const facts: number[] = [];
    for (const [n, factId] of factIds.entries()) {
      const [fact] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES(${factId},${story!.id},${`进展 ${n + 1}`}) RETURNING id`;
      facts.push(fact!.id);
    }
    for (const [n, id] of ids.entries()) {
      const fact = facts[n === 2 ? 1 : 0]!;
      await sql`UPDATE publications SET story_id=${story!.id},fact_id=${fact} WHERE article_id=${id}`;
      await sql`INSERT INTO fact_articles(fact_id,article_id,manual) VALUES(${fact},${id},true)`;
    }
  }
  return { key, groupId, ids, storyId, factIds };
}

const asV3 = (r: Awaited<ReturnType<typeof loadGroupReports>> & { kind: "ok" }) =>
  r.body.reports.map((x) => ({
    id: x.id,
    title: x.title,
    guide: x.summary,
    publisher: { id: x.source.id, name: x.source.name, first_party: x.source.firstParty },
    source_kind: x.source.kind,
    published_time: x.sourceTime ?? null,
    timeline_at: x.timelineAt,
    original_url: x.originalUrl,
    featured: x.selected,
  }));

test("reading-group reports page like the site list and bind their group and revision", async () => {
  const f = await fixture({ group: true });
  const site = await loadReportGroupReports(
    { ...NONE, readingGroups: "reports-v1", reportGroupId: f.groupId, q: null, tab: "time", cursor: null, take: 40, revision: null },
    now,
  );
  assert.equal(site.kind, "ok");
  if (site.kind !== "ok") return;
  assert.equal(site.body.reports.length, 2, "the other sources of the group, as the site lists them");
  const first = V3GroupReports.parse(await v3ReportGroupReports(f.groupId, { limit: 1 }, now));
  assert.equal(first.group_id, f.groupId);
  assert.equal(first.reports.length, 1);
  assert.ok(first.next_cursor);
  const second = V3GroupReports.parse(await v3ReportGroupReports(f.groupId, { limit: 1, cursor: first.next_cursor! }, now));
  assert.equal(second.next_cursor, null);
  assert.deepEqual([...first.reports, ...second.reports], asV3(site as never), "the two pages are the site list, renamed");

  const other = await fixture({ group: true });
  await assert.rejects(
    v3ReportGroupReports(other.groupId, { limit: 2, cursor: first.next_cursor! }, now),
    InvalidCursorError,
    "a cursor pages only its own group",
  );
  // A member leaves between the pages: the next page says the group changed instead of mixing two versions.
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${f.ids[2]!}`;
  await assert.rejects(
    v3ReportGroupReports(f.groupId, { limit: 1, cursor: first.next_cursor! }, now),
    (e: unknown) => e instanceof V3ReadError && e.status === 409 && e.code === "group_changed",
  );
  assert.equal(await v3ReportGroupReports(randomUUID(), { limit: 2 }, now), null);
  assert.equal(await v3ReportGroupReports("not-a-uuid", { limit: 2 }, now), null);
});

test("fact reports and event followups equal the site reads under v3 names", async () => {
  const f = await fixture({ story: true });
  const site = await loadGroupReports({ factPublicId: f.factIds[0]!, ...NONE, cursor: null, take: 40, revision: null }, now);
  assert.equal(site.kind, "ok");
  const v3 = V3GroupReports.parse(await v3FactReports(f.factIds[0]!, { limit: 40 }, now));
  assert.deepEqual(v3.reports, asV3(site as never));
  assert.ok(v3.reports.length > 0);
  await assert.rejects(
    v3FactReports(f.factIds[1]!, { limit: 40, cursor: encodeCursor("v3-group", { k: "fact", g: f.factIds[0], c: "x", r: "y" }) }, now),
    InvalidCursorError,
  );
  assert.equal(await v3FactReports(`${f.key}-missing`, { limit: 40 }, now), null);

  const followups = await loadStoryFollowups(f.storyId);
  const v3f = V3StoryFollowups.parse(await v3StoryFollowups(f.storyId, now));
  assert.equal(v3f.story_id, f.storyId);
  assert.equal(v3f.more, followups!.more);
  assert.deepEqual(
    v3f.items,
    followups!.items.map((x) => ({
      fact_id: x.factId,
      item: {
        id: x.representative.id,
        title: x.representative.title,
        guide: x.representative.summary ?? null,
        publisher_name: x.representative.source.name,
        timeline_at: x.representative.timelineAt,
        published_time: x.representative.sourceTime ?? null,
      },
    })),
  );
  assert.equal(v3f.items.length, 2);
  assert.equal(await v3StoryFollowups(randomUUID(), now), null);
});
