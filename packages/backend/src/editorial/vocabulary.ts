// Tag normalization over the industry pack's vocabulary (industry/taxonomy.ts), which the topics
// (industry/topics.json) are built on.
import { CATEGORY_TAGS, ENTITIES, ENTITY_TAGS, TAG_SYNONYMS, TOPIC_TAGS } from "@amp/industry/taxonomy";

// analysis-layout.ts takes its words from here. It is left as it is, to the byte: deploy/release-one.sh compares it with
// the running copy, and a difference asks for the score standard to be confirmed again.
export { CATEGORY_TAGS, ENTITIES, ENTITY_TAGS, TOPIC_TAGS } from "@amp/industry/taxonomy";
export { MINING_CATEGORY_GUIDE as CATEGORY_GUIDE } from "@amp/industry/mining-taxonomy";

const ALLOWED_TAGS = new Set<string>([...CATEGORY_TAGS, ...TOPIC_TAGS, ...ENTITY_TAGS]);

/**
 * Known tags only, synonyms mapped, duplicates dropped, at most `max`; a known category goes first.
 * Missing classification remains absent, without an item-type or last-tag fallback.
 */
export function normalizeTags(v: unknown, opts: { max?: number } = {}): string[] {
  const max = opts.max ?? 6;
  const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,，]/g) : [];
  const tags: string[] = [];
  for (const x of raw) {
    const t = String(x ?? "")
      .trim()
      .replace(/^#/, "");
    const tag = TAG_SYNONYMS[t] ?? TAG_SYNONYMS[t.toLowerCase()] ?? t;
    if (tag && ALLOWED_TAGS.has(tag) && !tags.includes(tag)) tags.push(tag);
  }
  const isCategory = (t: string) => (CATEGORY_TAGS as readonly string[]).includes(t);
  const categoryIndex = tags.findIndex(isCategory);
  const category = categoryIndex >= 0 ? tags[categoryIndex]! : null;
  return [...(category ? [category] : []), ...tags.filter((t) => !isCategory(t))].slice(0, max);
}

const identityKey = (value: string) => value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
/** Exact known identity or alias. A name mentioned in prose does not prove publisher ownership. */
export function entityIdentity(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  const normalized = identityKey(value);
  const matches = Object.entries(ENTITIES).filter(([id, entity]) => [id, entity.name, ...entity.aliases].some((alias) => identityKey(alias) === normalized));
  return matches.length === 1 ? matches[0]![0] : null;
}
