import { legacyText } from "./fixtures/reader-legacy-predicates.ts";
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { loadPool, searchTerms } from "@amp/backend/publication/pool";
import { listedCondition } from "../packages/backend/src/publication/items.ts";
import { readMatcherValues } from "../packages/backend/src/publication/mentions.ts";
import { publicationTextMatches } from "../packages/backend/src/publication/read-predicates.ts";

// Search reads compare stored lower-case text with LIKE and narrow rows through the trigram indexes first (TASK-0753).
const source = `search-${tag()}`;
after(closeDb);
// Stored the way publish.ts stores search text: JavaScript lower-case. Mixed scripts, accents, the dotted capital I,
// sharp s, final sigma and literal LIKE wildcards are where lower-casing differs most.
const texts = [
  "Argentina RIGI: Salta aprueba proyecto de LITIO en el Salar",
  "刚果（金）公布铜矿项目 DRC copper mine",
  "紫金矿业 Zijin Mining reports copper project",
  "İSTANBUL ışık Straße STRASSE ΣΟΦΟΣ",
  "literal%_link and unrelatedquarryname",
  "独立金矿投产 gold mine",
  "Ñandú minería ÁRIDOS",
];
const now = new Date("2026-10-12T12:00:00+08:00");

test("on stored lower-case text, every reader text predicate keeps the case-insensitive result", async () => {
  const patterns = [
    "%rigi%",
    "%RIGI%",
    "%litio%",
    "%İ%",
    "%i̇stanbul%",
    "%STRASSE%",
    "%straße%",
    "%σοφος%",
    "%ΣΟΦΟΣ%",
    "%\\%\\_%",
    "%Ñandú%",
    "%áridos%",
    "%金%",
  ];
  for (const text of texts) {
    const stored = text.toLowerCase();
    for (const pattern of patterns) {
      const [row] = await sql<{ before: boolean; after: boolean }[]>`
        SELECT ${stored} ILIKE ${pattern} AS before, ${stored} LIKE ANY(ARRAY(SELECT lower(x) FROM unnest(${[pattern]}::text[]) AS x)) AS after`;
      assert.equal(row!.after, row!.before, `${stored} / ${pattern}`);
    }
  }
});

test("terms carry index candidates only when every needle can narrow a trigram lookup and no blocker is removed first", () => {
  const term = (q: string) => readMatcherValues(null, null, [], searchTerms(q)).term0;
  assert.deepEqual(term("rigi").contains, ["%rigi%"]);
  assert.equal(term("铜").contains, null, "a guarded mineral name removes blockers before matching");
  assert.equal(term("ab").contains, null, "two characters make no trigram");
  assert.equal(term("盐湖").contains, null);
  assert.ok(term("unrelatedquarryname").contains?.length);
  for (const q of ["copper", "紫金", "刚果金", "DRC"]) {
    const values = term(q);
    if (values.hasGuards) assert.equal(values.contains, null, q);
    // Every pattern the exact match uses is covered by a candidate pattern it contains.
    else if (values.contains)
      for (const like of values.likes)
        assert.ok(
          values.contains.some((c) => like.includes(c.slice(1, -1))),
          q,
        );
  }
});

test("search results, report groups and source facets are the same with the candidate narrowing", async () => {
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${source},'搜索来源','rss','{}')`;
  for (const [i, text] of texts.entries()) {
    const id = `${source}-${i}`,
      at = new Date("2026-10-01T12:00:00+08:00");
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,language,published_at,discovered_at,timeline_at,body_text,raw)
      VALUES(${id},${source},${id},${`https://example.invalid/${id}`},${text},'zh',${at},${at},${at},'fixture','{}')`;
    await sql`INSERT INTO publications(article_id,title,source_id,channel,url,published_at,discovered_at,timeline_at,sort_at,visibility,eligible,selected,tags,search_text)
      VALUES(${id},${text},${source},'news',${`https://example.invalid/${id}`},${at},${at},${at},${at},'public',true,false,${[]},${text.toLowerCase()})`;
    await sql`INSERT INTO pool_search(article_id,direct,body) VALUES(${id},${text.toLowerCase()},${`正文 ${text}`.toLowerCase()})`;
  }
  for (const q of ["rigi", "litio salar", "copper", "copper project", "zijin", "straße", "literal%_link", "unrelatedquarryname", "áridos", "zzqx"]) {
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
  // The reader predicate itself, outside the pool, on the same rows.
  const direct = await sql<{ id: string }[]>`SELECT p.article_id AS id FROM publications p WHERE p.source_id=${source}
    AND ${publicationTextMatches(readMatcherValues(null, null, [], ["salta"]).term0)}`;
  assert.deepEqual(
    direct.map((r) => r.id),
    [`${source}-0`],
  );
});
