// Pages come from other people's servers. Whatever is in one, reading it takes time in step with its length, never with
// its square: 400,000 times "<" held the worker for a minute, and 5,000 spaces after "```json" for seventeen seconds.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRobots } from "../packages/backend/src/acquisition/robots.ts";
import { markdownToHtml, readable } from "../packages/backend/src/content/extract.ts";
import { cleanArticleTextForLLM } from "../packages/backend/src/editorial/writing.ts";
import { stripTags } from "../packages/backend/src/lib/text.ts";
import { extractJson } from "../packages/backend/src/providers/llm.ts";
import { jsonListDocument } from "../packages/backend/src/sources/json-list.ts";
import { readLabeledPublicationDate } from "../packages/backend/src/sources/labeled-date.ts";
import { imagesFrom } from "../packages/backend/src/sources/rss.ts";
import { fromMarkdown } from "../packages/backend/src/sources/web-list.ts";

const long = (piece: string) => piece.repeat(Math.ceil(400_000 / piece.length));
const pages = [
  long("<"),
  long("<script"),
  long("<script>"),
  long("<style "),
  long("<img "),
  long("<meta "),
  long("<br>"),
  long("<div>a"),
  long("<b>"),
  long("<p><li>a"),
  long("<table>"),
  long("["),
  long("!["),
  long("\\["),
  long("[a]("),
  long("![a]("),
  long("[abcdef](https:"),
  long('[abcdef](/ "'),
  `# ${long(" ")}x\ny`,
  `${long("[")}](/x)`,
  `${long("**")}[abcdef](/x)`,
  `${long(" ")}x`,
  `${long('$RC("B:0","S:0")   ')}x`,
];
const list = { id: "s", name: "s", kind: "json", url: "https://a.example/", config: { mode: "html_json_key", jsonKey: "items" } } as never;
const readers: Record<string, (page: string) => unknown> = {
  stripTags,
  cleanArticleTextForLLM,
  readLabeledPublicationDate,
  parseRobots: (page) => parseRobots(page, "*"),
  extractJson: (page) => extractJson(`\`\`\`json ${page}`),
  readable: (page) => readable(`<html><body><p>a</p><script>${page}</script></body></html>`, "https://a.example/"),
  body: (page) => readable(`<html><body>${page}</body></html>`, "https://a.example/"),
  markdownToHtml,
  fromMarkdown: (page) => fromMarkdown(page, "https://a.example/", { ...(list as object), config: { linksStartLine: true } } as never),
  imagesFrom: (page) => imagesFrom(page, "https://a.example/"),
  jsonList: (page) => jsonListDocument(page, list, "2026-01-01T00:00:00Z"),
};
for (const [name, read] of Object.entries(readers))
  test(`${name} takes a hostile page in its stride`, () => {
    for (const page of pages) {
      const started = performance.now();
      try {
        read(page);
      } catch {
        // Refusing it is fine too.
      }
      const ms = performance.now() - started;
      assert.ok(ms < 2_000, `${name}: ${Math.round(ms)} ms for ${JSON.stringify(page.slice(0, 20))}…`);
    }
  });

test("a whole act and a long tariff table are read, however many sections and rows they have", () => {
  const page = (body: string) => `<html><head><title>T</title></head><body><div><div><main><article>${body}</article></main></div></div></body></html>`;
  const line = "The holder of a mining concession shall pay the canon each year. ";
  const sections = Array.from(
    { length: 4_500 },
    (_, i) => `<div><h3><span>Section ${i}</span></h3><div><p><span>(1)</span> ${line}</p><p><span>(2)</span> ${line}</p></div></div>`,
  );
  const rows = Array.from({ length: 5_000 }, (_, i) => `<tr>${`<td>${i} ore</td>`.repeat(8)}</tr>`);
  assert.match(readable(page(sections.join("")), "https://a.example/")!.text, /Section 4499/);
  assert.match(readable(page(`<table><tbody>${rows.join("")}</tbody></table>`), "https://a.example/")!.text, /4999 ore/);
});
