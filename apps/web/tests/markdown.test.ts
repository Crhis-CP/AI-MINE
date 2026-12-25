// The terms and the privacy notice (industry/pages) stand on their pages word for word. A link to the site's own address
// stays on the site, whatever domain it is deployed at; any other address opens in a new tab.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { type Run, readStatement, runsOf } from "../reader/copy/markdown.ts";

const SITE = "https://news.example.com";
const linkOf = (line: string) => runsOf(line, SITE).find((run) => typeof run !== "string")?.href;

test("a link to the site's own address becomes an in-site path", () => {
  assert.equal(linkOf("见[关于](https://news.example.com/about)。"), "/about");
  assert.equal(linkOf("[首页](https://news.example.com)"), "/");
  assert.equal(linkOf("[隐私](/privacy)"), "/privacy");
});

test("any other address stays whole, and so opens in a new tab", () => {
  assert.equal(linkOf("[别处](https://other.example.org/about)"), "https://other.example.org/about");
  assert.equal(linkOf("[别的站](https://news.example.com.evil.test/about)"), "https://news.example.com.evil.test/about");
});

test("a statement is shown word for word, and is written in nothing the page cannot show", () => {
  for (const name of ["terms", "privacy"]) {
    const source = readFileSync(path.join(import.meta.dirname, `../../../industry/pages/${name}.md`), "utf8");
    const doc = readStatement(source, SITE);
    const written = (run: Run) => (typeof run === "string" ? run : `[${run.text}](${run.href})`);
    const again = [
      `# ${doc.title}`,
      `| 项 | 值 |\n|---|---|\n| 版本 | ${doc.version} |\n| 修订日期 | ${doc.revised} |`,
      `页首说明：`,
      `> ${doc.intro}`,
      ...doc.blocks.map((block) => ("runs" in block ? block.runs.map(written).join("") : `${"#".repeat(block.level)} ${block.text}`)),
    ].join("\n\n");
    assert.equal(again, source.trim(), name);
    for (const block of doc.blocks) {
      const said = "runs" in block ? block.runs.filter((run) => typeof run === "string").join("") : block.text;
      assert.doesNotMatch(said, /^\s*[-*>|#!]|\n|\*\*|`|https?:\/\/|\]\(/, `${name}: ${said.slice(0, 40)}`);
      if ("level" in block) assert.ok(block.level === 2 || block.level === 3, `${name}: ${said}`);
    }
  }
});
