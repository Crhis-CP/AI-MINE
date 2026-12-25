// Pure translation coverage and public-read checks; no I/O or registration.
import { createHash } from "node:crypto";
import { normalizeSourceLanguage } from "../sources/config-keys.ts";
import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";
import { z } from "zod";

export const TRANSLATION_MANIFEST_FORMAT = "strict-text-context-v2";
const TRANSLATION_SEGMENT_BYTES = 4000;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const URL_TEXT = /\b(?:https?|ftp):\/\/[^\s<>"']+|\bwww\.[^\s<>"']+/giu;
const BLOCK = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "figcaption", "td", "th", "dt", "dd", "caption"]);
const CONTAINER =
  /^(p|h[1-6]|li|blockquote|figcaption|td|th|dt|dd|caption|ul|ol|dl|table|thead|tbody|tfoot|tr|pre|figure|div|section|article|main|header|footer|aside|nav|address|hr)$/;

/**
 * How a translation's HTML is written out. Stored translations are proved against these bytes (each block's hash, each
 * translated block's hash and length, the whole body), so the bytes must not move with the parser library: parse5 8
 * began to write `<` and `>` inside attribute values as `&lt;` and `&gt;` (TASK-0050), and with that a translation
 * stored before it, of a body with either character in a link's title or a picture's description, no longer matched
 * its own proof (TASK-1092). The form kept is the one every stored translation is in, parse5 7's: an attribute value
 * escapes `&`, `"` and U+00A0 only. Everything in the translation path that is compared with stored bytes goes through
 * here, never through `$.html()`.
 */
export function translationHtml($: cheerio.CheerioAPI, nodes: AnyNode[] = $.root().contents().toArray()): string {
  const written = $.html(nodes);
  if (!written.includes("&lt;") && !written.includes("&gt;")) return written;
  const angled: [Element, string, string][] = [];
  const visit = (list: AnyNode[]) => {
    for (const node of list) {
      if ("attribs" in node) for (const [name, value] of Object.entries(node.attribs)) if (/[<>]/.test(value)) angled.push([node, name, value]);
      if ("children" in node) visit(node.children);
    }
  };
  visit(nodes);
  if (!angled.length) return written;
  // Two characters the fragment does not hold stand in for `<` and `>` while the library writes the attributes.
  let code = 0xe000;
  const spare = () => {
    while (written.includes(String.fromCharCode(code))) if (++code > 0xffff) throw new Error("No spare character to write the HTML with");
    return String.fromCharCode(code++);
  };
  const lt = spare(),
    gt = spare();
  try {
    for (const [element, name, value] of angled) element.attribs[name] = value.replaceAll("<", lt).replaceAll(">", gt);
    return $.html(nodes).replaceAll(lt, "<").replaceAll(gt, ">");
  } finally {
    for (const [element, name, value] of angled) element.attribs[name] = value;
  }
}

function visibleText(html: string, source = false): string {
  const $ = cheerio.load(html, null, false);
  $(source ? "script,style,template,pre,code,picture,video,img" : "script,style,template").remove();
  return $.root().text().replace(URL_TEXT, "");
}

/** DR-35: deterministic rejection rules, not a claim of translation meaning/quality. */
export function translationTextIssue(html: string): string | null {
  if (html.includes("\0")) return "nul";
  if (html.includes("\uFFFD")) return "replacement";
  const text = visibleText(html);
  if (text.includes("\0")) return "nul";
  if (text.includes("\uFFFD")) return "replacement";
  const han = [...text.matchAll(/\p{Script=Han}/gu)].length;
  if (!han) return "no_han";
  const envelope = new Set([...text.matchAll(/\b(language|section_index|sections_total|source)\b["']?\s*[:=]/gu)].map((m) => m[1]));
  if (envelope.size >= 3) return "echoed_envelope";
  if ([...text.matchAll(/\p{Script=Latin}/gu)].length > Math.max(240, 3 * han)) return "latin_excess";
  if ([...html.replace(URL_TEXT, "")].length > 20_000) return "too_long";
  return null;
}

/** Each actual model response is this exact object; a t array, extra key, or bad segment is rejected. */
export const TranslationTextSchema = z.strictObject({
  text: z.string().superRefine((value, ctx) => {
    const issue = translationTextIssue(value);
    if (issue) ctx.addIssue({ code: "custom", message: issue });
  }),
});

export interface SourceSegment {
  index: number;
  unitIndex: number;
  kind: "element" | "inline";
  sourceHash: string;
  html: string;
  after: string;
  reference: string;
  atomic: boolean;
  parentIndex?: number;
}

/** Stable leaf order and exact source bytes; Unicode letters cover non-Latin source text too. */
function sourceTree(html: string) {
  const $ = cheerio.load(html, null, false);
  const segments: { kind: SourceSegment["kind"]; html: string; atomic: boolean; nodes: AnyNode[] }[] = [];
  const add = (inner: string, kind: SourceSegment["kind"], nodes: AnyNode[], atomic = false) => {
    if (/\p{L}/u.test(visibleText(inner, true))) segments.push({ kind, html: inner, atomic, nodes });
  };
  const boundary = (node: AnyNode): boolean => node.type === "tag" && CONTAINER.test((node as Element).name);
  const containsBoundary = (nodes: AnyNode[]): boolean => nodes.some((n) => boundary(n) || (n.type === "tag" && containsBoundary((n as Element).children)));
  const visit = (nodes: AnyNode[]) => {
    let inline: AnyNode[] = [];
    const flush = () => {
      if (inline.length) add(translationHtml($, inline), "inline", inline);
      inline = [];
    };
    for (const node of nodes) {
      if (node.type !== "tag" || !boundary(node)) {
        inline.push(node);
        continue;
      }
      flush();
      if (node.name === "pre") continue;
      if (["tr", "li", "dt", "dd"].includes(node.name)) add(translationHtml($, node.children), "element", [node], true);
      else if (BLOCK.has(node.name) && !containsBoundary(node.children)) add(translationHtml($, node.children), "element", [node]);
      else visit(node.children);
    }
    flush();
  };
  visit($.root().contents().toArray());
  return { $, segments };
}

type SourceTree = ReturnType<typeof sourceTree>;

const bytes = (html: string) => Buffer.byteLength(shield(html).html, "utf8");

/**
 * TASK-0711: the leaves one request carries. Starting at `start`, consecutive leaves that `accept` admits are packed
 * until their shielded text would pass TRANSLATION_SEGMENT_BYTES or the batch holds `limit` leaves (a binary split
 * after a failed batch lowers it). The first leaf is always included; a single leaf goes out in the one-block form.
 */
export function translationBatch(
  leaves: readonly SourceSegment[],
  start: number,
  accept: (leaf: SourceSegment) => boolean,
  limit = Number.POSITIVE_INFINITY,
): SourceSegment[] {
  const first = leaves[start];
  if (!first) return [];
  const batch = [first];
  let total = bytes(first.html);
  for (let i = start + 1; i < leaves.length && batch.length < limit; i++) {
    const leaf = leaves[i]!;
    if (!accept(leaf)) break;
    total += bytes(leaf.html);
    if (total > TRANSLATION_SEGMENT_BYTES) break;
    batch.push(leaf);
  }
  return batch;
}

/** A batched answer: one string per block, in the order sent. Each string is then checked like a one-block answer. */
export const TranslationBatchSchema = z.strictObject({ texts: z.array(z.string()).min(2) });
const sentences = new Intl.Segmenter("und", { granularity: "sentence" });
const referenceOf = (html: string) =>
  [...sentences.segment(visibleText(html, true))]
    .slice(-2)
    .map((entry) => entry.segment)
    .join("")
    .trim();

/** Only top-level paragraph/newline boundaries: never split an inline element, table row or clause. */
function breakpoints(html: string) {
  const $ = cheerio.load(html, null, false),
    points: { end: number; next: number }[] = [];
  let offset = 0;
  for (const node of $.root().contents().toArray()) {
    const text = translationHtml($, [node]);
    if (node.type === "text")
      for (const match of text.matchAll(/\r?\n/g)) points.push({ end: offset + match.index, next: offset + match.index + match[0].length });
    if (node.type === "tag" && node.name === "br") points.push({ end: offset, next: offset + text.length });
    offset += text.length;
  }
  return points;
}

function splitSource(html: string, atomic: boolean): { html: string; after: string }[] | null {
  if (bytes(html) <= TRANSLATION_SEGMENT_BYTES) return [{ html, after: "" }];
  if (atomic) return null;
  const points = [...breakpoints(html), { end: html.length, next: html.length }],
    parts: { html: string; after: string }[] = [];
  let start = 0;
  while (start < html.length) {
    let cut: { end: number; next: number } | undefined;
    for (const point of points) {
      if (point.end <= start) continue;
      const part = html.slice(start, point.end);
      if (bytes(part) > TRANSLATION_SEGMENT_BYTES) break;
      if (/\p{L}/u.test(visibleText(part, true))) cut = point;
    }
    if (!cut) return null;
    parts.push({ html: html.slice(start, cut.end), after: html.slice(cut.end, cut.next) });
    start = cut.next;
  }
  return parts;
}

export function translationSourceManifest(html: string, units = sourceTree(html).segments) {
  const segments: SourceSegment[] = [],
    capacity: number[] = [];
  for (const [unitIndex, unit] of units.entries()) {
    const parts = splitSource(unit.html, unit.atomic);
    if (!parts) {
      capacity.push(unitIndex);
      continue;
    }
    for (const part of parts)
      segments.push({
        index: segments.length,
        unitIndex,
        kind: unit.kind,
        atomic: unit.atomic,
        sourceHash: hash(part.html),
        ...part,
        reference: segments.length ? referenceOf(segments.at(-1)!.html) : "",
      });
  }
  return { format: TRANSLATION_MANIFEST_FORMAT, sourceHash: hash(html), segments, capacity };
}

type SourceManifest = ReturnType<typeof translationSourceManifest>;

/** Exactly two children at the nearest legal half boundary; no recursive or structural cuts. */
export function translationReplacement(segment: SourceSegment, roots: number): SourceSegment[] | null {
  if (segment.atomic || segment.parentIndex !== undefined) return null;
  const cuts = breakpoints(segment.html).filter(
    ({ end, next }) => /\p{L}/u.test(visibleText(segment.html.slice(0, end), true)) && /\p{L}/u.test(visibleText(segment.html.slice(next), true)),
  );
  const cut = cuts.sort(
    (a, b) => Math.abs(bytes(segment.html.slice(0, a.end)) - bytes(segment.html) / 2) - Math.abs(bytes(segment.html.slice(0, b.end)) - bytes(segment.html) / 2),
  )[0];
  if (!cut) return null;
  const left = segment.html.slice(0, cut.end),
    right = segment.html.slice(cut.next);
  return [
    {
      ...segment,
      index: roots + 2 * segment.index,
      parentIndex: segment.index,
      html: left,
      sourceHash: hash(left),
      after: segment.html.slice(cut.end, cut.next),
    },
    { ...segment, index: roots + 2 * segment.index + 1, parentIndex: segment.index, html: right, sourceHash: hash(right), reference: referenceOf(left) },
  ];
}

export function translationLeaves(source: SourceManifest, replacements: readonly number[]) {
  if (new Set(replacements).size !== replacements.length || replacements.some((n) => !Number.isSafeInteger(n) || !source.segments[n])) return null;
  const leaves: SourceSegment[] = [];
  for (const segment of source.segments) {
    const parts = replacements.includes(segment.index) ? translationReplacement(segment, source.segments.length) : [segment];
    if (!parts) return null;
    leaves.push(...parts);
  }
  return leaves;
}

export interface TranslationCheckpoint {
  index: number;
  sourceHash: string;
  revision: number;
  recipe: string;
  state: "complete" | "pending" | "failed" | "unknown";
  /** Exact model text before unshielding; original protected code/media must not be reclassified as model output. */
  text: string;
}

/** No sorting, inferred defaults, or partial success: every current source position must match. */
export function completeTranslationManifest(
  sourceHtml: string,
  current: { revision: number; recipe: string },
  checkpoints: readonly TranslationCheckpoint[],
  replacements: readonly number[] = [],
) {
  return proveComplete(translationSourceManifest(sourceHtml), current, checkpoints, replacements)?.manifest ?? null;
}

function proveComplete(
  source: SourceManifest,
  current: { revision: number; recipe: string },
  checkpoints: readonly TranslationCheckpoint[],
  replacements: readonly number[],
) {
  if (source.capacity.length || !Number.isSafeInteger(current.revision) || current.revision < 1 || !current.recipe || !source.segments.length) return null;
  const leaves = translationLeaves(source, replacements);
  if (!leaves || leaves.length !== checkpoints.length) return null;
  const segments: {
    index: number;
    unitIndex: number;
    sourceHash: string;
    referenceHash: string;
    responseHash: string;
    textHash: string;
    textLength: number;
  }[] = [];
  const texts: { unitIndex: number; html: string }[] = [];
  for (let i = 0; i < leaves.length; i++) {
    const original = leaves[i]!,
      part = checkpoints[i];
    if (
      !part ||
      part.index !== original.index ||
      part.sourceHash !== original.sourceHash ||
      part.revision !== current.revision ||
      part.recipe !== current.recipe ||
      part.state !== "complete"
    )
      return null;
    const restored = restoreTranslationText(original.html, { text: part.text });
    if (restored === null) return null;
    texts.push({ unitIndex: original.unitIndex, html: restored + original.after });
    segments.push({
      index: part.index,
      unitIndex: original.unitIndex,
      sourceHash: part.sourceHash,
      referenceHash: hash(original.reference),
      responseHash: hash(part.text),
      textHash: hash(restored),
      textLength: restored.length,
    });
  }
  const { format, sourceHash } = source;
  return { texts, manifest: { format, sourceHash, revision: current.revision, recipe: current.recipe, replacements: [...replacements], segments } };
}

function writeUnit({ $ }: SourceTree, unit: SourceTree["segments"][number], html: string) {
  if (unit.kind === "element") $(unit.nodes[0]!).html(html);
  else {
    $(unit.nodes[0]!).replaceWith(html);
    for (const node of unit.nodes.slice(1)) $(node).remove();
  }
}

/** Assembly uses the same ordered units as coverage, never a text search or a partial replacement. */
export function assembleTranslation(
  sourceHtml: string,
  current: { revision: number; recipe: string },
  checkpoints: readonly TranslationCheckpoint[],
  replacements: readonly number[] = [],
) {
  const tree = sourceTree(sourceHtml);
  return assembleInto(tree, translationSourceManifest(sourceHtml, tree.segments), current, checkpoints, replacements);
}

/** Writes into the tree it is given, so a tree serves one assembly. */
function assembleInto(
  tree: SourceTree,
  source: SourceManifest,
  current: { revision: number; recipe: string },
  checkpoints: readonly TranslationCheckpoint[],
  replacements: readonly number[],
) {
  const proof = proveComplete(source, current, checkpoints, replacements);
  if (!proof) return null;
  for (const [unitIndex, unit] of tree.segments.entries()) {
    const texts = proof.texts.filter((text) => text.unitIndex === unitIndex);
    writeUnit(tree, unit, texts.map((text) => text.html).join(""));
  }
  const html = translationHtml(tree.$);
  return { html, manifest: { ...proof.manifest, bodyHash: hash(html) } };
}

export interface StoredTranslation {
  revision: number;
  body_html: string | null;
  complete: boolean;
  origin: string;
  recipe: string | null;
  source_hash: string | null;
  manifest: unknown;
}

export function isChineseOriginal(language: string | null): boolean {
  return normalizeSourceLanguage(language)?.split("-")[0] === "zh";
}

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const StoredManifest = z.strictObject({
  format: z.literal(TRANSLATION_MANIFEST_FORMAT),
  sourceHash: digest,
  bodyHash: digest,
  revision: z.number().int().positive(),
  recipe: z.string().min(1),
  replacements: z.array(z.number().int().nonnegative()),
  segments: z.array(
    z.strictObject({
      index: z.number().int().nonnegative(),
      unitIndex: z.number().int().nonnegative(),
      sourceHash: digest,
      referenceHash: digest,
      responseHash: digest,
      textHash: digest,
      textLength: z.number().int().nonnegative(),
    }),
  ),
});

/**
 * What a reader is shown is bound to the source text, its revision and the manifest format, never to the prompt
 * (TASK-0711): a later prompt change applies to new translations and leaves stored ones readable. The stored recipe
 * must still agree with the recipe its own manifest records.
 */
interface TranslationReadIdentity {
  revision: number;
}

/** Read-only second defence: legacy flags or a body hash alone never prove model completeness. */
export function readableTranslation(sourceHtml: string, current: TranslationReadIdentity, stored: StoredTranslation | null): string | null {
  if (!stored?.complete || stored.revision !== current.revision || !stored.body_html) return null;
  const translated = sourceTree(stored.body_html);
  if (!translated.segments.length) return null;
  // No source-edition writer/proof exists yet; an origin string cannot promote unproved legacy text.
  if (stored.origin === "source") return null;
  const parsed = StoredManifest.safeParse(stored.manifest);
  if (!parsed.success) return null;
  const manifest = parsed.data,
    tree = sourceTree(sourceHtml),
    source = translationSourceManifest(sourceHtml, tree.segments);
  const leaves = translationLeaves(source, manifest.replacements);
  if (
    source.capacity.length > 0 ||
    !stored.recipe ||
    manifest.recipe !== stored.recipe ||
    manifest.revision !== current.revision ||
    stored.source_hash !== source.sourceHash ||
    manifest.sourceHash !== source.sourceHash ||
    manifest.bodyHash !== hash(stored.body_html) ||
    !leaves ||
    manifest.segments.length !== leaves.length ||
    translated.segments.length !== tree.segments.length
  )
    return null;
  const identity = { revision: current.revision, recipe: manifest.recipe };
  const checkpoints: TranslationCheckpoint[] = [];
  const offsets = translated.segments.map(() => 0);
  for (const [index, original] of leaves.entries()) {
    const unit = translated.segments[original.unitIndex]!,
      proof = manifest.segments[index]!;
    const start = offsets[original.unitIndex]!,
      html = unit.html.slice(start, start + proof.textLength);
    offsets[original.unitIndex] = start + proof.textLength + original.after.length;
    const before = shield(original.html),
      after = shield(html);
    if (
      proof.index !== original.index ||
      proof.unitIndex !== original.unitIndex ||
      proof.referenceHash !== hash(original.reference) ||
      proof.sourceHash !== original.sourceHash ||
      proof.textHash !== hash(html) ||
      unit.html.slice(start + proof.textLength, offsets[original.unitIndex]) !== original.after ||
      JSON.stringify(before.tokens) !== JSON.stringify(after.tokens) ||
      JSON.stringify(before.links) !== JSON.stringify(after.links)
    )
      return null;
    checkpoints.push({ ...identity, index: original.index, sourceHash: original.sourceHash, state: "complete", text: after.html });
  }
  if (translated.segments.some((unit, index) => unit.html.length !== offsets[index])) return null;
  const assembled = assembleInto(tree, source, identity, checkpoints, manifest.replacements);
  return assembled?.html === stored.body_html ? stored.body_html : null;
}

/** A block as the model sees it: media and inline code as ⟦n⟧, links as <a id="Ln"> with their attributes kept here. */
interface Shielded {
  html: string;
  tokens: string[];
  links: Array<Record<string, string>>;
}

export function shield(inner: string): Shielded {
  const $ = cheerio.load(inner, null, false);
  const tokens: string[] = [];
  for (const node of $("picture, video, img, code").toArray()) {
    if ($(node).parents("picture, video, code").length) continue;
    tokens.push(translationHtml($, [node]));
    $(node).replaceWith(`⟦${tokens.length - 1}⟧`);
  }
  const links: Shielded["links"] = [];
  $("a").each((i, a) => {
    links.push({ ...(a as Element).attribs });
    (a as Element).attribs = { id: `L${i}` };
  });
  return { html: translationHtml($), tokens, links };
}

/** The translated block with its media, code and links put back; null when the answer lost or repeated any. */
export function unshield(translated: string, s: Shielded): string | null {
  const counts = new Map<number, number>();
  for (const m of translated.matchAll(/⟦(\d+)⟧/g)) counts.set(Number(m[1]), (counts.get(Number(m[1])) ?? 0) + 1);
  if (counts.size !== s.tokens.length || s.tokens.some((_t, i) => counts.get(i) !== 1)) return null;
  const $ = cheerio.load(translated, null, false);
  const seen = new Set<number>();
  let intact = true;
  $("a").each((_i, a) => {
    const n = /^L(\d+)$/.exec((a as Element).attribs.id ?? "")?.[1];
    const attribs = n === undefined ? undefined : s.links[Number(n)];
    if (!attribs || seen.has(Number(n))) intact = false;
    else {
      seen.add(Number(n));
      (a as Element).attribs = attribs;
    }
  });
  if (!intact || seen.size !== s.links.length) return null;
  return translationHtml($).replace(/⟦(\d+)⟧/g, (_m, n: string) => s.tokens[Number(n)]!);
}

/**
 * A one-token fragment the naming rule keeps in the original script. A sentence echoed in the source
 * language still fails no_han; only this exact token is a finished translation.
 */
function preservedOriginalToken(sourceHtml: string, response: unknown): string | null {
  if (!response || typeof response !== "object" || Array.isArray(response)) return null;
  const record = response as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || typeof record.text !== "string") return null;
  if (translationTextIssue(record.text) !== "no_han") return null;
  const source = visibleText(sourceHtml).replace(/\s+/g, " ").trim();
  const reply = visibleText(record.text).replace(/\s+/g, " ").trim();
  if (!source || /\s/u.test(source) || source !== reply || !/\p{L}/u.test(source)) return null;
  return record.text;
}

/** Restore only original source tokens; model-provided protected/active markup is never exempt. */
export function restoreTranslationText(sourceHtml: string, response: unknown): string | null {
  const parsed = TranslationTextSchema.safeParse(response);
  const raw = parsed.success ? parsed.data.text : preservedOriginalToken(sourceHtml, response);
  if (raw === null) return null;
  const model = cheerio.load(raw, null, false);
  if (model("pre,code,picture,video,img,script,style,template").length) return null;
  const original = shield(sourceHtml);
  const shape = (html: string) => {
    const $ = cheerio.load(html, null, false);
    const visit = (nodes: AnyNode[]): unknown[] =>
      nodes
        .filter((n) => n.type === "tag")
        .map((n) => {
          const el = n as Element;
          return [el.name, Object.entries(el.attribs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)), visit(el.children)];
        });
    return JSON.stringify(visit($.root().contents().toArray()));
  };
  if (shape(original.html) !== shape(raw)) return null;
  return unshield(raw, original);
}

/** The upstream text allowance selects whole leading blocks, never a truncated HTML prefix. */
export function translationBudgetUnits(sourceHtml: string): Set<number> {
  let remaining = 60_000;
  const selected = new Set<number>();
  for (const [index, unit] of sourceTree(sourceHtml).segments.entries()) {
    if (unit.html.length > remaining) break;
    remaining -= unit.html.length;
    selected.add(index);
  }
  return selected;
}

/** A partial rendition keeps every untranslated source block and can never prove completeness. */
export function assemblePartialTranslation(
  sourceHtml: string,
  current: { revision: number; recipe: string },
  checkpoints: readonly TranslationCheckpoint[],
  replacements: readonly number[] = [],
) {
  const tree = sourceTree(sourceHtml);
  const source = translationSourceManifest(sourceHtml, tree.segments);
  const leaves = translationLeaves(source, replacements);
  if (!leaves) return null;
  let translated = 0;
  for (const [unitIndex, unit] of tree.segments.entries()) {
    const parts = leaves.filter((leaf) => leaf.unitIndex === unitIndex);
    if (!parts.length) continue;
    let changed = false;
    const html = parts
      .map((part) => {
        const checkpoint = checkpoints.find(
          (c) =>
            c.index === part.index &&
            c.sourceHash === part.sourceHash &&
            c.revision === current.revision &&
            c.recipe === current.recipe &&
            c.state === "complete",
        );
        const restored = checkpoint ? restoreTranslationText(part.html, { text: checkpoint.text }) : null;
        if (restored !== null) {
          translated++;
          changed = true;
        }
        return (restored ?? part.html) + part.after;
      })
      .join("");
    if (changed) writeUnit(tree, unit, html);
  }
  if (!translated) return null;
  const html = translationHtml(tree.$);
  return {
    html,
    manifest: {
      format: "partial-model-v1",
      ...current,
      sourceHash: source.sourceHash,
      bodyHash: hash(html),
      translatedSegments: translated,
      totalSegments: leaves.length + source.capacity.length,
    },
  };
}

const PartialManifest = z.strictObject({
  format: z.literal("partial-model-v1"),
  revision: z.number().int().positive(),
  recipe: z.string().min(1),
  sourceHash: digest,
  bodyHash: digest,
  translatedSegments: z.number().int().positive(),
  totalSegments: z.number().int().positive(),
});

/** Revision and source binding also applies when the page explicitly says a translation is partial; the prompt does not (TASK-0711). */
export function readablePartialTranslation(sourceHtml: string, current: TranslationReadIdentity, stored: StoredTranslation | null): string | null {
  if (!stored || stored.complete || stored.origin !== "model" || !stored.body_html || stored.revision !== current.revision || !stored.recipe) return null;
  const result = PartialManifest.safeParse(stored.manifest);
  if (!result.success) return null;
  const m = result.data;
  return m.revision === current.revision &&
    m.recipe === stored.recipe &&
    m.sourceHash === hash(sourceHtml) &&
    stored.source_hash === m.sourceHash &&
    m.bodyHash === hash(stored.body_html) &&
    m.translatedSegments < m.totalSegments
    ? stored.body_html
    : null;
}
