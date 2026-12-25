import { relatedNewsForPolicy, cachedNewsJurisdictionCounts } from "@amp/backend/publication/news-links";
import { POLICY_MODEL_BINDING_VERSION } from "./core/quality-binding.ts";
import { currentPolicyHeads } from "./core/public-state.ts";
import { policyLanguageOrder } from "./language.ts";
import type { z } from "zod";
import { createHash } from "node:crypto";
import { Policy, PolicyCard, PolicyReadingBlock, PolicyReadingPage, type PolicyHistoryPage, PolicyJurisdiction } from "@amp/contracts/http/public";
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import { sql } from "@amp/backend/db";
import { readCurrentPublicPolicies, evaluatePublicSourcePolicy, publicProcessingAllowedBy, type PublicSourcePolicy } from "@amp/backend/admin/sources";
import { stableJson, sha256 } from "@amp/backend/lib/ids";
import { encodeCursor, decodeCursor, queryBinding } from "@amp/backend/lib/cursor";
import { decoratePolicyNavigation, decoratePolicyRelationships, readPolicyThread } from "./relations.ts";
import { readerCard, readerPolicy } from "./reader-copy.ts";
import { policyArchiveEnabled } from "./pilot.ts";
import { importanceRank, inPolicyWeek, policyListDate } from "./week.ts";
export { importanceRank, policyListDate } from "./week.ts";

export class PolicyReadError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
type Resource = { url: string; document_type: string | null; attachment: boolean };
export type Edition = {
  id: string;
  policy_id: string;
  native_expression_id: string;
  native_revision_id: string;
  source_id: string;
  permission_version: string;
  source_language: string;
  preferred_source_language: string | null;
  policy_version_id: string;
  original_content_key: string | null;
  expression_ids: string[];
  revision_ids: string[];
  public_resources: Resource[];
  basic_card: unknown;
  complete_card: unknown;
  basic_detail?: unknown;
  complete_detail?: unknown;
  /** A `detail` read leaves the blocks out and says how many there are in `block_count`; a `full` read has them. */
  reading?: Record<
    string,
    { revision: string; language: string; mode: "original" | "official_translation" | "ai_translation"; blocks: unknown[]; block_count?: number }
  >;
  quality_id: string | null;
  binding_version: string | null;
  valid_until: Date | null;
  revoked: boolean | null;
  withdrawn: boolean;
  automatic_excluded: boolean;
  released_at: Date;
  discovered_at: Date | null;
};
export type View = {
  row: Edition;
  card: PolicyCard;
  complete: boolean;
  /** Whether sentences of the original may be quoted; an interpretation is not shown without them. */
  quotable: boolean;
  readable: Record<"original" | "official_translation" | "ai_translation", boolean>;
};
const columns =
  () => sql`e.id,e.policy_id,e.native_expression_id,e.native_revision_id,e.source_id,e.permission_version,e.policy_version_id,e.original_content_key,e.source_language,e.preferred_source_language,e.expression_ids,e.revision_ids,
 e.public_resources,e.quality_id,q.binding_version,q.valid_until,q.revoked,d.withdrawn,d.automatic_excluded,e.released_at,e.discovered_at`;
const join = () => sql`FROM publication.policy_editions e JOIN publication.policy_documents d ON d.id=e.policy_id
 LEFT JOIN publication.policy_quality_windows q ON q.id=e.quality_id`;
/**
 * One request's consistent reading: a clock, and each source permission, expression head and document's language
 * views read at most once. Lists fill it a page of documents at a time with one statement per kind of row.
 */
export function context() {
  return {
    now: Date.now(),
    permissions: new Map<string, Promise<PublicSourcePolicy | null>>(),
    heads: new Map<string, Promise<string | null>>(),
    languageViews: new Map<string, Promise<View[]>>(),
  };
}
type Context = ReturnType<typeof context>;

/** Every key gets a promise before any is awaited; a failed read rejects for whoever awaits it and is never left unobserved. */
function share<T>(cache: Map<string, Promise<T>>, keys: string[], load: (missing: string[]) => Promise<Map<string, T>>, absent: T) {
  const missing = [...new Set(keys)].filter((key) => !cache.has(key));
  if (missing.length) {
    const batch = load(missing);
    for (const key of missing) {
      const value = batch.then((found) => (found.has(key) ? found.get(key)! : absent));
      value.catch(() => {});
      cache.set(key, value);
    }
  }
  return Promise.all(keys.map((key) => cache.get(key)!));
}
async function sourcePolicy(ctx: Context, sourceId: string) {
  const [policy] = await share(ctx.permissions, [sourceId], readCurrentPublicPolicies, null);
  return policy!;
}
/** Current revision per native expression, as `currentPolicyHeads` answers it, read once per request. */
async function headsFor(ctx: Context, expressionIds: string[]) {
  const heads = await share(ctx.heads, expressionIds, currentPolicyHeads, null);
  return new Map(expressionIds.map((id, i) => [id, heads[i]!]));
}
function preloadPermissions(ctx: Context, sourceIds: string[]) {
  const ids = [...new Set(sourceIds)];
  // The permission batch reads at most 100 sources; the views await these promises when they check each edition.
  for (let i = 0; i < ids.length; i += 100) void share(ctx.permissions, ids.slice(i, i + 100), readCurrentPublicPolicies, null).catch(() => {});
}

/**
 * The version of each original that readers are shown: the last one that was published, however far the work on what its
 * source prints now has come or whoever holds it up; none where its source lists the document no more. `rows` are all
 * editions of these originals, newest first.
 */
export async function shownRevisions(rows: readonly Pick<Edition, "native_expression_id" | "native_revision_id">[], ctx: Context) {
  const heads = await headsFor(
      ctx,
      rows.map((row) => row.native_expression_id),
    ),
    shown = new Map<string, string>();
  for (const { native_expression_id: original, native_revision_id: revision } of rows)
    if (heads.get(original) && !shown.has(original)) shown.set(original, revision);
  return shown;
}

type Cards = Pick<Edition, "basic_card" | "complete_card">;
type Carded = Pick<Edition, "id" | "policy_id" | "native_expression_id">;
/** One original of one document in one language: it has one current edition at a time. */
const expressionOf = (row: Carded) => `${row.policy_id}|${row.native_expression_id}`;
type Held = Cards & { id: string; contents: string };
/** The cards of each document's current editions as last read, with a hash of their contents. */
const heldCards = new Map<string, Held>();
/**
 * What is current, permitted and not withdrawn is read afresh every time. The cards, much the largest part, are
 * compared in the database with the ones held here; only those that differ are sent and checked again, so one
 * corrected by hand is shown at once.
 */
export async function withCards<T extends Carded>(rows: readonly T[]): Promise<(T & Cards)[]> {
  if (!rows.length) return [];
  const held = rows.map((row) => {
    const cards = heldCards.get(expressionOf(row));
    return cards?.id === row.id ? cards : null;
  });
  const read = await sql<Held[]>`SELECT e.id,now.contents,e.basic_card,e.complete_card
    FROM unnest(${rows.map((row) => row.id)}::text[],${held.map((cards) => cards?.contents ?? "")}::text[]) AS held(id,contents)
    JOIN publication.policy_editions e ON e.id=held.id
    CROSS JOIN LATERAL (SELECT hashtext(coalesce(e.basic_card::text,'')||'|'||coalesce(e.complete_card::text,''))::text AS contents) now
    WHERE now.contents<>held.contents`;
  const changed = new Map(read.map((cards) => [cards.id, cards]));
  return rows.map((row, i) => {
    const cards = changed.get(row.id) ?? held[i];
    if (cards) heldCards.set(expressionOf(row), cards);
    return { ...row, basic_card: cards?.basic_card ?? null, complete_card: cards?.complete_card ?? null };
  });
}
const checkedCards = new WeakMap<object, PolicyCard>();
/** A stored card as readers get it. Requests share it, so it is never written to: a copy is. */
export function cardOf(stored: unknown): PolicyCard {
  const known = checkedCards.get(stored as object);
  if (known) return known;
  const card = Object.freeze(readerCard(PolicyCard.parse(stored)));
  checkedCards.set(stored as object, card);
  return card;
}

export async function eligible(row: Edition, ctx: Context): Promise<View | null> {
  if (row.withdrawn || row.automatic_excluded) return null;
  const policy = await sourcePolicy(ctx, row.source_id);
  if (!policy) return null;
  const allowed = (capability: "public_summary" | "public_excerpt" | "public_original_fulltext" | "public_translation", resources = row.public_resources) =>
    resources.length > 0 &&
    resources.every(
      (resource) =>
        evaluatePublicSourcePolicy(
          policy,
          { source_id: row.source_id, expected_permission_version: policy.permission_version, lane: "policy", capability, resource },
          ctx.now,
        ).decision === "allow",
    );
  const main = row.public_resources.slice(0, 1),
    quotable = allowed("public_excerpt", main);
  if (!quotable && !allowed("public_summary", main)) return null;
  const originalAllowed = allowed("public_original_fulltext"),
    translationAllowed = allowed("public_translation");
  const processingAllowed = row.public_resources.map((r) => publicProcessingAllowedBy(policy, r, ctx.now)).every(Boolean);
  const expiredQuality =
    row.quality_id !== null &&
    (row.binding_version !== POLICY_MODEL_BINDING_VERSION || row.revoked || !row.valid_until || row.valid_until.getTime() <= ctx.now);
  // The interpretation is this site's own words and the sentences it quotes; the full texts have permissions of their own.
  const complete =
    !!row.complete_card && row.quality_id !== null && !expiredQuality && allowed("public_summary") && allowed("public_excerpt") && processingAllowed;
  const card = complete ? row.complete_card : row.basic_card;
  return card
    ? {
        row,
        card: cardOf(card),
        complete,
        quotable,
        readable: {
          original: originalAllowed && !expiredQuality,
          official_translation: originalAllowed && !expiredQuality,
          ai_translation: translationAllowed && processingAllowed && !expiredQuality,
        },
      }
    : null;
}
/** Evidence as readers may have it today: without its words where the original may not be quoted, whatever was allowed when they were stored. */
export const quoted = <T extends { excerpt: string | null }>(evidence: readonly T[], { quotable }: Pick<View, "quotable">): T[] =>
  evidence.map((one) => (quotable ? one : { ...one, excerpt: null }));
/** The whole record of an edition as readers are told it; its attachments are listed where the original may be quoted. */
export function recordOf(view: View): Policy {
  const record = readerPolicy(Policy.parse(view.complete ? view.row.complete_detail : view.row.basic_detail));
  return { ...record, evidence: quoted(record.evidence, view), attachment_inventory: view.quotable ? record.attachment_inventory : [] };
}
/**
 * Of editions listed newest first, the newest projection of each document's current originals: it blocks the older ones
 * even when its own qualification has expired.
 */
async function currentProjections<T extends Carded & Pick<Edition, "native_revision_id">>(rows: readonly T[], ctx: Context) {
  const shown = await shownRevisions(rows, ctx),
    newest = new Map<string, T>();
  for (const row of rows)
    if (!newest.has(expressionOf(row)) && shown.get(row.native_expression_id) === row.native_revision_id) newest.set(expressionOf(row), row);
  return [...newest.values()];
}
/** One document's readable editions, one per source language, in reading order. */
async function languageViewsOf(rows: readonly Edition[], ctx: Context) {
  const byLanguage = new Map<string, View>();
  for (const row of rows) {
    if (byLanguage.has(row.source_language)) continue;
    const view = await eligible(row, ctx);
    if (view) byLanguage.set(row.source_language, view);
  }
  const order = policyLanguageOrder(
    [...byLanguage.values()].map(({ row }) => ({ sourceLanguage: row.source_language, preferredSourceLanguage: row.preferred_source_language })),
  );
  return order.map((language) => byLanguage.get(language)!);
}
/** Language views for many documents with one editions read, one head read, one card read and one permission read per hundred sources. */
async function loadLanguageViews(ids: string[], ctx: Context, details: EditionRead) {
  const keyOf = (id: string) => `${id}:${details}`;
  const idOf = new Map(ids.map((id) => [keyOf(id), id]));
  const views = await share(
    ctx.languageViews,
    ids.map(keyOf),
    async (keys) => {
      const rows = await editionsOf(
        keys.map((key) => idOf.get(key)!),
        details,
      );
      // Start the permissions for the whole page; each document's check below then waits on them instead of querying.
      preloadPermissions(
        ctx,
        rows.map((row) => row.source_id),
      );
      const current = await currentProjections(rows, ctx);
      const carded = details === "card" ? await withCards(current.filter((row) => !row.withdrawn && !row.automatic_excluded)) : current;
      const byDocument = Map.groupBy(carded, (row) => row.policy_id);
      const found = new Map<string, View[]>();
      for (const key of keys) found.set(key, await languageViewsOf(byDocument.get(idOf.get(key)!) ?? [], ctx));
      return found;
    },
    [],
  );
  return new Map(ids.map((id, i) => [id, views[i]!]));
}
export async function currentLanguageViews(id: string, ctx: Context, details: EditionRead = "card") {
  return (await loadLanguageViews([id], ctx, details)).get(id)!;
}
/** Current language views of the given documents only, keyed by document: a reading of a few documents, never of all. */
export async function currentLanguageViewsOf(ids: string[], ctx: Context, details: EditionRead = "card") {
  const views = new Map<string, View[]>();
  for (let i = 0; i < ids.length; i += 100) for (const [id, found] of await loadLanguageViews(ids.slice(i, i + 100), ctx, details)) views.set(id, found);
  return views;
}
async function* currentViews(ctx: Context, details: EditionRead = "card") {
  // Without the cards and the text a document is a few hundred bytes; with the text it can be megabytes.
  const page = details === "card" ? 500 : 100;
  let after = "";
  while (true) {
    const documents = await sql<
      { policy_id: string }[]
    >`SELECT DISTINCT policy_id FROM publication.policy_editions WHERE policy_id>${after} ORDER BY policy_id LIMIT ${page}`;
    const views = await loadLanguageViews(
      documents.map((document) => document.policy_id),
      ctx,
      details,
    );
    for (const document of documents) {
      const view = views.get(document.policy_id)![0];
      if (view) yield view;
    }
    if (documents.length < page) return;
    after = documents.at(-1)!.policy_id;
  }
}
/**
 * Requests that arrive together share one read; nothing is kept afterwards. A request joins only a read that has not
 * started: it starts on the next turn of the event loop, after every request gathered for it has arrived, so each
 * answer includes everything committed before its request arrived, a withdrawal included, exactly as a read of its
 * own would. A request arriving once the read is under way gathers for the next one.
 */
export function gathered<T>(read: () => Promise<T>): () => Promise<T> {
  let next: Promise<T> | null = null;
  return () => {
    next ??= new Promise<void>((start) => setImmediate(start)).then(() => {
      next = null;
      return read();
    });
    return next;
  };
}
/** Every current document's first language view (a jurisdiction page asks for nine lists and the scope at once). */
export const currentSnapshot = gathered(async () => {
  const ctx = context(),
    views: View[] = [];
  for await (const view of currentViews(ctx)) views.push(view);
  return { ctx, views };
});
/** Only complete, currently qualified Chinese reading text participates; card metadata retains its independent basic-facts eligibility. */
function fullChineseMatches(view: View, query: string) {
  if (!view.complete || !view.row.reading) return false;
  for (const [expression, stream] of Object.entries(view.row.reading)) {
    if (
      !view.row.expression_ids.includes(expression) ||
      !view.row.revision_ids.includes(stream.revision) ||
      !view.readable[stream.mode] ||
      !/^zh(?:-|$)/i.test(stream.language)
    )
      continue;
    const blocks = stream.blocks.map((block) => PolicyReadingBlock.safeParse(block));
    if (blocks.some((block) => !block.success)) continue;
    if (
      blocks
        .map((block) => block.data!.text)
        .join("\n")
        .toLocaleLowerCase()
        .includes(query.toLocaleLowerCase())
    )
      return true;
  }
  return false;
}
type Filters = { q?: string; jurisdiction?: string; theme?: string; nature?: string; stage?: string; from?: string; to?: string; week?: string };
function matches(card: PolicyCard, q: Filters) {
  const date = policyListDate(card);
  return (
    (!q.q ||
      [card.title, card.original_title, card.instrument_number, card.authority.name, card.summary]
        .join(" ")
        .toLocaleLowerCase()
        .includes(q.q.toLocaleLowerCase())) &&
    (!q.jurisdiction || card.jurisdictions.some((j) => j.code === q.jurisdiction || j.parent === q.jurisdiction)) &&
    (!q.theme || card.themes.some((t) => t.code === q.theme)) &&
    (!q.nature || card.nature.code === q.nature) &&
    (!q.stage || card.legal_brief.stage === q.stage) &&
    (!q.from || (!!date && date >= q.from)) &&
    (!q.to || (!!date && date <= q.to)) &&
    (!q.week || inPolicyWeek(card, q.week))
  );
}
/** Known source publication/change dates first; unknown dates remain a separate trailing group. */
function policyOrder(card: PolicyCard) {
  const time = card.sort_time;
  return time?.local_date
    ? `1:${time.beijing_date ?? time.local_date}:${time.utc ?? ""}`
    : `0:${card.first_public_at.utc ?? card.first_public_at.local_date ?? ""}`;
}
type Listed = { key: string; card: { id: string } };
/** List order, newest first: the later order key, then the later ID. */
function listOrder(a: Listed, b: Listed): number {
  return a.key === b.key ? (a.card.id < b.card.id ? 1 : a.card.id > b.card.id ? -1 : 0) : a.key < b.key ? 1 : -1;
}

/**
 * Collects the first `keep` entries in list order with bounded memory and O(n log keep) total work: entries are
 * appended, and whenever the buffer reaches twice the bound (plus a small slack) it is sorted and cut back to `keep`.
 * Memory never exceeds 2·keep + 64 entries, and nothing is ever shifted inside the array, so a page far past the end
 * with input in reverse order costs one append per entry and one final sort (`take` returns the sorted result).
 */
export function firstListed<T extends Listed>(keep: number, items: T[] = []) {
  const cut = () => {
    items.sort(listOrder);
    if (items.length > keep) items.length = keep;
  };
  return {
    items,
    add(entry: T): void {
      items.push(entry);
      if (items.length >= 2 * keep + 64) cut();
    },
    take(): T[] {
      cut();
      return items;
    },
  };
}
/** The list key under `order=importance` (TASK-0924): importance rank first, then the date order; still newest first. */
const importanceOrder = (card: PolicyCard) => `${String(importanceRank(card)).padStart(2, "0")}:${policyOrder(card)}`;
export async function listPolicies(
  q: Filters & { order?: "date" | "importance"; page?: number; page_size?: number; cursor?: string; limit?: number },
  cursorMode = false,
) {
  // A search reads reading text; every other list filters the shared current snapshot.
  const shared = q.q ? null : await currentSnapshot();
  const ctx = shared?.ctx ?? context(),
    page = q.page ?? 1,
    size = q.page_size ?? q.limit ?? 20,
    { page: _p, page_size: _s, cursor: _c, limit: _l, order, ...filters } = q,
    orderOf = order === "importance" && !cursorMode ? importanceOrder : policyOrder;
  const binding = queryBinding(filters),
    cursor = q.cursor ? decodeCursor<{ key: string; id: string; binding: string }>("pol-list", q.cursor) : null;
  if (cursor && (cursor.binding !== binding || typeof cursor.key !== "string" || typeof cursor.id !== "string"))
    throw new PolicyReadError(400, "invalid_cursor");
  const offset = cursorMode ? 0 : (page - 1) * size,
    first = firstListed<{ card: PolicyCard; key: string }>(offset + size + 1),
    hash = createHash("sha256");
  let total = 0;
  for await (const view of shared?.views ?? currentViews(ctx, "full")) {
    const languages = await currentLanguageViews(view.card.id, ctx, filters.q ? "full" : "card");
    if (
      !languages.some(
        (language) =>
          matches(language.card, filters) || (!!filters.q && matches(language.card, { ...filters, q: undefined }) && fullChineseMatches(language, filters.q)),
      )
    )
      continue;
    hash.update(stableJson(view.card));
    total++;
    const key = orderOf(view.card);
    if (cursor && (key > cursor.key || (key === cursor.key && view.card.id >= cursor.id))) continue;
    first.add({ card: view.card, key });
  }
  // Navigation decoration writes to the cards; the snapshot's own cards stay as read.
  const items = first.take();
  const selected = items.slice(offset, offset + size).map(({ card }) => ({ ...card })),
    last = selected.at(-1),
    hasMore = items.length > offset + size;
  await decoratePolicyNavigation(selected, ctx);
  const base = { content_version: hash.digest("hex"), generated_at: new Date(ctx.now).toISOString(), items: selected };
  return cursorMode
    ? { ...base, next_cursor: hasMore && last ? encodeCursor("pol-list", { key: policyOrder(last), id: last.id, binding }) : null }
    : { ...base, page, page_size: size, total, has_more: hasMore };
}

export async function policyScope(jurisdictions = false) {
  const counts = new Map<string, number>();
  for (const view of (await currentSnapshot()).views)
    for (const code of new Set(view.card.jurisdictions.flatMap((j) => [j.code, ...(j.parent ? [j.parent] : [])])))
      counts.set(code, (counts.get(code) ?? 0) + 1);
  const jurisdiction = (j: (typeof JURISDICTIONS)[number]): z.infer<typeof PolicyJurisdiction> =>
    PolicyJurisdiction.parse({
      code: j.id,
      label: j.name_zh,
      kind: j.kind,
      ...("parent" in j && j.parent ? { parent: j.parent } : {}),
    });
  if (jurisdictions) {
    // Labels and scopes are the static dictionary; the news counts are a 60-second aggregate (TASK-0714).
    const news = await cachedNewsJurisdictionCounts();
    return JURISDICTIONS.filter((j) => j.news_scope || j.policy_scope).map((j) => ({
      ...jurisdiction(j),
      news_scope: j.news_scope,
      policy_scope: j.policy_scope,
      news_count: news.counts[j.id] ?? 0,
      policy_count: counts.get(j.id) ?? 0,
    }));
  }
  return {
    items: JURISDICTIONS.filter((j) => j.policy_scope).map((j) => ({ jurisdiction: jurisdiction(j), readable_count: counts.get(j.id) ?? 0 })),
    note: "篇数仅统计当前实际可公开文书；登记范围不代表已完成供稿。",
    // The reader notice follows the operator's restart switch, not a guess from recent activity.
    updates: policyArchiveEnabled() ? ("pilot" as const) : ("paused" as const),
  };
}
/**
 * How much of an edition a read needs: `card` the card only; `detail` the details and, of the reading text, only
 * which revision, language and mode it is and how many blocks it has; `full` the reading text itself (search and the
 * reading pages). A detail page never carries every edition's whole text through the request.
 */
export type EditionRead = "card" | "detail" | "full";
export async function editions(id: string, read: Exclude<EditionRead, "card">) {
  return editionsOf([id], read);
}
function editionsOf(ids: string[], read: EditionRead) {
  return editionRows(ids, read !== "card", read === "full");
}
/**
 * Each document's editions newest first, documents in id order; without `details` they come without their cards
 * (`withCards`), without `text` the reading text is summarised in the database.
 */
async function editionRows(ids: string[], details: boolean, text: boolean) {
  return sql<Edition[]>`SELECT ${columns()},${
    details
      ? sql`e.basic_card,e.complete_card,e.basic_detail,e.complete_detail`
      : sql`NULL AS basic_card,NULL AS complete_card,NULL AS basic_detail,NULL AS complete_detail`
  },${
    details
      ? text
        ? sql`e.reading`
        : sql`(SELECT jsonb_object_agg(r.key,(r.value-'blocks')||jsonb_build_object('blocks','[]'::jsonb,'block_count',
  CASE WHEN jsonb_typeof(r.value->'blocks')='array' THEN jsonb_array_length(r.value->'blocks') ELSE 0 END)) FROM jsonb_each(e.reading) r)`
      : sql`NULL`
  } AS reading ${join()} WHERE e.policy_id=ANY(${ids}::text[]) ORDER BY e.policy_id,e.released_at DESC,e.id DESC`;
}
/** The number of reading blocks of a stream, whichever way it was read. */
const blockCount = (stream: NonNullable<Edition["reading"]>[string]) => stream.block_count ?? stream.blocks.length;
export async function ensureDocument(id: string) {
  const [row] = await sql`SELECT id,withdrawn FROM publication.policy_documents WHERE id=${id}`;
  if (!row) throw new PolicyReadError(404, "policy_not_found");
  if (row.withdrawn) throw new PolicyReadError(410, "policy_withdrawn");
}
type DetailQuery = { policy_version_id?: string; expression_id?: string; document_revision_id?: string };
export async function policyDetail(id: string, q: DetailQuery = {}, machine = false) {
  await ensureDocument(id);
  const historical = !!q.document_revision_id,
    ctx = context();
  const candidates = historical ? await editions(id, "detail") : (await currentLanguageViews(id, ctx, "detail")).map((view) => view.row),
    shown = await shownRevisions(candidates, ctx);
  for (const row of candidates) {
    if (
      (q.policy_version_id && q.policy_version_id !== row.policy_version_id) ||
      (q.expression_id && !row.expression_ids.includes(q.expression_id)) ||
      (q.document_revision_id && !row.revision_ids.includes(q.document_revision_id))
    )
      continue;
    const view = await eligible(row, ctx);
    if (!view) continue;
    const detail = recordOf(view);
    const current = shown.get(row.native_expression_id) === row.native_revision_id;
    for (const version of detail.versions) version.current = current;
    const expression = q.expression_id
      ? detail.expressions.find((e) => e.id === q.expression_id)
      : detail.expressions.find((e) => e.id === detail.selected_expression_id);
    if (q.expression_id && !expression) continue;
    if (q.document_revision_id && expression?.document_revision_id !== q.document_revision_id) continue;
    if (expression) {
      detail.selected_expression_id = expression.id;
      detail.selected_policy_version_id = expression.policy_version_id;
      const reading = row.reading?.[expression.id];
      if (reading && view.readable[reading.mode]) {
        detail.reading = {
          mode: reading.mode,
          state: reading.mode === "original" && /^zh(?:-|$)/i.test(reading.language) ? "not_needed" : "complete",
          completeness: "complete",
          attribution: reading.mode === "ai_translation" ? "AI辅助译文" : reading.mode === "official_translation" ? "官方译文" : "原文",
          limitation: detail.reading?.limitation ?? "阅读材料不代表完整政策解读已获资格。",
          language: reading.language,
          expression_id: expression.id,
          document_revision_id: reading.revision,
          total_blocks: blockCount(reading),
          completed_blocks: blockCount(reading),
          blocks: [],
          next_cursor: machine
            ? null
            : encodeCursor("pol-body", {
                policy: id,
                version: row.policy_version_id,
                expression: expression.id,
                revision: reading.revision,
                edition: row.id,
                offset: 0,
                historical,
              }),
          redistribution: "restricted",
        };
      }
    }
    for (const expression of detail.expressions) {
      const stream = row.reading?.[expression.id];
      if (!stream || !view.readable[stream.mode]) expression.reading_state = "restricted";
    }
    if (detail.reading && !view.readable[detail.reading.mode ?? "original"]) detail.reading = null;
    if (!historical) {
      const represented = new Set(detail.expressions.map((e) => e.id));
      const languages = new Set([row.source_language]);
      for (const sibling of candidates) {
        if (languages.has(sibling.source_language)) continue;
        const other = await eligible(sibling, ctx);
        if (!other) continue;
        languages.add(sibling.source_language);
        const siblingDetail = recordOf(other);
        for (const expression of siblingDetail.expressions) {
          if (represented.has(expression.id)) continue;
          const stream = sibling.reading?.[expression.id];
          detail.expressions.push({ ...expression, reading_state: stream && other.readable[stream.mode] ? "complete" : "restricted" });
          represented.add(expression.id);
        }
        for (const version of siblingDetail.versions) {
          const existing = detail.versions.find((v) => v.id === version.id);
          if (existing) existing.expression_ids = [...new Set([...existing.expression_ids, ...version.expression_ids])];
          else detail.versions.push({ ...version, current: true });
        }
      }
    }
    // Related reports and the relations to other documents are independent reads; neither waits for the other, and
    // the relations read only the documents this one is linked to (never every current document).
    const [related] = await Promise.all([historical ? null : relatedNewsForPolicy(detail.original_url), decoratePolicyRelationships(detail, row.id, ctx)]);
    if (related) detail.related_items = related;
    return Policy.parse(detail);
  }
  throw new PolicyReadError(404, "policy_not_found");
}
export async function policyReading(id: string, q: { expression_id: string; document_revision_id: string; cursor?: string; limit: number }) {
  await ensureDocument(id);
  const token = q.cursor ? decodeCursor<Record<string, unknown>>("pol-body", q.cursor) : null;
  if (
    token &&
    (token.policy !== id ||
      token.expression !== q.expression_id ||
      token.revision !== q.document_revision_id ||
      !Number.isSafeInteger(token.offset) ||
      Number(token.offset) < 0)
  )
    throw new PolicyReadError(400, "invalid_cursor");
  const ctx = context(),
    rows = await editions(id, "full"),
    shown = await shownRevisions(rows, ctx);
  for (const row of rows) {
    if (!row.expression_ids.includes(q.expression_id) || !row.revision_ids.includes(q.document_revision_id)) continue;
    if (token && (token.edition !== row.id || token.version !== row.policy_version_id)) throw new PolicyReadError(409, "policy_changed");
    if (token?.historical !== true && shown.get(row.native_expression_id) !== row.native_revision_id) throw new PolicyReadError(409, "policy_changed");
    const view = await eligible(row, ctx),
      stream = row.reading?.[q.expression_id];
    if (!view || !stream || !view.readable[stream.mode]) throw new PolicyReadError(404, "policy_reading_unavailable");
    if (stream.revision !== q.document_revision_id) throw new PolicyReadError(409, "policy_changed");
    const offset = Number(token?.offset ?? 0),
      blocks = stream.blocks.slice(offset, offset + q.limit),
      next = offset + blocks.length;
    return PolicyReadingPage.parse({
      content_version: sha256(stableJson([row.id, view.card, stream.revision])),
      generated_at: new Date(ctx.now).toISOString(),
      subject_id: id,
      document_revision_id: stream.revision,
      expression_id: q.expression_id,
      language: stream.language,
      mode: stream.mode,
      resource_completeness: "complete",
      total_blocks: stream.blocks.length,
      blocks,
      next_cursor:
        next < stream.blocks.length
          ? encodeCursor("pol-body", {
              policy: id,
              version: row.policy_version_id,
              expression: q.expression_id,
              revision: stream.revision,
              edition: row.id,
              offset: next,
              historical: token?.historical === true,
            })
          : null,
    });
  }
  throw new PolicyReadError(404, "policy_reading_unavailable");
}
export async function policyHistory(id: string, q: { cursor?: string; limit: number }) {
  await ensureDocument(id);
  const ctx = context(),
    rows = await editions(id, "detail"),
    shown = await shownRevisions(rows, ctx),
    items: z.infer<typeof PolicyHistoryPage>["items"] = [];
  for (const row of rows) {
    const view = await eligible(row, ctx);
    if (!view) continue;
    const detail = recordOf(view);
    const current = shown.get(row.native_expression_id) === row.native_revision_id;
    for (const expression of detail.expressions)
      items.push({
        policy_version_id: row.policy_version_id,
        expression_id: expression.id,
        document_revision_id: expression.document_revision_id,
        language: expression.language,
        instrument_number: detail.instrument_number,
        kind: expression.kind,
        current,
        first_public_at: detail.first_public_at,
        published_time: detail.published_time,
        original_version: detail.versions.find((v) => v.id === row.policy_version_id)!.version_label,
        checked_at: expression.checked_at,
      });
  }
  const version = sha256(stableJson(items)),
    token = q.cursor ? decodeCursor<{ id: string; offset: number; version: string }>("pol-history", q.cursor) : null;
  if (token && (token.id !== id || !Number.isSafeInteger(token.offset) || token.offset < 0)) throw new PolicyReadError(400, "invalid_cursor");
  if (token && token.version !== version) throw new PolicyReadError(409, "policy_changed");
  const offset = token?.offset ?? 0;
  return {
    policy_id: id,
    content_version: version,
    generated_at: new Date(ctx.now).toISOString(),
    items: items.slice(offset, offset + q.limit),
    next_cursor: offset + q.limit < items.length ? encodeCursor("pol-history", { id, offset: offset + q.limit, version }) : null,
  };
}

/** Internal report references: include eligible historical editions; callers keep exact edition IDs. */
export async function policyPublicMembers(editionIds: string[]) {
  if (!editionIds.length) return [];
  const rows = await sql<
    Edition[]
  >`SELECT ${columns()},e.basic_card,e.complete_card,e.basic_detail,e.complete_detail,NULL AS reading ${join()} WHERE e.id IN ${sql([...new Set(editionIds)])}`;
  const out = [];
  const ctx = context();
  preloadPermissions(
    ctx,
    rows.map((row) => row.source_id),
  );
  // Beside the editions asked for, their documents may have newer ones.
  const shown = await shownRevisions(
    await sql<Pick<Edition, "native_expression_id" | "native_revision_id">[]>`SELECT native_expression_id,native_revision_id FROM publication.policy_editions
      WHERE policy_id=ANY(${[...new Set(rows.map((row) => row.policy_id))]}::text[]) ORDER BY policy_id,released_at DESC,id DESC`,
    ctx,
  );
  for (const row of rows) {
    const view = await eligible(row, ctx);
    if (!view) continue;
    const policy = recordOf(view),
      selected = policy.expressions.find((e) => e.id === policy.selected_expression_id);
    const current = shown.get(row.native_expression_id) === row.native_revision_id;
    out.push({
      editionId: row.id,
      originalRevisionKey: row.original_content_key ?? row.native_revision_id,
      policy: view.card,
      releasedAt: row.released_at.toISOString(),
      discoveredAt: row.discovered_at?.toISOString() ?? null,
      sourceLanguage: row.source_language,
      preferredSourceLanguage: row.preferred_source_language,
      attributions: policy.attributions,
      main_points: policy.main_points,
      impacts: policy.impacts,
      evidence_references: policy.evidence,
      versions: selected
        ? [
            {
              policy_version_id: selected.policy_version_id,
              expression_id: selected.id,
              document_revision_id: selected.document_revision_id,
              language: selected.language,
              instrument_number: policy.instrument_number,
              kind: selected.kind,
              current,
              first_public_at: policy.first_public_at,
              published_time: policy.published_time,
              original_version: policy.versions.find((v) => v.id === selected.policy_version_id)!.version_label,
              checked_at: selected.checked_at,
            },
          ]
        : [],
    });
  }
  return out;
}
export async function policyPublicVersions() {
  const rows = await sql<{ id: string }[]>`SELECT id FROM publication.policy_editions ORDER BY released_at,id`;
  const out: Awaited<ReturnType<typeof policyPublicMembers>> = [];
  for (let i = 0; i < rows.length; i += 100) out.push(...(await policyPublicMembers(rows.slice(i, i + 100).map((r) => r.id))));
  return out;
}

/** Current qualified metadata for sitemap generation; no body, permission state or private identity leaves this port. */
export async function policyDiscoveryEntries() {
  const entries: { id: string; lastModified: Date }[] = [];
  for (const view of (await currentSnapshot()).views) if (view.card.summary) entries.push({ id: view.card.id, lastModified: view.row.released_at });
  return entries;
}

export const policyThread = readPolicyThread;

/**
 * Internal current identity candidates. No private originals or model evidence; no navigation decoration recursion.
 * Without a request reading of its own, this is the shared current snapshot (news item pages ask on every view).
 */
export async function policyCurrentPublicRecords(ctx?: Context) {
  const out = [];
  for await (const view of ctx ? currentViews(ctx) : (await currentSnapshot()).views) out.push(publicRecord(view));
  return out;
}
const publicRecord = (view: View) => ({
  editionId: view.row.id,
  expressionId: view.row.native_expression_id,
  originalKey: view.row.original_content_key ?? view.row.native_revision_id,
  card: view.card,
});
/**
 * The documents whose official URL matches one of the loose keys (looseUrlKeys in the news link index: every lower-case
 * spelling of a cited link with or without default port, trailing slash and percent-encoding), through the lower-case indexes policy_editions_*_url. Callers compare
 * the exact canonical link afterwards; this only narrows the candidates.
 */
export async function policyPublicRecordsByOriginalUrl(keys: string[], ctx: Context = context()) {
  if (!keys.length) return [];
  const documents = await sql<{ policy_id: string }[]>`SELECT DISTINCT policy_id FROM publication.policy_editions
    WHERE lower(split_part(basic_card->>'original_url','#',1))=ANY(${keys}::text[]) OR lower(split_part(complete_card->>'original_url','#',1))=ANY(${keys}::text[])
    ORDER BY policy_id`;
  const records = await policyPublicRecordsOf(
    documents.map((row) => row.policy_id),
    ctx,
  );
  return documents.flatMap((row) => records.get(row.policy_id) ?? []);
}
/** The same current identity records for the given documents only (a document with none is absent), read with one request reading. */
export async function policyPublicRecordsOf(ids: string[], ctx: Context = context()) {
  const records = new Map<string, ReturnType<typeof publicRecord>>();
  for (const [id, views] of await currentLanguageViewsOf([...new Set(ids)], ctx)) if (views[0]) records.set(id, publicRecord(views[0]));
  return records;
}
