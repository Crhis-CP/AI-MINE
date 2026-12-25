// What readers may see of each document right now: its current edition in each language, checked against the permission of its source on every read.
import { POLICY_MODEL_BINDING_VERSION } from "./core/quality-binding.ts";
import { currentPolicyHeads } from "./core/public-state.ts";
import { policyLanguageOrder } from "./language.ts";
import { PolicyCard } from "@amp/contracts/http/public";
import { sql } from "@amp/backend/db";
import {
  readCurrentPublicPolicies,
  evaluatePublicSourcePolicy,
  publicProcessingAllowedBy,
  type PublicSourcePolicy,
} from "@amp/backend/sources/permission-store";
import { readerCard } from "./reader-copy.ts";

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

export type View = { row: Edition; card: PolicyCard; complete: boolean; readable: Record<"original" | "official_translation" | "ai_translation", boolean> };

export const columns =
  () => sql`e.id,e.policy_id,e.native_expression_id,e.native_revision_id,e.source_id,e.permission_version,e.policy_version_id,e.original_content_key,e.source_language,e.preferred_source_language,e.expression_ids,e.revision_ids,
 e.public_resources,e.quality_id,q.binding_version,q.valid_until,q.revoked,d.withdrawn,d.automatic_excluded,e.released_at,e.discovered_at`;

export const join = () => sql`FROM publication.policy_editions e JOIN publication.policy_documents d ON d.id=e.policy_id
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
export async function headsFor(ctx: Context, expressionIds: string[]) {
  const heads = await share(ctx.heads, expressionIds, currentPolicyHeads, null);
  return new Map(expressionIds.map((id, i) => [id, heads[i]!]));
}

export function preloadPermissions(ctx: Context, sourceIds: string[]) {
  const ids = [...new Set(sourceIds)];
  // The permission batch reads at most 100 sources; the views await these promises when they check each edition.
  for (let i = 0; i < ids.length; i += 100) void share(ctx.permissions, ids.slice(i, i + 100), readCurrentPublicPolicies, null).catch(() => {});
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

export async function eligible(row: Edition, ctx: Context, currentOnly: boolean): Promise<View | null> {
  if (row.withdrawn || row.automatic_excluded) return null;
  if (currentOnly && (await headsFor(ctx, [row.native_expression_id])).get(row.native_expression_id) !== row.native_revision_id) return null;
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
  const main = row.public_resources.slice(0, 1);
  if (!allowed("public_summary", main) && !allowed("public_excerpt", main)) return null;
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
        readable: {
          original: originalAllowed && !expiredQuality,
          official_translation: originalAllowed && !expiredQuality,
          ai_translation: translationAllowed && processingAllowed && !expiredQuality,
        },
      }
    : null;
}

/**
 * Of editions listed newest first, the newest projection of each document's current originals: it blocks the older ones
 * even when its own qualification has expired.
 */
async function currentProjections<T extends Carded & Pick<Edition, "native_revision_id">>(rows: readonly T[], ctx: Context) {
  const heads = await headsFor(
    ctx,
    rows.map((row) => row.native_expression_id),
  );
  const newest = new Map<string, T>();
  for (const row of rows)
    if (!newest.has(expressionOf(row)) && heads.get(row.native_expression_id) === row.native_revision_id) newest.set(expressionOf(row), row);
  return [...newest.values()];
}

/** One document's readable editions, one per source language, in reading order. */
async function languageViewsOf(rows: readonly Edition[], ctx: Context) {
  const byLanguage = new Map<string, View>();
  for (const row of rows) {
    if (byLanguage.has(row.source_language)) continue;
    const view = await eligible(row, ctx, false);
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

export async function* currentViews(ctx: Context, details: EditionRead = "card") {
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
