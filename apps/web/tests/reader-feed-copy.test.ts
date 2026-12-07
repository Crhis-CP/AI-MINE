// The rewritten news lists (TASK-0906) say what the old ones say: each English line is the old phrase book's English
// for the same Chinese line (app/i18n/phrases.ts, or the `list`, `feed` and `hot` tables of zh.ts/en.ts). Delete with
// the old reader.
import assert from "node:assert/strict";
import { test } from "node:test";
import { en } from "../app/i18n/en.ts";
import { PHRASES } from "../app/i18n/phrases.ts";
import { zh } from "../app/i18n/zh.ts";
import { FEED_WORDS_EN, FEED_WORDS_ZH } from "../reader/feed/words.ts";

test("every English line of the news lists is the old phrase book's English for the same Chinese line", () => {
  const phrases = PHRASES as Record<string, string>;
  const tables = (["list", "feed", "hot"] as const).map((name) => ({
    zh: Object.entries(zh[name] as Record<string, string>),
    en: en[name] as Record<string, string>,
  }));
  for (const [key, chinese] of Object.entries(FEED_WORDS_ZH)) {
    // One Chinese line can have two English ones in the old tables (筛选 is both "Filter" and "Apply"): any of them.
    const candidates = new Set(tables.flatMap((table) => table.zh.filter(([, value]) => value === chinese).map(([name]) => table.en[name]!)));
    if (!candidates.size && phrases[chinese] !== undefined) candidates.add(phrases[chinese]);
    assert.ok(candidates.size > 0, `${key}: the old reader has no English for ${chinese}`);
    const english = FEED_WORDS_EN[key as keyof typeof FEED_WORDS_EN];
    assert.ok(candidates.has(english), `${key}: ${english} is not among ${[...candidates].join(" | ")}`);
  }
});
