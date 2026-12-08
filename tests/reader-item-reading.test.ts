// TASK-0901: the rewritten reading page decides its body section from v3's `reading_page` flags (TASK-0900) the same
// way the site's reading answer does from the body itself (siteItemDetail), for every combination of reading state,
// body languages, kind, completeness, quoted translation and address (Chinese or /original).
import assert from "node:assert/strict";
import { test } from "node:test";
import { siteItemDetail } from "@amp/backend/publication/detail";
import type { ItemDetail } from "@amp/contracts/site";
import { readingView } from "../apps/web/reader/item/reading.ts";
import { v3ReaderFields } from "../packages/backend/src/publication/v3-detail-reader.ts";

const STATES = [undefined, "available", "pending", "restricted", "unavailable"] as const;
const BODIES = [
  null,
  { zh: null, original: null, zhKind: null, complete: true },
  { zh: "<p>中文</p>", original: null, zhKind: "original", complete: true },
  { zh: "<p>译文</p>", original: "<p>Original</p>", zhKind: "translation", complete: true },
  { zh: "<p>部分译文</p>", original: "<p>Original</p>", zhKind: "translation", complete: false },
  { zh: null, original: "<p>Original</p>", zhKind: null, complete: false },
  { zh: "<p>中文</p>", original: null, zhKind: null, complete: true },
] as const;
const POSTS = [null, { quoted: null }, { quoted: { translation: "引用译文" } }] as const;

test("the page's body projection matches the site's for every combination", () => {
  let cases = 0;
  for (const readingState of STATES)
    for (const body of BODIES)
      for (const post of POSTS)
        for (const original of [false, true]) {
          const detail = {
            tags: [],
            readingState,
            readingMode: "full",
            body: body && { ...body },
            x: post && {
              authorName: "a",
              handle: "h",
              avatarUrl: null,
              media: [],
              quoted: post.quoted && { authorName: "q", handle: "q", url: "https://x.com/q", text: "t", ...post.quoted },
            },
            outline: [],
            relatedStories: [],
            group: null,
            story: null,
            indexable: true,
            discoveredAt: "2026-10-01T00:00:00.000Z",
            author: null,
          } as unknown as ItemDetail;
          const site = siteItemDetail(detail, original);
          const view = readingView(v3ReaderFields(detail, null, null).reading_page, original, !!detail.x);
          const label = JSON.stringify({ readingState, body, post, original });
          assert.equal(view.hasTranslation, site.hasTranslation, label);
          assert.equal(view.bodyLanguage, site.bodyLanguage, label);
          assert.equal(view.readingState, site.readingState ?? null, label);
          assert.deepEqual(
            view.body,
            site.body && { zh: !!site.body.zh, original: !!site.body.original, zhKind: site.body.zhKind, complete: site.body.complete },
            label,
          );
          assert.equal(view.deferred, !!site.body && (!!site.body.zh || !!site.body.original), label);
          cases++;
        }
  assert.equal(cases, STATES.length * BODIES.length * POSTS.length * 2);
});
