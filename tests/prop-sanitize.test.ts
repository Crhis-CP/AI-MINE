// Laws of the body cleaner (content/sanitize.ts), checked on generated HTML instead of hand-picked pages.
// Past fixes of this kind: #270 (cleaning boundaries), the noscript/CDATA advisories (sanitize-advisories.test.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkBodyImages, sanitizeBody, trimTrailingChrome, unwrapProxyUrl } from "@amp/backend/content/sanitize";
import * as cheerio from "cheerio";
import fc from "fast-check";
import { anyHtml, articleUrl, holds, tidyHtml } from "./prop-arbitraries.ts";

const BASE = "https://source.invalid/base/page.html";
const TAGS = new Set(
  "p br hr h2 h3 h4 h5 ul ol li blockquote pre code table thead tbody tfoot tr th td caption a img figure figcaption strong em b i u s del sup sub mark span dl dt dd picture video".split(
    " ",
  ),
);
const ATTRIBUTES: Record<string, string[]> = {
  a: ["href", "title"],
  blockquote: ["cite"],
  img: ["src", "alt", "width", "height", "title"],
  video: ["src", "poster", "width", "height"],
  code: ["class"],
  pre: ["class"],
  th: ["colspan", "rowspan", "align"],
  td: ["colspan", "rowspan", "align"],
};
/**
 * The start tags of a serialised body, read from its text: a second parse would hide what it repairs
 * (a table cell outside a table is dropped by the HTML parser and so would never be checked).
 */
const START_TAG = /<([a-z][a-z0-9-]*)((?:\s+[^\s=>"]+(?:="[^"]*")?)*)\s*\/?>/gi;
function startTags(html: string): { name: string; attribs: Record<string, string> }[] {
  // Every "<" of the body must belong to a tag this reader understands, or a tag could pass unchecked.
  assert.equal(
    html
      .replace(START_TAG, "")
      .replace(/<\/[a-z][a-z0-9-]*\s*>/gi, "")
      .includes("<"),
    false,
    `a tag the reader did not match in ${html}`,
  );
  return [...html.matchAll(START_TAG)].map((tag) => ({
    name: tag[1]!.toLowerCase(),
    attribs: Object.fromEntries(
      [...tag[2]!.matchAll(/([^\s=>"]+)(?:="([^"]*)")?/g)].map((pair) => [
        pair[1]!.toLowerCase(),
        (pair[2] ?? "").replace(/&quot;/g, '"').replace(/&amp;/g, "&"),
      ]),
    ),
  }));
}

/** The scheme a browser would act on: it drops whitespace and control characters before reading it. */
const scheme = (value: string) => /^([a-z][a-z0-9+.-]*):/i.exec([...value].filter((ch) => ch > " ").join(""))?.[1]?.toLowerCase();

test("INV-10 body side: the cleaned body holds only allowed tags, attributes and link schemes", () => {
  holds(anyHtml, (html) => {
    const out = sanitizeBody(html, BASE);
    for (const el of startTags(out)) {
      assert.ok(TAGS.has(el.name), `tag <${el.name}> in ${out}`);
      for (const [name, value] of Object.entries(el.attribs)) {
        assert.ok(ATTRIBUTES[el.name]?.includes(name), `attribute ${name} on <${el.name}> in ${out}`);
        if (!["href", "src", "poster", "cite"].includes(name)) continue;
        const found = scheme(value);
        assert.ok(!found || found === "http" || found === "https" || (el.name === "img" && name === "src" && found === "data"), `${name}="${value}" in ${out}`);
      }
    }
  });
});

test("INV-10 body side, every case: each kept tag loses each attribute outside its own list", () => {
  // A finite table, so it is walked whole instead of sampled.
  const names = [
    "onclick",
    "onerror",
    "onload",
    "onmouseover",
    "style",
    "srcdoc",
    "formaction",
    "id",
    "class",
    "target",
    "rel",
    "data-x",
    "name",
    "is",
    ...new Set(Object.values(ATTRIBUTES).flat()),
  ];
  for (const tag of TAGS)
    for (const name of names) {
      const out = sanitizeBody(`<${tag} ${name}="https://example.com/x">x</${tag}>`, BASE);
      for (const el of startTags(out))
        for (const kept of Object.keys(el.attribs)) assert.ok(ATTRIBUTES[el.name]?.includes(kept), `<${tag} ${name}> left ${kept} on <${el.name}>: ${out}`);
    }
});

test("INV-10 body side, every case: no tag outside the list comes through, whatever it wraps or sits in", () => {
  const foreign =
    "font center marquee big small tt nobr iframe frame frameset object embed applet script style link meta base title head body html form input button select option textarea label fieldset svg math canvas audio source track map area details summary dialog slot template noscript h1 h6 div section article aside nav header footer main address custom-tag".split(
      " ",
    );
  for (const tag of foreign)
    for (const html of [
      `<${tag}>x</${tag}>`,
      `<p><${tag}>x</${tag}></p>`,
      `<${tag}><p>x</p></${tag}>`,
      `<${tag} src="https://example.com/x" href="https://example.com/x">`,
    ])
      for (const el of startTags(sanitizeBody(html, BASE))) assert.ok(TAGS.has(el.name), `${html} left <${el.name}>`);
});

test("containers a source uses for paragraphs stay separate paragraphs, in order", () => {
  const paragraph = fc.tuple(fc.constantFrom("p", "div", "section", "article"), fc.stringMatching(/^[a-z]{1,8}$/));
  holds(fc.array(paragraph, { minLength: 1, maxLength: 6 }), (parts) => {
    const out = sanitizeBody(parts.map(([tag, text]) => `<${tag}>${text}</${tag}>`).join(""), BASE);
    assert.equal(out, parts.map(([, text]) => `<p>${text}</p>`).join(""));
  });
});

test("a heading outside the kept levels moves to the nearest kept level instead of becoming plain text", () => {
  assert.equal(sanitizeBody("<h1>a</h1><h6>b</h6>", BASE), "<h2>a</h2><h5>b</h5>");
});

test("what a page hides in script, style, template and form controls never becomes body text", () => {
  holds(anyHtml, (html) => {
    const out = sanitizeBody(
      `<p>keep</p><script>SENTINEL_A</script><style>SENTINEL_B</style><template><p>SENTINEL_C</p></template><textarea>SENTINEL_D</textarea><noscript><p>SENTINEL_E</p></noscript>${html}`,
      BASE,
    );
    assert.doesNotMatch(out, /SENTINEL_/);
    assert.match(out, /keep/);
  });
});

test("cleaning is repeatable: one input always gives one body", () => {
  holds(anyHtml, (html) => assert.equal(sanitizeBody(html, BASE), sanitizeBody(html, BASE)));
});

test("a body of paragraphs with inline content is already clean: cleaning it again changes nothing", () => {
  holds(tidyHtml, (html) => {
    const once = sanitizeBody(html, BASE);
    assert.equal(sanitizeBody(once, BASE), once);
  });
});

// Counterexamples found 2026-12-08, all nesting HTML does not allow: a block inside an inline tag or a stray
// table cell or figcaption is stored as a paragraph inside a paragraph (<strong><p>甲</p></strong> →
// <p><strong><p>甲</p></strong></p>), and a link inside a link is stored nested; a second cleaning and every
// browser restructure both. TASK-0971 fixes it and removes the todo.
test("cleaning any body again changes nothing", { todo: "TASK-0971: blocks inside inline tags and links inside links are stored as they came" }, () => {
  holds(anyHtml, (html) => {
    const once = sanitizeBody(html, BASE);
    assert.equal(sanitizeBody(once, BASE), once);
  });
});

test("DR-78: after linkBodyImages no picture, nested link or video poster is left, and doing it again changes nothing", () => {
  holds(anyHtml, (html) => {
    const out = linkBodyImages(sanitizeBody(html, BASE));
    const $ = cheerio.load(out, null, false);
    assert.equal($("img").length, 0, out);
    assert.equal($("a a").length, 0, out);
    assert.equal($("video[poster]").length, 0, out);
    assert.equal(linkBodyImages(out), out);
  });
});

// The image proxy is gone (TASK-0980), stored bodies and other sites' pages still carry its addresses.
test("a picture address wrapped by the old image proxy is read back as the picture's own address", () => {
  const wrapper = fc.record({
    origin: fc.constantFrom("", "https://aiminingpolicy.com", "http://old.example.org"),
    before: fc.constantFrom("", "mode=card&", "mode=image-720&exp=1790000000&"),
    after: fc.constantFrom("", "&mode=card", "&exp=1790000000&sig=0123456789abcdef"),
    escaped: fc.boolean(),
  });
  holds(fc.tuple(articleUrl, wrapper), ([picture, { origin, before, after, escaped }]) => {
    const query = `${before}u=${encodeURIComponent(picture)}${after}`;
    const wrapped = `${origin}/api/img-proxy?${escaped ? query.replace(/&/g, "&amp;") : query}`;
    assert.equal(unwrapProxyUrl(wrapped), picture);
    assert.equal(unwrapProxyUrl(picture), picture);
    assert.match(sanitizeBody(`<p><img src="${wrapped.replace(/&(?!amp;)/g, "&amp;")}"></p>`, BASE), /^<p><img src="[^"]*"><\/p>$/);
    assert.doesNotMatch(sanitizeBody(`<p><img src="${wrapped.replace(/&(?!amp;)/g, "&amp;")}"></p>`, BASE), /img-proxy/);
  });
  for (const u of ["javascript:alert(1)", "data:text/html,x", "/relative.png", ""]) {
    const wrapped = `/api/img-proxy?u=${encodeURIComponent(u)}`;
    assert.equal(unwrapProxyUrl(wrapped), wrapped, "only a web address is taken out of the wrapper");
  }
});

test("trimTrailingChrome never empties a body, and trimming again changes nothing", () => {
  holds(anyHtml, (html) => {
    const body = sanitizeBody(html, BASE);
    const trimmed = trimTrailingChrome(body);
    if (body) assert.notEqual(trimmed.trim(), "", body);
    assert.equal(trimTrailingChrome(trimmed), trimmed);
  });
});
