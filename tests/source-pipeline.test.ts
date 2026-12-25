import "./setup.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { after, test } from "node:test";
import { config } from "@amp/backend/config";
import { sql, closeDb } from "@amp/backend/db";
import { stopBoss } from "@amp/backend/jobs/queue";
import { createSource, sourceDetail, updateSource } from "@amp/backend/admin/sources";
import { previewSource } from "@amp/backend/sources/preview";
import { noiseFiltered } from "@amp/backend/sources/collect";
import { assertSupportedConfig } from "@amp/backend/sources/config-keys";
import { changeOwnerLaneControls, listLaneControls } from "@amp/backend/operations/lane-controls";
import {
  PIPELINE_ACTOR,
  probeDueCandidates,
  repairRunning,
  reviewTrials,
  runSourcePipeline,
  importCandidates,
  trialVerdict,
  pipelineWeeklyLine,
} from "@amp/backend/source-pipeline/run";
import { attemptsFor, guessListConfig, judgePreview, probeCandidate } from "@amp/backend/source-pipeline/probe";
import { catalogueProblems } from "@amp/industry/source-candidates";
import { matchesLexicon, retryAfterDays } from "@amp/industry/source-pipeline";

config.allowPrivateNetworkFetch = true;
const day = 86400_000;
const recent = (d: number) => new Date(Date.now() - d * day).toUTCString();
const feed = `<?xml version="1.0"?><rss version="2.0"><channel><title>Minería</title>${[1, 2, 3, 4, 5]
  .map(
    (i) =>
      `<item><title>Nuevo proyecto de litio número ${i} en Salta</title><link>http://127.0.0.1:PORT/nota-${i}</link><pubDate>${recent(i)}</pubDate><description>Exploración minera</description></item>`,
  )
  .join("")}</channel></rss>`;
const server = createServer((req, res) => {
  const port = (server.address() as { port: number }).port;
  if (req.url === "/robots.txt") {
    res.setHeader("content-type", "text/plain");
    return res.end("User-agent: *\nAllow: /");
  }
  // A list without dates whose article pages carry article:published_time on only two of ten articles.
  if (req.url === "/lista") {
    res.setHeader("content-type", "text/html");
    return res.end(
      `<html><body>${Array.from({ length: 10 }, (_, i) => `<article class="nota"><h2><a href="/art/${i}">Nueva exploración minera de litio número ${i} en Salta</a></h2></article>`).join("")}</body></html>`,
    );
  }
  if (req.url?.startsWith("/art/")) {
    res.setHeader("content-type", "text/html");
    const i = Number(req.url.slice(5));
    return res.end(
      `<html><head>${i < 2 ? `<meta property="article:published_time" content="${new Date(Date.now() - day).toISOString()}">` : ""}</head><body>Nota</body></html>`,
    );
  }
  if (req.url === "/feed" || req.url === "/feed-b" || req.url === "/feed-c") {
    res.setHeader("content-type", "application/rss+xml");
    return res.end(feed.replaceAll("PORT", String(port)));
  }
  // Sites of their own: each declares its own feed.
  if (req.url === "/sitio-b" || req.url === "/sitio-c") {
    res.setHeader("content-type", "text/html");
    return res.end(`<html><head><link rel="alternate" type="application/rss+xml" href="/feed-${req.url.slice(-1)}"></head><body>Noticias</body></html>`);
  }
  res.setHeader("content-type", "text/html");
  res.end('<html><head><link rel="alternate" type="application/rss+xml" href="/feed"></head><body>Noticias</body></html>');
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await stopBoss();
  await closeDb();
});

test("a candidate file is checked field by field before anything is imported", async () => {
  assert.deepEqual(
    catalogueProblems([{ country: "AR", candidates: [{ url: "https://x.ar/n", name: "x", region: "AR-A", publisher: "media", language: "es" }] }]),
    [],
  );
  const twice = { url: "https://www.x.ar/n/", name: "y", region: "AR", publisher: "government" as const, language: "es" };
  assert.match(catalogueProblems([{ country: "AR", candidates: [twice, { ...twice, url: "http://x.ar/n" }] }])[0]!, /same URL/);
  await assert.rejects(importCandidates({ country: "AR", candidates: [{ ...twice, publisher: "blog" as never }] }, { apply: true }), /publisher/);
  assert.deepEqual(
    catalogueProblems([{ country: "AR", candidates: [{ url: "ftp://x", name: "x", region: "CL", publisher: "media", language: "es" }] }]).length,
    2,
  );
});

test("the mining lexicon matches whole words in Spanish, English and Chinese", () => {
  assert.ok(matchesLexicon("mining", "La Minería argentina crece"));
  assert.ok(matchesLexicon("mining", "Proyecto de LITIO en el salar"));
  assert.ok(matchesLexicon("mining", "Copper output rises"));
  assert.ok(matchesLexicon("mining", "阿根廷锂矿项目"));
  assert.ok(!matchesLexicon("mining", "El gobierno determina la agenda de turismo"));
  assert.ok(!matchesLexicon("mining", "Partido de fútbol"));
});

test("a general list keeps only mining items when the filter is set, and the key is validated", () => {
  const source = { config: { ingestNoiseFilter: { requireAnyLexicon: "mining" } } } as never;
  assert.equal(noiseFiltered({ title: "Turismo récord en Bariloche" } as never, source), true);
  assert.equal(noiseFiltered({ title: "Exportaciones de cobre", excerpt: "" } as never, source), false);
  assertSupportedConfig("rss", { feedUrl: "https://x.ar/feed", ingestNoiseFilter: { requireAnyLexicon: "mining" } });
  assert.throws(() => assertSupportedConfig("rss", { feedUrl: "https://x.ar/feed", ingestNoiseFilter: { requireAnyLexicon: "golf" } }));
});

test("the probe gate names why a preview fails", () => {
  const items = (n: number, over: Partial<{ title: string; url: string; publishedAt: string | null }> = {}) =>
    Array.from({ length: n }, (_, i) => ({
      title: `Minería: noticia número ${i}`,
      url: `https://x.ar/n/${i}`,
      publishedAt: new Date(Date.now() - i * day).toISOString(),
      ...over,
    }));
  assert.equal(judgePreview({ count: 2, items: items(2) }, "https://x.ar/").reason, "too_few_items");
  assert.equal(judgePreview({ count: 5, items: items(5, { url: "https://other.com/a" }) }, "https://x.ar/").reason, "no_config");
  assert.equal(judgePreview({ count: 5, items: items(5, { publishedAt: null }) }, "https://x.ar/").reason, "no_config");
  assert.equal(judgePreview({ count: 5, items: items(5, { publishedAt: "2020-01-01T00:00:00Z" }) }, "https://x.ar/").reason, "stale");
  assert.equal(judgePreview({ count: 5, items: items(5, { title: "Partido de fútbol del domingo" }) }, "https://x.ar/").reason, "off_topic");
  const ok = judgePreview({ count: 5, items: items(5) }, "https://www.x.ar/");
  assert.equal(ok.reason, null);
  assert.equal(ok.metrics.relevance, 1);
  assert.equal(retryAfterDays("unreachable", 1), 1);
  assert.equal(retryAfterDays("unreachable", 9), 30);
  assert.equal(retryAfterDays("no_config", 1), null);
});

test("attempts: reviewer config, declared feeds, platform template and WordPress feeds, best first", () => {
  const html = `<html><head><link rel="alternate" type="application/rss+xml" href="/feed/"><link rel="alternate" type="application/rss+xml" href="/comments/feed/"></head>
    <body><img src="/wp-content/x.png"></body></html>`;
  const attempts = attemptsFor(
    { id: "c1", url: "https://www.argentina.gob.ar/economia/mineria/noticias", name: "x", language: "es", hint: {} },
    { url: "https://www.argentina.gob.ar/economia/mineria/noticias", contentType: "text/html", body: html },
  );
  assert.deepEqual(
    attempts.map((a) => a.origin),
    ["declared-feed", "template:argentina.gob.ar news list", "wordpress"],
  );
  // Items sit inside one generic wrapper next to a menu of long section links: the item is the block with one headline.
  const menu = `<ul class="menu">${["energia", "mineria", "petroleo"].map((s) => `<li class="menu-item"><a href="/${s}/">Sección completa de ${s} y más</a></li>`).join("")}</ul>`;
  const list = `<html><body>${menu}<div class="widget-container">${Array.from({ length: 6 }, (_, i) => `<article class="post nota"><a class="cat" href="/energia/">Energía</a><a href="/nota/${i}"><img src="x.png"></a><h2><a href="/nota/${i}">Una noticia larga de minería número ${i}</a></h2><time datetime="2026-11-0${i + 1}">x</time></article>`).join("")}</div></body></html>`;
  const guessed = guessListConfig(list, "https://diario.ar/mineria", "es")!;
  assert.equal(guessed.itemSelector, "article.post.nota");
  assert.equal(guessed.linkSelector, "h2 a[href]");
  assert.equal(guessed.publishedAtSelector, "time");
});

test("trial verdicts wait, reject or pass", () => {
  const base = { runs: 100, ok: 98, new_items: 6, dated: 6, items: 30, days: 8, per_day: 1 };
  assert.equal(trialVerdict({ ...base, days: 3 }), "wait");
  assert.equal(trialVerdict({ ...base, ok: 50 }), "unstable");
  assert.equal(trialVerdict({ ...base, new_items: 0 }), "wait");
  assert.equal(trialVerdict({ ...base, new_items: 0, days: 22 }), "silent");
  assert.equal(trialVerdict({ ...base, dated: 1 }), "undated");
  assert.equal(trialVerdict(base), null);
});

test("pipeline: off does nothing; trial probes and runs isolated; on promotes; a person's edit releases", async () => {
  assert.deepEqual(await runSourcePipeline(), { mode: "off" });
  assert.equal((await sql`SELECT count(*)::int AS n FROM sources.source_candidates`)[0]!.n, 0);
  assert.equal(await pipelineWeeklyLine(new Date(Date.now() - 7 * day)), null);

  await sql`INSERT INTO settings (key, value, updated_by) VALUES ('sources.pipeline', ${sql.json("trial")}, 'test')`;
  const entry = { url: `${origin}/noticias`, name: "合成阿根廷矿业新闻", region: "AR-A", publisher: "media" as const, language: "es" };
  const file = (...candidates: (typeof entry)[]) => ({ country: "AR", candidates });
  assert.deepEqual(await importCandidates(file(entry), { apply: false }), {
    country: "AR",
    added: 1,
    changed: 0,
    unchanged: 0,
    conflicts: [],
    retired: 0,
    apply: false,
  });
  assert.equal((await sql`SELECT count(*)::int AS n FROM sources.source_candidates`)[0]!.n, 0);
  assert.equal((await importCandidates(file(entry), { apply: true })).added, 1);
  assert.equal((await importCandidates(file(entry), { apply: true })).unchanged, 1);
  const first = await probeDueCandidates(5);
  assert.deepEqual(first, { trial: 1 }, JSON.stringify(await sql`SELECT state,reason,next_probe_at,last_probe FROM sources.source_candidates`));
  const [candidate] = await sql<
    { id: string; state: string; source_id: string; last_probe: { origin: string; filtered: boolean } }[]
  >`SELECT * FROM sources.source_candidates`;
  assert.equal(candidate!.state, "trial");
  assert.equal(candidate!.last_probe.origin, "declared-feed");
  assert.equal(candidate!.last_probe.filtered, false);
  const source = (await sourceDetail(candidate!.source_id))!.source;
  assert.equal(source.enabled, true);
  assert.equal(source.participation_mode, "isolated");
  assert.equal(source.jurisdiction, "AR");
  assert.deepEqual(source.tags, ["AR", "AR-A"]);
  assert.equal(source.config.feedUrl, `${origin}/feed`);

  // Eight days of collection: steady runs and new dated items.
  await sql`UPDATE sources.source_candidates SET trial_started_at=now()-interval '8 days'`;
  for (let i = 0; i < 6; i++)
    await sql`INSERT INTO fetch_runs (source_id,started_at,finished_at,status) VALUES (${source.id},now()-make_interval(days=>${i}),now(),'ok')`;
  for (let i = 0; i < 3; i++)
    await sql`INSERT INTO articles (id,source_id,identity_key,url,title,published_at,discovered_at,timeline_at)
      VALUES (${`pipe-${i}`},${source.id},${`pipe-${i}`},${`${origin}/nota-${i}`},${`Litio ${i}`},now()-interval '1 day',now()-interval '1 day',now()-interval '1 day')`;
  assert.deepEqual(await reviewTrials("trial"), { waiting: 1 });
  // A tick that started in "on" but finds the switch back at "trial" promotes nothing.
  assert.deepEqual(await reviewTrials("on"), { waiting: 1 });
  // A switch change and a promotion are ordered by the switch's row: a promotion that meets a change in progress waits for
  // it and then sees it, so nothing of a promotion is ever written (no editorial change in the audit).
  await sql`UPDATE settings SET value=${sql.json("on")} WHERE key='sources.pipeline'`;
  let commit!: () => void;
  const gate = new Promise<void>((resolve) => (commit = resolve));
  const switching = sql.begin(async (tx) => {
    await tx`UPDATE settings SET value=${tx.json("trial")} WHERE key='sources.pipeline'`;
    await gate;
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const waiting = reviewTrials("on");
  await new Promise((resolve) => setTimeout(resolve, 300));
  commit();
  await switching;
  assert.deepEqual(await waiting, { waiting: 1 });
  assert.equal((await sourceDetail(source.id))!.source.participation_mode, "isolated");
  assert.equal((await sql`SELECT state FROM sources.source_candidates`)[0]!.state, "trial");
  const editorialChanges = await sql`SELECT 1 FROM audit_log WHERE subject=${`source:${source.id}`} AND after->>'participation_mode'='editorial'`;
  assert.equal(editorialChanges.length, 0);
  await sql`UPDATE settings SET value=${sql.json("on")} WHERE key='sources.pipeline'`;
  // Paused news processing holds promotions too.
  const control = async (action: "pause" | "resume") => {
    const current = (await listLaneControls()).owner_revisions.find((r) => r.lane === "news" && r.switch === "processing")!.revision;
    await changeOwnerLaneControls(
      {
        lane: "news",
        mode: "processing",
        reason: "合成：暂停资讯加工",
        confirm_all: false,
        action,
        expected_revisions: { processing: current },
        ...(action === "pause" ? { expires_at: new Date(Date.now() + 3600_000).toISOString() } : {}),
      },
      "test",
    );
  };
  await control("pause");
  assert.deepEqual(await reviewTrials("on"), { waiting: 1 });
  await control("resume");
  // Two ticks at once promote it once.
  const ticks = await Promise.all([reviewTrials("on"), reviewTrials("on")]);
  assert.equal(
    ticks.reduce((n, t) => n + (t.promoted ?? 0), 0),
    1,
    JSON.stringify(ticks),
  );
  assert.equal((await sourceDetail(source.id))!.source.participation_mode, "editorial");
  assert.match((await pipelineWeeklyLine(new Date(Date.now() - 7 * day)))!, /已转正 1 个（本周 1 个）/);

  // The source change and the candidate's record of it commit together: when the candidate cannot be saved, the source,
  // its audit and its configuration stay as they were, and the source is still the pipeline's.
  const written = async () => {
    const [row] = await sql`SELECT s.updated_at,s.config,c.source_fingerprint,c.source_seen_at,
      (SELECT count(*)::int FROM sources.source_config_activations WHERE source_id=s.id) AS activations,
      (SELECT count(*)::int FROM audit_log WHERE subject='source:'||s.id AND action='source.update') AS updates
      FROM sources s JOIN sources.source_candidates c ON c.source_id=s.id WHERE s.id=${source.id}`;
    return { ...row };
  };
  await sql`UPDATE sources SET health='failing',last_ok_at=now()-interval '3 days' WHERE id=${source.id}`;
  await sql`CREATE FUNCTION refuse_candidate() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE 'candidate cannot be saved'; END $$`;
  await sql`CREATE TRIGGER refuse_candidate BEFORE UPDATE OF source_fingerprint ON sources.source_candidates FOR EACH ROW EXECUTE FUNCTION refuse_candidate()`;
  const beforeRepair = await written();
  const attempt = { origin: "test", kind: "rss", config: { ...source.config, ingestNoiseFilter: { requireAnyLexicon: "mining" } } };
  assert.deepEqual(await repairRunning({ probe: async () => ({ ok: true, attempt, tried: [], filtered: true }) as never }), { still_failing: 1 });
  assert.deepEqual(await written(), beforeRepair);
  const [{ succeeded }] =
    await sql`SELECT count(*)::int AS succeeded FROM sources.source_previews WHERE source_id=${source.id} AND draft_id IS NOT NULL AND status='succeeded'`;
  assert.equal(succeeded, 1, "the repair got as far as the write");
  await sql`DROP FUNCTION refuse_candidate CASCADE`;
  await sql`UPDATE sources.source_candidates SET lease_until=NULL`;

  // A repair keeps the source's place in the promotion budget.
  await sql`UPDATE sources.source_candidates SET promoted_per_day=2`;
  await sql`UPDATE sources SET health='failing',last_ok_at=now()-interval '3 days' WHERE id=${source.id}`;
  assert.deepEqual(await repairRunning(), { repaired: 1 });
  const [kept] = await sql`SELECT state,promoted_per_day,reason FROM sources.source_candidates`;
  assert.deepEqual({ ...kept }, { state: "promoted", promoted_per_day: 2, reason: "repaired" });
  await sql`UPDATE sources SET health='ok',last_ok_at=now() WHERE id=${source.id}`;

  // Two repair runs at once: only the one that takes the lease probes.
  await sql`UPDATE sources SET health='failing',last_ok_at=now()-interval '3 days' WHERE id=${source.id}`;
  let probes = 0;
  const failing = {
    probe: async () => {
      probes++;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { ok: false, reason: "no_config", tried: [] } as never;
    },
  };
  await Promise.all([repairRunning(failing), repairRunning(failing)]);
  assert.equal(probes, 1);
  await sql`UPDATE sources SET health='ok',last_ok_at=now() WHERE id=${source.id}`;
  await sql`UPDATE sources.source_candidates SET lease_until=NULL`;

  // A change nobody audited still shows: the source no longer matches what the pipeline committed, so it is let go.
  await sql`UPDATE sources SET tier='T1' WHERE id=${source.id}`;
  assert.deepEqual(await repairRunning(), {});
  await sql`UPDATE sources SET health='failing',last_ok_at=now()-interval '3 days' WHERE id=${source.id}`;
  assert.deepEqual(await repairRunning(), { released: 1 });
  await sql`UPDATE sources SET tier='T2' WHERE id=${source.id}`;
  await sql`UPDATE sources.source_candidates SET state='promoted'`;

  // A person's change set back later, then pushed out of the recent history by other rows: the history no longer reaches
  // the pipeline's last write, so a person's change cannot be ruled out and the pipeline lets go.
  for (const tier of ["T1", "T2"]) {
    const before = (await sourceDetail(source.id))!.source;
    await updateSource(source.id, { version: new Date(before.updated_at).toISOString(), patch: { tier }, reason: "人工调整" }, "owner:test");
  }
  for (let i = 0; i < 20; i++)
    await sql`INSERT INTO audit_log (actor,action,subject,created_at) VALUES (${PIPELINE_ACTOR},'source.preview',${`source:${source.id}`},now()+make_interval(secs=>${i + 1}))`;
  assert.deepEqual(await repairRunning(), { released: 1 });
  await sql`UPDATE sources SET health='ok' WHERE id=${source.id}`;

  // A person pauses it: the pipeline lets go and never touches it again.
  const current = (await sourceDetail(source.id))!.source;
  await updateSource(source.id, { version: new Date(current.updated_at).toISOString(), patch: { enabled: false }, reason: "人工暂停" }, "owner:test");
  // Promoted and then paused by a person: released at the next review, out of the budget.
  await sql`UPDATE sources.source_candidates SET state='promoted'`;
  assert.deepEqual(await reviewTrials("on"), { released: 1 });
  assert.equal((await sourceDetail(source.id))!.source.enabled, false);
  const actors = (await sql<{ actor: string }[]>`SELECT DISTINCT actor FROM audit_log WHERE subject=${`source:${source.id}`}`).map((r) => r.actor);
  assert.deepEqual(actors.sort(), ["owner:test", PIPELINE_ACTOR].sort());
  // Back in the probe queue (parked, or re-imported), it is released rather than enabled again.
  await sql`UPDATE sources.source_candidates SET state='parked',next_probe_at=now()-interval '1 minute',lease_until=NULL`;
  assert.deepEqual(await probeDueCandidates(5), { released: 1 });
  assert.equal((await sourceDetail(source.id))!.source.enabled, false);

  // Repairing keeps the source's kind: an RSS source is never offered a list configuration, and the reverse.
  const listOnly = await probeCandidate(
    { id: "kind", url: `${origin}/noticias`, name: "x", language: "es", hint: {}, kind: "web_list" },
    (draft) => previewSource(draft) as never,
  );
  assert.equal(listOnly.tried.includes("declared-feed"), false);

  // Dates read from article pages count only where a page had one: 2 of 10 is not enough.
  const twoOfTen = await probeCandidate({ id: "dates", url: `${origin}/lista`, name: "x", language: "es", hint: {} }, (draft) => previewSource(draft) as never);
  assert.equal(twoOfTen.ok, false);
  assert.equal(!twoOfTen.ok && twoOfTen.reason, "no_config");
  assert.equal("metrics" in twoOfTen && twoOfTen.metrics?.dated, 0.2);

  // A second entry reading the same feed is a duplicate; dropped from the list, it is retired.
  const other = { ...entry, url: `${origin}/otra`, name: "合成重复" };
  await importCandidates(file(entry, other), { apply: true });
  assert.deepEqual(await probeDueCandidates(5), { duplicate: 1 });
  assert.equal((await importCandidates(file(entry), { apply: true, retireMissing: true })).retired, 1);

  // A rename counts as a change in the dry run and is written; the same file again is unchanged.
  const renamed = { ...entry, name: "合成阿根廷矿业新闻（改名）" };
  assert.equal((await importCandidates(file(renamed), { apply: false })).changed, 1);
  assert.equal((await importCandidates(file(renamed), { apply: true })).changed, 1);
  assert.equal((await importCandidates(file(renamed), { apply: true })).unchanged, 1);
  // The same URL in another country's file is a conflict, reported and left alone.
  const chile = await importCandidates({ country: "CL", candidates: [{ ...renamed, region: "CL" }] }, { apply: true });
  assert.deepEqual([chile.added, chile.changed, chile.conflicts.length], [0, 0, 1]);
  const [owner] = await sql<{ country: string; name: string }[]>`SELECT country,name FROM sources.source_candidates WHERE url=${entry.url}`;
  assert.deepEqual({ ...owner }, { country: "AR", name: renamed.name });
  // Two countries importing a new URL at the same time: one adds it, the other reports the conflict.
  const fresh = { ...entry, url: `${origin}/nuevo`, name: "合成同时导入" };
  const raced = await Promise.all([
    importCandidates({ country: "AR", candidates: [fresh] }, { apply: true }),
    importCandidates({ country: "CL", candidates: [{ ...fresh, region: "CL" }] }, { apply: true }),
  ]);
  assert.deepEqual([raced.reduce((n, r) => n + r.added, 0), raced.reduce((n, r) => n + r.conflicts.length, 0)], [1, 1], JSON.stringify(raced));
  // The same file imported twice at once: one adds, the other finds it unchanged.
  const twice = { ...entry, url: `${origin}/doble`, name: "合成重复导入" };
  const both = await Promise.all([importCandidates(file(twice), { apply: true }), importCandidates(file(twice), { apply: true })]);
  assert.deepEqual(
    [both.reduce((n, r) => n + r.added, 0), both.reduce((n, r) => n + r.changed, 0), both.reduce((n, r) => n + r.unchanged, 0)],
    [1, 0, 1],
    JSON.stringify(both),
  );

  // A tick that stopped right after creating the source left it unlinked. The candidate's own source (its id, created by
  // the pipeline, untouched since) is linked back and the trial goes on; one a person has edited is left alone.
  await sql`UPDATE sources.source_candidates SET next_probe_at='9999-01-01'`;
  const orphan = async (path: string, name: string) => {
    await importCandidates(file({ ...entry, url: `${origin}/${path}`, name }), { apply: true });
    const [row] = await sql<{ id: string }[]>`SELECT id FROM sources.source_candidates WHERE url=${`${origin}/${path}`}`;
    const id = `auto-ar-${row!.id.slice(1, 11)}`;
    const feedUrl = `${origin}/feed-${path.slice(-1)}`;
    const made = await createSource(
      {
        id,
        name,
        kind: "rss",
        config: { feedUrl },
        tier: "T2",
        participation_mode: "isolated",
        interval_minutes: 60,
        first_party: false,
        tags: ["AR", "AR-A"],
        site_fulltext: true,
        syndicate_fulltext: false,
        permission_scope: { hosts: ["127.0.0.1"], path_prefixes: ["/"], document_types: [], excluded_content: [] },
        attachments_in_scope: false,
      },
      PIPELINE_ACTOR,
      { lane: "news", profile: { jurisdiction: "AR", language: "es" } },
    );
    assert.equal(made.created, true);
    return id;
  };
  const own = await orphan("sitio-b", "合成孤儿信源");
  assert.deepEqual(await probeDueCandidates(5), { trial: 1 });
  const [linked] = await sql<{ state: string; source_id: string }[]>`SELECT state,source_id FROM sources.source_candidates WHERE url=${`${origin}/sitio-b`}`;
  assert.deepEqual({ ...linked }, { state: "trial", source_id: own });
  assert.equal((await sourceDetail(own))!.source.enabled, true);
  const touched = await orphan("sitio-c", "合成人工改过的孤儿");
  const before = (await sourceDetail(touched))!.source;
  await updateSource(touched, { version: new Date(before.updated_at).toISOString(), patch: { tier: "T1" }, reason: "人工调整" }, "owner:test");
  assert.deepEqual(await probeDueCandidates(5), { duplicate: 1 });
  const [unlinked] = await sql<{ source_id: string | null }[]>`SELECT source_id FROM sources.source_candidates WHERE url=${`${origin}/sitio-c`}`;
  assert.equal(unlinked!.source_id, null);
});
