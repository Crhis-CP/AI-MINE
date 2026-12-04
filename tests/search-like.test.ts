import { legacyText } from "./fixtures/reader-legacy-predicates.ts";
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql, withCustomPlans } from "@amp/backend/db";
import { loadPool, searchTerms } from "@amp/backend/publication/pool";
import { listedCondition } from "../packages/backend/src/publication/items.ts";
import { readMatcherValues, type TextMatchValues } from "../packages/backend/src/publication/mentions.ts";
import {
  bodyTextMatches,
  poolDirectTextMatches,
  publicationTextMatches,
  reportSearchTextMatches,
} from "../packages/backend/src/publication/read-predicates.ts";

// Search reads compare the stored lower-case text with LIKE, and report searches let the trigram indexes pick the
// candidate rows first (TASK-0757).
const source = `search-like-${tag()}`;
after(closeDb);
// Mixed scripts, accents, the dotted capital I, sharp s, final sigma and literal LIKE wildcards are where lower-casing
// differs most between languages and implementations.
const texts = [
  "Argentina RIGI: Salta aprueba proyecto de LITIO en el Salar",
  "刚果（金）公布铜矿项目 DRC copper mine",
  "紫金矿业 Zijin Mining reports copper project",
  "İSTANBUL ışık Straße STRASSE ΣΟΦΟΣ σοφός",
  "literal%_link and unrelatedquarryname",
  "独立金矿投产 gold mine",
  "Ñandú minería ÁRIDOS",
  "资金基金金属银行铁路",
];
const now = new Date("2026-10-12T12:00:00+08:00");

test("whatever JavaScript lower-cases, PostgreSQL's lower() leaves as it is", async () => {
  // Every code point PostgreSQL's lower() changes is one JavaScript changes too. Stored text and patterns are lower-cased
  // by JavaScript (publish.ts, mentions.ts), so lower() is the identity on both and ILIKE equals LIKE on them.
  const changed = await sql<{ cp: number }[]>`SELECT cp FROM generate_series(1, 1114111) AS cp
    WHERE cp NOT BETWEEN 55296 AND 57343 AND lower(chr(cp)) <> chr(cp)`;
  assert.ok(changed.length > 26, "the database lower-cases beyond ASCII");
  const missed = changed.map(({ cp }) => String.fromCodePoint(cp)).filter((ch) => ch.toLowerCase() === ch);
  assert.deepEqual(missed, []);
  // JavaScript's lower case is final: each character it produces is one it leaves as it is.
  for (let cp = 1; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const lower = String.fromCodePoint(cp).toLowerCase();
    for (const ch of lower) if (ch.toLowerCase() !== ch) assert.fail(`U+${cp.toString(16)} lower-cases to ${ch}, which is not final`);
  }
});

test("on stored lower-case text, every reader text predicate keeps the case-insensitive result", async () => {
  const values: TextMatchValues[] = [
    ...[
      "rigi",
      "RIGI",
      "litio salar",
      "İstanbul",
      "straße",
      "STRASSE",
      "ΣΟΦΟΣ",
      "σοφός",
      "literal%_link",
      "Ñandú",
      "áridos",
      "金",
      "铜",
      "紫金",
      "DRC",
      "copper",
    ].map((q) => readMatcherValues(null, null, [], searchTerms(q)).term0),
    ...["铜", "金", "刚果金", "紫金矿业"].map((tag) => readMatcherValues(tag, null, [], []).tagText),
  ];
  for (const match of values) {
    const rows = await sql<
      { text: string; current: boolean | null; direct: boolean | null; body: boolean | null; report: boolean; previous: boolean | null }[]
    >`
      SELECT p.search_text AS text, ${publicationTextMatches(match)} AS current, ${poolDirectTextMatches(match)} AS direct, ${bodyTextMatches(match)} AS body,
        ${reportSearchTextMatches(match, false)} AND ${reportSearchTextMatches(match, true)} AS report, (${legacyText(sql`p.search_text`, match)}) AS previous
      FROM unnest(${texts.map((text) => text.toLowerCase())}::text[]) AS p(search_text)
      CROSS JOIN LATERAL (SELECT p.search_text AS direct, p.search_text AS body) ps`;
    for (const row of rows) {
      const label = `${JSON.stringify(match.likes.concat(match.latin, match.guardLikes))} / ${row.text}`;
      assert.equal(row.current, row.previous, label);
      assert.equal(row.direct, row.previous, label);
      assert.equal(row.body, row.previous, label);
      assert.equal(row.report, !!row.previous, label);
    }
  }
});

test("terms carry index candidates only when every needle narrows a trigram lookup and no blocker is cut first", () => {
  const term = (q: string) => readMatcherValues(null, null, [], searchTerms(q)).term0;
  assert.deepEqual(term("rigi").contains, ["%rigi%"]);
  assert.deepEqual(term("literal%_link").contains, ["%literal\\%\\_link%"], "wildcards stay literal");
  assert.equal(term("ab").contains, null, "two characters make no trigram");
  assert.equal(term("铜").hasGuards, true);
  assert.equal(term("铜").contains, null, "a guarded mineral name has its blockers cut out before matching");
  for (const q of ["copper", "紫金", "刚果金", "DRC", "zijin mining", "unrelatedquarryname"]) {
    const values = term(q);
    if (values.hasGuards) assert.equal(values.contains, null, q);
    if (!values.contains) continue;
    // One candidate per like or Latin needle: whatever the exact match accepts contains it.
    assert.equal(values.contains.length, values.likes.length + values.latin.length, q);
    for (const like of values.likes) assert.ok(values.contains.includes(like), q);
  }
});

test("search results, report groups and source facets keep the same rows, and report search reads the trigram indexes", async () => {
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${source},'搜索来源','rss','{}')`;
  for (const [i, text] of texts.entries()) {
    const id = `${source}-${i}`,
      at = new Date("2026-10-01T12:00:00+08:00");
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,language,published_at,discovered_at,timeline_at,body_text,raw)
      VALUES(${id},${source},${id},${`https://example.invalid/${id}`},${text},'zh',${at},${at},${at},'fixture','{}')`;
    await sql`INSERT INTO publications(article_id,title,source_id,channel,url,published_at,discovered_at,timeline_at,sort_at,visibility,eligible,selected,tags,search_text)
      VALUES(${id},${text},${source},'news',${`https://example.invalid/${id}`},${at},${at},${at},${at},'public',true,false,${[]},${text.toLowerCase()})`;
    await sql`INSERT INTO pool_search(article_id,direct,body) VALUES(${id},${text.toLowerCase()},${`正文 ${i % 2 ? "salar" : ""} ${text}`.toLowerCase()})`;
  }
  for (const q of [
    "rigi",
    "litio salar",
    "salar",
    "copper",
    "copper project",
    "zijin",
    "straße",
    "İstanbul",
    "literal%_link",
    "unrelatedquarryname",
    "áridos",
    "金",
    "zzqx",
  ]) {
    const values = readMatcherValues(null, null, [], searchTerms(q));
    const terms = [values.term0, values.term1, values.term2, values.term3, values.term4, values.term5].filter((t) => t.active);
    const expected = (
      await sql<{ id: string }[]>`SELECT p.article_id AS id FROM publications p WHERE p.source_id=${source} AND ${listedCondition(now)} AND p.eligible
        ${terms.reduce((all, t) => sql`${all} AND (${legacyText(sql`p.search_text`, t)})`, sql``)} ORDER BY p.article_id`
    ).map((r) => r.id);
    const pool = await loadPool({ channel: "all", category: null, tag: null, source, q, now, readingGroups: "reports-v1" });
    assert.deepEqual(pool.items.map((x) => x.id).sort(), expected, q);
    assert.equal(pool.facets?.sources.find((x) => x.id === source)?.count ?? 0, expected.length, `${q} source facet`);
    const relevance = await loadPool({ channel: "all", category: null, tag: null, source, q, now, readingGroups: "reports-v1", tab: "relevance" });
    const expectedRelevance = (
      await sql<{ id: string }[]>`SELECT p.article_id AS id FROM publications p JOIN pool_search ps ON ps.article_id=p.article_id
        WHERE p.source_id=${source} AND ${listedCondition(now)} AND p.eligible
        ${terms.reduce((all, t) => sql`${all} AND (${legacyText(sql`ps.direct`, t)} OR ${legacyText(sql`ps.body`, t)})`, sql``)} ORDER BY p.article_id`
    ).map((r) => r.id);
    assert.deepEqual(relevance.items.map((x) => x.id).sort(), expectedRelevance, `${q} by relevance`);
  }
  const match = readMatcherValues(null, null, [], ["unrelatedquarryname"]).term0;
  for (const relevance of [false, true]) {
    const plan = await withCustomPlans(async (tx) => {
      // A few test rows make any index look alike: leave the planner only bitmap scans, which need an index condition.
      await tx`SET LOCAL enable_seqscan=off`;
      await tx`SET LOCAL enable_indexscan=off`;
      const rows = await tx<{ "QUERY PLAN": string }[]>`EXPLAIN (COSTS OFF) SELECT p.article_id FROM publications p
        JOIN pool_search ps ON ps.article_id=p.article_id WHERE ${reportSearchTextMatches(match, relevance)}`;
      return rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
    assert.match(plan, relevance ? /pool_search_direct_trgm_idx[\s\S]*pool_search_body_trgm_idx/ : /publications_search_trgm_idx/, plan);
  }
});
