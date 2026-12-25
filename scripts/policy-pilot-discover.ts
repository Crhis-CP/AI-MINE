// Dry-run discovery for one restart-pilot policy source (法规线重启设计 §5–§6). Prints what the list and its newest
// documents give; stores nothing, opens no database connection, calls no model. The list goes through the collector's own
// reader, a document and its annexes through the archive stage's identity selectors, printed facts, reading and gate.
// Every host's robots.txt is read first, and what it disallows is not read. Requests to one host are at least 3 seconds
// apart, more where robots.txt or the source's own registration asks for it.
//   node scripts/policy-pilot-discover.ts --source CN-002 [--detail 2] [--since 2026-10-01]      N ≤ 5 documents
//   node scripts/policy-pilot-discover.ts --pilot [--detail 1]      every configured pilot source, one after another
import { setTimeout as delay } from "node:timers/promises";
import { ALL_POLICY_SOURCES, POLICY_PILOT, type PolicySource, policySourceHosts } from "@amp/industry/policy-sources";
import { SITE } from "@amp/industry/site";
import { readingThrough } from "@amp/backend/acquisition/crawl";
import { type GuardedFetchOptions, type GuardedResponse, guardedFetch } from "@amp/backend/lib/http-fetch";
import { SourceCrawlProfile } from "@amp/backend/sources/config-keys";
import { fetchJsonList } from "@amp/backend/sources/json-list";
import { fetchRss } from "@amp/backend/sources/rss";
import { allowed, fetchWebList } from "@amp/backend/sources/web-list";
import { formUrls, throughForms } from "@amp/backend/sources/form-address";
import { type Candidate, FetchError, type SourceRow } from "../packages/backend/src/sources/types.ts";
import { fetchRobots, parseRobots, type RobotsRules, robotsAllows, robotsText } from "../packages/backend/src/acquisition/robots.ts";
import { PolicyAutomationProfile } from "../modules/policy/backend/core/automation-profile.ts";
import { decodeOriginal, readingNotices } from "../modules/policy/backend/core/extraction-parse.ts";
import { loadPolicyDocument, readPolicyIdentityFields } from "../modules/policy/backend/core/identity-fields.ts";
import { classifyInstrument } from "../modules/policy/backend/core/instrument-gate.ts";
import { asPrinted, readPrintedFacts } from "../modules/policy/backend/core/printed-facts.ts";
import { splitProvisions } from "../modules/policy/backend/core/provisions.ts";
import { pageFiles, readDocument, type SourceFile } from "../modules/policy/backend/pipeline/reading/document.ts";

class Usage extends Error {}
export function parseDiscoverArgs(args: string[]) {
  const options = { ids: [] as string[], detail: 0, since: null as string | null };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--pilot") {
      options.ids.push(...POLICY_PILOT.flatMap((p) => (p.sourceId && ALL_POLICY_SOURCES.find((s) => s.id === p.sourceId)?.collect ? [p.sourceId] : [])));
      continue;
    }
    const value = args[++i];
    if (value === undefined) throw new Usage(`${flag} needs a value`);
    if (flag === "--source") options.ids.push(...value.split(","));
    else if (flag === "--detail") {
      if (!/^[0-5]$/.test(value)) throw new Usage("--detail takes 0 to 5");
      options.detail = Number(value);
    } else if (flag === "--since") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Usage("--since takes YYYY-MM-DD");
      options.since = value;
    } else throw new Usage(`unknown argument ${flag}`);
  }
  if (!options.ids.length) throw new Usage("usage: --source CN-002 [--detail N] [--since YYYY-MM-DD] | --pilot");
  for (const id of options.ids) if (!ALL_POLICY_SOURCES.some((s) => s.id === id)) throw new Usage(`${id} is not a registered policy source`);
  return { ...options, ids: [...new Set(options.ids)] };
}

const sourceRow = (entry: PolicySource): SourceRow => ({
  id: `policy-${entry.id.toLowerCase()}`,
  name: entry.name.zh,
  kind: entry.collect!.kind,
  config: entry.collect!.config,
  tier: "T1",
  participation_mode: "editorial",
  lane: "policy",
  first_party: true,
  interval_minutes: 360,
  enabled: false,
  cursor: null,
  fail_count: 0,
});

type Get = (url: string, options: GuardedFetchOptions) => Promise<GuardedResponse>;
const GAP_MS = 3000;
/** Annexes and pictures of one document a dry run fetches; the archive takes as many as the source allows. */
const FILES = 5;
class RobotsDisallowed extends Error {}

/** What is kept from one source to the next of a run: a host's rules (null where it has none) and when it may be asked again. */
const rulesOf = new Map<string, RobotsRules | null>(),
  readyAt = new Map<string, number>();
async function paced(get: Get, url: string, options: GuardedFetchOptions, gapMs: number): Promise<GuardedResponse> {
  const { host } = new URL(url);
  await delay(Math.max(0, (readyAt.get(host) ?? 0) - Date.now()));
  try {
    return await get(url, options);
  } finally {
    readyAt.set(host, Date.now() + gapMs);
  }
}
async function robotsOf(get: Get, url: string): Promise<RobotsRules | null> {
  const { origin } = new URL(url);
  if (!rulesOf.has(origin)) {
    const res = await fetchRobots(origin, (target) => paced(get, target, { timeoutMs: 20_000, followRedirects: false }, GAP_MS)),
      text = res && robotsText(res);
    if (text === null) throw new Error(`robots.txt HTTP ${res?.status ?? "redirect to another host"}; not reading ${origin}`);
    rulesOf.set(origin, text ? parseRobots(text, SITE.crawlerName) : null);
  }
  return rulesOf.get(origin)!;
}
/** `get`, asking each host's robots.txt first and no sooner than it, the source or this script allows. */
const politely =
  (get: Get, sourceGapMs: number): Get =>
  async (url, options) => {
    const rules = await robotsOf(get, url);
    if (rules && !robotsAllows(rules, url)) throw new RobotsDisallowed(url);
    return paced(get, url, options, Math.max(GAP_MS, sourceGapMs, rules?.delayMs ?? 0));
  };

/** One document as the archive stage would take it, with what readers would be told of it. */
export async function readOriginal(url: string, entry: PolicySource, profile: PolicyAutomationProfile, get: Get, most = FILES) {
  const { config } = entry.collect!,
    through = throughForms(config, get),
    limits = { maxBytes: profile.extraction.maxBytes, maxRedirects: 0, timeoutMs: 20_000 };
  const page = await through(url, limits);
  if (page.status !== 200) return { url, status: `http_${page.status}` };
  const mediaType = page.headers.get("content-type"),
    $ = loadPolicyDocument(decodeOriginal(page.body, mediaType), mediaType),
    fields = readPolicyIdentityFields($, profile),
    told = asPrinted(
      {
        originalTitle: fields.title.raw,
        documentNumber: fields.number?.raw ?? null,
        authority: profile.identity.authority.value,
        documentType: profile.identity.documentType?.value ?? null,
        officialUrl: url,
      },
      readPrintedFacts($, profile.printed, url),
      { forms: formUrls(config), register: profile.officialRole.evidenceUrl },
    );
  const original = { url, sha256: null, body: page.body, mediaType, reason: null, attachment: false, state: "acquired" } satisfies SourceFile;
  const { annexes, pictures } = pageFiles(original, profile.extraction),
    wanted = [...annexes, ...pictures],
    files = [];
  const resources: SourceFile[] = [original];
  for (const address of wanted.slice(0, most)) {
    if (!policySourceHosts(entry).includes(new URL(address).hostname)) {
      files.push({ url: address, status: "outside_permission_scope" });
      continue;
    }
    try {
      const file = await through(address, limits),
        acquired = file.status === 200 && file.body.length > 0,
        type = file.headers.get("content-type");
      files.push({ url: address, status: acquired ? "ok" : `http_${file.status}`, bytes: file.body.length, mediaType: type });
      resources.push({ ...original, url: address, attachment: true, required: false, ...(acquired ? { body: file.body, mediaType: type } : { body: null }) });
    } catch (error) {
      files.push({ url: address, status: error instanceof RobotsDisallowed ? "robots_disallowed" : (error as Error).message });
    }
  }
  const reading = await readDocument({ revisionId: "dry-run", language: profile.language, title: fields.title.raw, resources }, profile.extraction),
    texts = reading.resources.flatMap(({ nodes }) => nodes.map((node) => node.text)),
    split = splitProvisions(texts, { language: profile.language });
  const gate = classifyInstrument({
    title: told.originalTitle,
    number: told.documentNumber,
    issuer: told.issuer,
    text: texts.join("\n"),
    documentType: told.instrumentType,
    language: profile.language,
    jurisdiction: entry.jurisdiction,
  });
  return {
    url,
    status: "identity_ok",
    archived: { title: fields.title.raw, number: fields.number?.raw ?? null, version: fields.version?.raw ?? null, marker: fields.marker.raw },
    told: {
      title: told.originalTitle,
      number: told.documentNumber,
      issuer: told.issuer,
      authority: told.authority,
      type: told.instrumentType,
      link: told.link,
    },
    files: { listed: annexes.length, pictures: pictures.length, read: files },
    reading: {
      state: reading.state,
      gaps: reading.resources.flatMap(({ gaps }) => gaps),
      notices: readingNotices(reading),
      chars: texts.reduce((sum, text) => sum + text.length, 0),
      provisions: split.provisions.length,
      numbering: split.numbering,
    },
    gate: { publishable: gate.publishable, reason: gate.reason, detail: gate.detail },
    etag: page.headers.get("etag"),
    lastModified: page.headers.get("last-modified"),
  };
}

/** Of what a list gives, the documents the archive would ask for. */
export const documentsOf = <T extends { url: string }>(listed: readonly T[], entry: PolicySource, profile: PolicyAutomationProfile): T[] => {
  const pattern = new RegExp(profile.officialRole.singleObjectPattern, "u"),
    row = sourceRow(entry);
  return listed.filter(({ url }) => allowed(url, row) && pattern.test(url));
};

export async function discover(entry: PolicySource, options: { detail: number; since: string | null }, get: Get = guardedFetch) {
  if (!entry.collect) return { id: entry.id, status: "not_configured", hold: entry.hold, note: "no listing configuration; see POLICY_PILOT.serverVerify" };
  const { kind, config } = entry.collect,
    row = sourceRow(entry),
    polite = politely(get, (SourceCrawlProfile.parse(config.crawlProfile ?? {}).minimumIntervalSeconds ?? 0) * 1000);
  const answers: GuardedResponse[] = [];
  const list = () =>
    readingThrough(
      async (url, asked) => {
        const answer = await polite(url, asked);
        answers.push(answer);
        return answer;
      },
      async (): Promise<Candidate[]> =>
        kind === "rss" ? (await fetchRss(row, { force: true })).candidates : kind === "json_list" ? fetchJsonList(row) : fetchWebList(row),
    );
  const listing = () => {
    const first = answers[0];
    return first
      ? {
          httpStatus: first.status,
          bytes: first.body.length,
          etag: first.headers.get("etag"),
          lastModified: first.headers.get("last-modified"),
          totalRecords: first.headers.get("x-wp-total"),
          requests: answers.length,
        }
      : null;
  };
  let candidates: Candidate[];
  try {
    candidates = await list();
  } catch (error) {
    if (error instanceof RobotsDisallowed) return { id: entry.id, status: "robots_disallowed", url: error.message };
    if (error instanceof FetchError) return { id: entry.id, status: "listing_failed", reason: error.message, listing: listing() };
    throw error;
  }
  const rules = rulesOf.get(new URL(String(config.url ?? config.feedUrl)).origin);
  const parsed = PolicyAutomationProfile.safeParse(config.policyProfile);
  const scoped = candidates.filter((c) => allowed(c.url, row));
  const documents = parsed.success ? documentsOf(scoped, entry, parsed.data) : [];
  if (config.sortByPublishedAt) documents.sort((a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0));
  const dates = documents.map((c) => c.sourceDateObservation?.raw ?? null).filter((d): d is string => !!d);
  const since = options.since ? documents.filter((c) => !c.publishedAt || c.publishedAt.toISOString().slice(0, 10) >= options.since!) : null;
  const details = [];
  if (parsed.success)
    for (const { url } of documents.slice(0, options.detail))
      try {
        details.push(await readOriginal(url, entry, parsed.data, polite));
      } catch (error) {
        details.push({
          url,
          ...(error instanceof RobotsDisallowed
            ? { status: "robots_disallowed" }
            : { status: "identity_failed", reason: error instanceof Error ? error.message : String(error) }),
        });
      }
  return {
    id: entry.id,
    status: parsed.success ? "ok" : "listing_only_no_policyProfile",
    hold: entry.hold,
    robots: rules ? `${rules.rules.length} rules` : "no robots.txt rules",
    listing: listing(),
    counts: {
      listed: candidates.length,
      inScope: scoped.length,
      officialDocuments: documents.length,
      withDate: dates.length,
      ...(since ? { since: options.since, sinceCount: since.length } : {}),
    },
    dateRange: dates.length ? { first: [...dates].sort()[0], last: [...dates].sort().at(-1) } : null,
    samples: documents.slice(0, 3).map((c) => ({ title: c.title, url: c.url, date: c.sourceDateObservation?.raw ?? null })),
    details,
  };
}

if (import.meta.main) {
  try {
    const options = parseDiscoverArgs(process.argv.slice(2));
    for (const id of options.ids) {
      const entry = ALL_POLICY_SOURCES.find((s) => s.id === id)!;
      try {
        console.log(JSON.stringify(await discover(entry, options), null, 2));
      } catch (error) {
        const cause = (error as { cause?: { code?: string; message?: string } })?.cause;
        const reason = [error instanceof Error ? error.message : String(error), cause?.code, cause?.message].filter(Boolean).join(" · ");
        console.log(JSON.stringify({ id, status: "unreachable", reason }, null, 2));
        process.exitCode = 1;
      }
    }
  } catch (error) {
    console.error(error instanceof Usage ? error.message : error);
    process.exitCode = 2;
  }
}
