import { relatedNewsForPolicy } from "@amp/backend/publication/news-policy-links";
import { cachedNewsJurisdictionCounts } from "@amp/backend/publication/items";
import type { z } from "zod";
import { createHash } from "node:crypto";
import { Policy, type PolicyCard, PolicyReadingBlock, PolicyReadingPage, type PolicyHistoryPage, PolicyJurisdiction } from "@amp/contracts/http/public";
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import { sql } from "@amp/backend/db";
import { stableJson, sha256 } from "@amp/backend/lib/ids";
import { encodeCursor, decodeCursor, queryBinding } from "@amp/backend/lib/cursor";
import { decoratePolicyNavigation, decoratePolicyRelationships, readPolicyThread } from "./relations.ts";
import { readerPolicy } from "./reader-copy.ts";
import { policyArchiveEnabled } from "./pilot.ts";
import { importanceRank, inPolicyWeek, policyListDate } from "./week.ts";
import {
  PolicyReadError,
  type Edition,
  type View,
  columns,
  join,
  context,
  headsFor,
  preloadPermissions,
  eligible,
  currentLanguageViews,
  currentViews,
  currentSnapshot,
  editions,
} from "./current.ts";
export { importanceRank, policyListDate } from "./week.ts";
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
  const candidates = historical ? await editions(id, "detail") : (await currentLanguageViews(id, ctx, "detail")).map((view) => view.row);
  for (const row of candidates) {
    if (
      (q.policy_version_id && q.policy_version_id !== row.policy_version_id) ||
      (q.expression_id && !row.expression_ids.includes(q.expression_id)) ||
      (q.document_revision_id && !row.revision_ids.includes(q.document_revision_id))
    )
      continue;
    const view = await eligible(row, ctx, !historical);
    if (!view) continue;
    const detail = readerPolicy(Policy.parse(structuredClone(view.complete ? row.complete_detail : row.basic_detail)));
    const current = (await headsFor(ctx, [row.native_expression_id])).get(row.native_expression_id) === row.native_revision_id;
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
        const other = await eligible(sibling, ctx, true);
        if (!other) continue;
        languages.add(sibling.source_language);
        const siblingDetail = readerPolicy(Policy.parse(other.complete ? sibling.complete_detail : sibling.basic_detail));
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
  const ctx = context();
  for (const row of await editions(id, "full")) {
    if (!row.expression_ids.includes(q.expression_id) || !row.revision_ids.includes(q.document_revision_id)) continue;
    if (token && (token.edition !== row.id || token.version !== row.policy_version_id)) throw new PolicyReadError(409, "policy_changed");
    if (token?.historical !== true && (await headsFor(ctx, [row.native_expression_id])).get(row.native_expression_id) !== row.native_revision_id)
      throw new PolicyReadError(409, "policy_changed");
    const view = await eligible(row, ctx, false),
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
    items: z.infer<typeof PolicyHistoryPage>["items"] = [];
  for (const row of await editions(id, "detail")) {
    const view = await eligible(row, ctx, false);
    if (!view) continue;
    const detail = readerPolicy(Policy.parse(view.complete ? row.complete_detail : row.basic_detail));
    const current = (await headsFor(ctx, [row.native_expression_id])).get(row.native_expression_id) === row.native_revision_id;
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
  void headsFor(
    ctx,
    rows.map((row) => row.native_expression_id),
  ).catch(() => {});
  for (const row of rows) {
    const view = await eligible(row, ctx, false);
    if (!view) continue;
    const policy = readerPolicy(Policy.parse(view.complete ? row.complete_detail : row.basic_detail)),
      selected = policy.expressions.find((e) => e.id === policy.selected_expression_id);
    const current = (await headsFor(ctx, [row.native_expression_id])).get(row.native_expression_id) === row.native_revision_id;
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
