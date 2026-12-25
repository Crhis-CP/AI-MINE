import { sha256, stableJson } from "@amp/backend/lib/ids";
import * as cheerio from "cheerio";
import type { SourceAnnotation } from "../core/annotations.ts";
import type { PolicyExtraction } from "../core/extraction-parse.ts";
import { writtenNumbers } from "../core/numbers.ts";
import { proseFragments, type PolicyFragment } from "./processing-fragments.ts";

export const POLICY_PLAN_LIMITS = Object.freeze({ documentBytes: 2_000_000, nodes: 8192, requestBytes: 2000, requestParts: 12, planBytes: 8 * 1024 * 1024 });
export type PolicyPlanContext = {
  sourceId: string;
  expressionId: string;
  language: string;
  identityHash: string;
  recipeVersion: string;
  /** The reading of the original it is made from, as core/extraction-recipe.ts names it; every plan of the site says so. */
  reading?: string;
  /** No translation of a foreign original is made, because none may be shown: it is read as it is. */
  translation?: "none";
};
export type PolicyPart = {
  partId: string;
  resourceUrl: string;
  resourceHash: string;
  nodeId: string;
  nodePath: string;
  source: string;
  format: "text" | "html";
  sourceHash: string;
  sourceStart?: number;
  sourceEnd?: number;
  annotations?: SourceAnnotation[];
  byteLength: number;
  page?: number;
  /** Read from a picture of the text; `unsure` are its numbers that the second reading does not confirm, `disputed` its sentences that one has in other words. */
  recognised?: true;
  unsure?: string[];
  disputed?: string[];
};
export type PolicyFulltextRequest = { id: string; partIds: string[]; sourceBytes: number };
export type PolicyFulltextPlan = {
  status: "planned";
  revisionId: string;
  context: PolicyPlanContext;
  manifestHash: string;
  parts: PolicyPart[];
  requests: PolicyFulltextRequest[];
  sourceBytes: number;
  semantic_verified: false;
  runtime_authorization: "none";
};
/** `waits`: some of its files are still to be recognised (pipeline/reading/recognition.ts). */
type BlockedPlan = { status: "incomplete" | "blocked_capacity"; revisionId: string; gaps: string[]; requests: []; waits?: true };
const hash = /^[a-f0-9]{64}$/;

/** A table row and all rows spanned by its cells remain one unit; every fragment repeats its table context. */
function tableFragments(source: string): { source: string; suffix: string }[] {
  const whole = [{ source, suffix: "" }];
  if (Buffer.byteLength(source, "utf8") <= POLICY_PLAN_LIMITS.requestBytes) return whole;
  const $ = cheerio.load(source, null, false),
    table = $.root().children();
  if (table.length !== 1 || !table.is("table") || table.find("table").length || table.children("tr").length) return whole;
  const rows: { html: string; parent: number; span: number }[] = [];
  let valid = true;
  table.children().each((parent, element) => {
    if (element.tagName !== "tbody") return;
    $(element)
      .children("tr")
      .each((_, row) => {
        let span = 1;
        $(row)
          .children("th,td")
          .each((_, cell) => {
            const value = $(cell).attr("rowspan") ?? "1";
            if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) valid = false;
            else span = Number(value) === 0 || span === 0 ? 0 : Math.max(span, Number(value));
          });
        rows.push({ html: $.html(row), parent, span });
      });
  });
  if (!valid || !rows.length) return whole;
  const shell = table.clone();
  shell.children("tbody").empty();
  // The line end between two rows is part of the text (pipeline/reading/layout.ts): without it the last cell of one row
  // and the first of the next would read as one number.
  const render = (from: number, to: number) => {
    const fragment = shell.clone();
    for (const [i, row] of rows.slice(from, to).entries()) {
      const before = i > 0 && rows[from + i - 1]!.parent === row.parent ? "\n" : "";
      fragment
        .children()
        .eq(row.parent)
        .append(before + row.html);
    }
    return $.html(fragment);
  };
  const units: { from: number; to: number }[] = [];
  for (let from = 0; from < rows.length; ) {
    let to = from + 1;
    for (let row = from; row < to; row++) {
      const cell = rows[row]!;
      let groupEnd = row + 1;
      while (groupEnd < rows.length && rows[groupEnd]!.parent === cell.parent) groupEnd++;
      const end = cell.span === 0 ? groupEnd : row + cell.span;
      if (end > groupEnd) return whole;
      to = Math.max(to, end);
    }
    units.push({ from, to });
    from = to;
  }
  const fragments: { source: string; suffix: string }[] = [];
  for (let at = 0; at < units.length; ) {
    const from = units[at]!.from;
    let to = units[at]!.to,
      html = render(from, to);
    at++;
    while (at < units.length) {
      const next = render(from, units[at]!.to);
      if (Buffer.byteLength(next, "utf8") > POLICY_PLAN_LIMITS.requestBytes) break;
      html = next;
      to = units[at]!.to;
      at++;
    }
    fragments.push({ source: html, suffix: `/rows:${from}-${to - 1}` });
  }
  return fragments;
}

/** Pure reconstruction, not a permission grant: the gateway rechecks the current original and processing controls. */
export function buildPolicyFulltextPlan(extraction: PolicyExtraction, context: PolicyPlanContext): PolicyFulltextPlan | BlockedPlan {
  const gaps = [...extraction.gaps];
  let capacity = extraction.state === "blocked_capacity";
  const block = (): BlockedPlan => ({
    status: capacity ? "blocked_capacity" : "incomplete",
    revisionId: extraction.revisionId,
    gaps: [...new Set(gaps)],
    requests: [],
    ...(extraction.resources.some((resource) => resource.waits) ? { waits: true } : {}),
  });
  if (!extraction.revisionId || Object.values(context).some((value) => !value.trim()) || !hash.test(context.identityHash))
    gaps.push("missing_processing_identity");
  if (extraction.state !== "extracted") gaps.push("original_extraction_incomplete");
  if (!extraction.resources.length) gaps.push("original_resources_missing");
  const parts: PolicyPart[] = [];
  const resources = new Set<string>();
  let sourceBytes = 0;
  for (const resource of extraction.resources) {
    if (resources.has(resource.url)) gaps.push(`duplicate_resource:${resource.url}`);
    resources.add(resource.url);
    // An attachment that cannot be read is named to the reader (its `unread` lines); the document goes on without it.
    if (resource.state === "left_out") continue;
    gaps.push(...resource.gaps.map((gap) => `${resource.url}:${gap}`));
    if (resource.state !== "extracted" || !resource.nodes.length || !resource.sha256 || !hash.test(resource.sha256))
      gaps.push(`resource_incomplete:${resource.url}`);
    if (resource.state === "blocked_capacity") capacity = true;
    const ids = new Set<string>();
    let lastOrdinal = -1;
    for (const node of resource.nodes) {
      if (!node.id || ids.has(node.id) || !Number.isSafeInteger(node.ordinal) || node.ordinal <= lastOrdinal) gaps.push(`invalid_node_order:${resource.url}`);
      ids.add(node.id);
      lastOrdinal = node.ordinal;
      const original = node.html ?? node.text;
      if (!original.trim()) gaps.push(`empty_node:${resource.url}#${node.id}`);
      sourceBytes += Buffer.byteLength(original, "utf8");
      const fragments: PolicyFragment[] = node.html?.trimStart().startsWith("<table")
        ? tableFragments(original)
        : proseFragments(original, node.html !== undefined, POLICY_PLAN_LIMITS.requestBytes, node.disputed);
      for (const { source, suffix, sourceStart, sourceEnd, disputed = node.disputed } of fragments) {
        const byteLength = Buffer.byteLength(source, "utf8");
        // Extraction supplies structural blocks. An unproved internal split could sever a clause or table row.
        if (byteLength > POLICY_PLAN_LIMITS.requestBytes) {
          capacity = true;
          gaps.push(`atomic_node_exceeds_request_limit:${resource.url}#${node.id}`);
        }
        const basePath = node.selector
          ? `${node.selector}/child:${node.ordinal}`
          : node.page === undefined
            ? `node:${node.ordinal}`
            : `page:${node.page}/item:${node.ordinal}`;
        const nodePath = basePath + suffix;
        const sourceHash = sha256(source);
        const here = new Set(node.unsure && writtenNumbers(node.html === undefined ? source : source.replace(/<[^>]*>/gu, " ")).map(({ value }) => value)),
          unsure = node.unsure?.filter((number) => here.has(number)) ?? [];
        parts.push({
          partId: sha256(stableJson([context.sourceId, context.expressionId, resource.url, nodePath, sourceHash])),
          resourceUrl: resource.url,
          resourceHash: resource.sha256 ?? "",
          nodeId: node.id,
          nodePath,
          source,
          format: node.html === undefined ? "text" : "html",
          sourceHash,
          byteLength,
          ...(sourceStart === undefined ? {} : { sourceStart, sourceEnd }),
          ...(node.annotations?.length ? { annotations: structuredClone(node.annotations) } : {}),
          ...(node.page === undefined ? {} : { page: node.page }),
          ...(node.recognised ? { recognised: true } : {}),
          ...(unsure.length ? { unsure } : {}),
          ...(disputed?.length ? { disputed } : {}),
        });
      }
    }
  }
  if (new Set(parts.map((part) => part.partId)).size !== parts.length) gaps.push("duplicate_part_identity");
  if (parts.length > POLICY_PLAN_LIMITS.nodes || sourceBytes > POLICY_PLAN_LIMITS.documentBytes) {
    capacity = true;
    gaps.push("document_capacity_exceeded");
  }
  if (gaps.length || capacity) return block();
  const requests: PolicyFulltextRequest[] = [];
  let group: PolicyPart[] = [];
  let bytes = 0;
  const flush = () => {
    if (!group.length) return;
    const partIds = group.map((part) => part.partId);
    requests.push({ id: sha256(stableJson([context, partIds])), partIds, sourceBytes: bytes });
    group = [];
    bytes = 0;
  };
  for (const part of parts) {
    if (group.length === POLICY_PLAN_LIMITS.requestParts || bytes + part.byteLength > POLICY_PLAN_LIMITS.requestBytes) flush();
    group.push(part);
    bytes += part.byteLength;
  }
  flush();
  const plan: PolicyFulltextPlan = {
    status: "planned",
    revisionId: extraction.revisionId,
    context: { ...context },
    manifestHash: sha256(stableJson([extraction.revisionId, context, sourceBytes, parts])),
    parts,
    requests,
    sourceBytes,
    semantic_verified: false,
    runtime_authorization: "none",
  };
  if (Buffer.byteLength(stableJson(plan), "utf8") > POLICY_PLAN_LIMITS.planBytes) {
    capacity = true;
    gaps.push("serialized_plan_capacity_exceeded");
    return block();
  }
  return plan;
}
