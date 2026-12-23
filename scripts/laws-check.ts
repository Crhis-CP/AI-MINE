/**
 * 核对法规底账（industry/laws）：不连数据库，不调模型。办法见 docs/runbooks/laws-register.md。
 *
 *   node scripts/laws-check.ts                          数和日子都有出处、先后排得出；列出快到期、还没人接上的
 *   node scripts/laws-check.ts --live [编号 …]           再打开官方网页，看引文是不是还逐字在
 *   node scripts/laws-check.ts --text 编号 文件 [附件编号]  用手里的官方原文核对一份：网页存的 .html，或从 PDF、Word 转出的 .txt；
 *                                                      顺带列出中文可能漏了的条件和例外，只是提醒
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { parseRobots, robotsAllows, type RobotsRules } from "../packages/backend/src/acquisition/robots.ts";
import { DEFAULT_UA } from "@amp/backend/lib/http-fetch";
import { SITE } from "@amp/industry/site";
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import { LAW_DOCUMENTS, LAW_FILES, LAW_SETS, type LawDocument } from "@amp/industry/laws";
import { conditionsToCheck, flatten, quoted, quotesOf, registerProblems } from "../industry/laws/check.ts";
import { officialText } from "../modules/policy/backend/laws/official-text.ts";
import { indexRegister, LAW_REGISTER } from "../modules/policy/backend/laws/register.ts";

/** 正文里的引文；写明出自附件的，和另一份文件里的旧条文，另外核。 */
const missing = (document: LawDocument, text: string, attachment?: string) =>
  quotesOf(document)
    .filter((row) => row.from === attachment)
    .filter((row) => !quoted(text, row.quote))
    .map((row) => `  ${row.where}：${row.quote.slice(0, 120)}`);

const hosts = new Map<string, Promise<RobotsRules>>();
async function get(url: string) {
  const response = await fetch(url, { headers: { "user-agent": DEFAULT_UA, "accept-language": "es,zh-CN;q=0.9" }, signal: AbortSignal.timeout(30_000) });
  return { status: response.status, type: response.headers.get("content-type"), body: new Uint8Array(await response.arrayBuffer()) };
}
/** 每个站第一条请求都是 robots.txt；读不到按没有规则算（404），打不开就不取。 */
function robots(origin: string) {
  let rules = hosts.get(origin);
  if (!rules) {
    rules = get(`${origin}/robots.txt`).then(({ status, body }) => {
      if (status >= 500 || status === 401 || status === 403) throw new Error(`robots.txt 打不开（${status}）`);
      return parseRobots(status === 200 ? new TextDecoder().decode(body) : "", SITE.crawlerName);
    });
    hosts.set(origin, rules);
  }
  return rules;
}
async function live(document: LawDocument): Promise<string> {
  try {
    const rules = await robots(new URL(document.url).origin);
    if (!robotsAllows(rules, document.url)) return `－ ${document.id}：robots.txt 不让取`;
    await delay(Math.max(1000, rules.delayMs));
    const { status, type, body } = await get(document.url);
    if (status !== 200) return `－ ${document.id}：打不开（${status}） ${document.url}`;
    if (/pdf|msword|officedocument/.test(type ?? "")) return `－ ${document.id}：不是网页，下载后转成文字用 --text 核`;
    const lost = missing(document, officialText(body, type));
    const attached = quotesOf(document).filter((row) => row.from).length;
    return lost.length
      ? `✗ ${document.id}：${lost.length} 段引文不在原文里了 ${document.url}\n${lost.join("\n")}`
      : `✓ ${document.id}${attached ? `（另有 ${attached} 段出自附件，没核）` : ""}`;
  } catch (error) {
    return `－ ${document.id}：打不开（${error instanceof Error ? error.message : error}）`;
  }
}

const [mode, ...rest] = process.argv.slice(2);
const find = (id: string) => {
  const document = LAW_DOCUMENTS.find((row) => row.id === id);
  if (!document) throw new Error(`底账里没有 ${id}`);
  return document;
};
const problems = registerProblems(LAW_FILES, new Set(JURISDICTIONS.map((row) => row.id)));
for (const problem of problems) console.log(`✗ ${problem}`);
console.log(`底账 ${LAW_SETS.length} 套规定、${LAW_DOCUMENTS.length} 份文件：${problems.length ? `${problems.length} 处要改` : "数、日子和先后都对得上"}`);
if (problems.length) process.exitCode = 1;
const soon = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
for (const { rule, steps } of indexRegister(LAW_REGISTER).rules.values()) {
  const { id, dates } = steps.at(-1)?.document ?? { id: "", dates: { published: "" } };
  if (dates.expires && dates.expires <= soon) console.log(`⏰ ${rule.id}：写它的 ${id} 到 ${dates.expires} 到期，还没有新的一份`);
}
if (mode === "--text") {
  const [id = "", file = "", attachment] = rest;
  const text = officialText(readFileSync(file), null);
  const lost = missing(find(id), text, attachment);
  console.log(lost.length ? `✗ ${id}：${lost.length} 段引文对不上\n${lost.join("\n")}` : `✓ ${id}：引文都逐字在原文里`);
  if (!attachment) console.log(`checked.sha256 ${createHash("sha256").update(flatten(text)).digest("hex")}`);
  const unsaid = quotesOf(find(id))
    .filter((row) => row.from === attachment)
    .flatMap((row) => conditionsToCheck(text, row).map((words) => `  ${row.where} ${words.slice(0, 160)}`));
  if (unsaid.length) console.log(`看一眼这些条件、例外中文写到了没有（只是提醒，无关的不用管）：\n${unsaid.join("\n")}`);
  if (lost.length) process.exitCode = 1;
} else if (mode === "--live") {
  // 同一个站一份一份来，不同的站同时走。
  const byHost = Map.groupBy(rest.length ? rest.map(find) : LAW_DOCUMENTS, (document) => new URL(document.url).host);
  await Promise.all(
    [...byHost.values()].map(async (documents) => {
      for (const document of documents) {
        const line = await live(document);
        console.log(line);
        if (line.startsWith("✗")) process.exitCode = 1;
      }
    }),
  );
}
