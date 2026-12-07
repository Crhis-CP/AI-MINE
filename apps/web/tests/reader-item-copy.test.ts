// The rewritten article page (TASK-0901) says what the old one says: each English line is the old phrase book's
// English for the same Chinese line, category tags read as on the old page, and the search and share tags are the
// old helper's. The old reader's modules are loaded through Vite like reader-shell.test.ts. Delete the comparisons
// with the old reader when it is deleted.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { CATEGORY_LABELS } from "@amp/industry/taxonomy";
import { en } from "../app/i18n/en.ts";
import { PHRASES } from "../app/i18n/phrases.ts";
import { zh } from "../app/i18n/zh.ts";
import { CATEGORY_EN, ITEM_WORDS_EN, ITEM_WORDS_ZH, tagLabel } from "../reader/item/words.ts";
import { breadcrumbLd, pageMeta } from "../reader/lib/meta.ts";

const file = (value: string) => fileURLToPath(new URL(value, import.meta.url));

test("every English line is the old phrase book's English for the same Chinese line", () => {
  const phrases = PHRASES as Record<string, string>;
  const lists = Object.entries(zh.list as Record<string, string>);
  for (const [key, chinese] of Object.entries(ITEM_WORDS_ZH)) {
    const fromList = lists.find(([, value]) => value === chinese)?.[0];
    const expected = phrases[chinese] ?? (fromList ? (en.list as Record<string, string>)[fromList] : undefined);
    assert.ok(expected !== undefined, `${key}: the old reader has no English for ${chinese}`);
    assert.equal(ITEM_WORDS_EN[key as keyof typeof ITEM_WORDS_EN], expected, key);
  }
});

test("a category tag reads in English on the English interface; other tags and the Chinese interface keep the tag", () => {
  assert.deepEqual(CATEGORY_EN, en.categories);
  for (const [key, label] of Object.entries(CATEGORY_LABELS as Record<string, string>)) {
    assert.equal(tagLabel(label, "en"), (en.categories as Record<string, string>)[key]);
    assert.equal(tagLabel(label, "zh"), label);
  }
  assert.equal(tagLabel("锂", "en"), "锂");
});

test("search and share tags are the old helper's, in both languages, indexable or not", async () => {
  const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  after(() => server.close());
  // The old server registers the English phrases at start (app/entry.server.tsx); its meta helper reads them.
  const i18n = (await server.ssrLoadModule(file("../app/i18n/index.ts"))) as { registerEnglishPhrases: (phrases: unknown) => void };
  i18n.registerEnglishPhrases(PHRASES);
  const old = (await server.ssrLoadModule(file("../app/lib/seo.ts"))) as {
    pageMeta: (input: Record<string, unknown>) => unknown[];
    breadcrumbLd: (items: Array<{ name: string; path: string }>) => unknown;
  };
  const base = "https://example.com";
  const before = process.env.SITE_URL;
  process.env.SITE_URL = base;
  const state = globalThis as { __ampRequestPath?: () => string | undefined };
  const previous = state.__ampRequestPath;
  after(() => {
    process.env.SITE_URL = before;
    state.__ampRequestPath = previous;
  });
  const trail = [
    { name: "AI矿策", path: "/" },
    { name: "精选", path: "/" },
    { name: "一篇报道", path: "/items/abc" },
  ];
  for (const locale of ["zh", "en"] as const) {
    state.__ampRequestPath = () => (locale === "en" ? "/en/items/abc" : "/items/abc");
    for (const noindex of [false, true])
      for (const description of ["导读一句。", null]) {
        const input = { title: "一篇报道", path: "/items/abc", image: "/og/items/abc.png", type: "article" as const, noindex };
        assert.deepEqual(
          pageMeta({ ...input, base, locale, description, jsonLd: breadcrumbLd(base, trail) }),
          old.pageMeta({ ...input, description: description ?? undefined, jsonLd: old.breadcrumbLd(trail) }),
          `${locale} noindex=${noindex} description=${description}`,
        );
      }
  }
});
