// The rewritten news lists (TASK-0906) say what the old ones say: each English line is the old phrase book's English
// for the same Chinese line (app/i18n/phrases.ts, or the `list`, `feed`, `hot`, `map` and `local` tables of zh.ts/en.ts). Delete with
// the old reader.
import assert from "node:assert/strict";
import { test } from "node:test";
import { en } from "../app/i18n/en.ts";
import { PHRASES } from "../app/i18n/phrases.ts";
import { zh } from "../app/i18n/zh.ts";
import { SITE } from "@amp/industry/site";
import { FEED_WORDS_EN, FEED_WORDS_ZH } from "../reader/feed/words.ts";
import { HOME_TITLE_EN } from "../reader/lib/meta.ts";

test("every English line of the news lists is the old phrase book's English for the same Chinese line", () => {
  const phrases = PHRASES as Record<string, string>;
  // A table's nested lines (the map's windows and spans) by their dotted names.
  const flat = (value: object, prefix = ""): Array<[string, string]> =>
    Object.entries(value).flatMap(
      ([name, line]): Array<[string, string]> =>
        typeof line === "string" ? [[`${prefix}${name}`, line]] : typeof line === "object" && line ? flat(line, `${prefix}${name}.`) : [],
    );
  const tables = (["list", "feed", "hot", "map", "local"] as const).map((name) => ({
    zh: flat(zh[name]),
    en: Object.fromEntries(flat(en[name])),
  }));
  for (const [key, chinese] of Object.entries(FEED_WORDS_ZH)) {
    // One Chinese line can have two English ones in the old tables (筛选 is both "Filter" and "Apply"; 取消 is "Clear" on
    // the map and "Cancel" in the phrase book): any of them.
    const candidates = new Set(tables.flatMap((table) => table.zh.filter(([, value]) => value === chinese).map(([name]) => table.en[name]!)));
    if (phrases[chinese] !== undefined) candidates.add(phrases[chinese]);
    assert.ok(candidates.size > 0, `${key}: the old reader has no English for ${chinese}`);
    const english = FEED_WORDS_EN[key as keyof typeof FEED_WORDS_EN];
    assert.ok(candidates.has(english), `${key}: ${english} is not among ${[...candidates].join(" | ")}`);
  }
});

test("the home page's English title is the old phrase book's", () => {
  assert.equal(HOME_TITLE_EN, (PHRASES as Record<string, string>)[SITE.homeTitle]);
});
