/**
 * The annexes an official page lists, by the rule its source gives (TASK-1063). Fetching them, the fingerprint of the
 * page and what a reader is told of them all go by this one reading.
 */
import type * as cheerio from "cheerio";
import { type Element, isTag } from "domhandler";
import type { ExtractionProfile } from "./extraction-parse.ts";

/** `url` is null where the page lists an annex and gives no address it could be fetched from. */
export type AnnexLink = { url: string | null; words: string };

/** Where a link leads; null where it leads nowhere else. Offices go on writing http: for files they serve over https:, and nothing is fetched in the open. */
export function fileAddress(link: string | undefined, base: string): string | null {
  const target = link?.trim();
  if (!target || target.startsWith("#") || !URL.canParse(target, base)) return null;
  const url = new URL(target, base);
  if (url.protocol === "http:") url.protocol = "https:";
  return url.protocol === "https:" ? url.toString() : null;
}

/** The nodes the rule picks. Pictures are read with the text they stand in (pipeline/reading/html.ts), wherever the rule finds them. */
const picked = ($: cheerio.CheerioAPI, selector: string): Element[] =>
  $(selector)
    .toArray()
    .filter(isTag)
    .filter((node) => node.name !== "img");
/** What the page writes where an annex's address should be: its link, or the call that has the parts of it. */
const written = (node: Element, rule: ExtractionProfile["attachmentLink"]) => (rule ? node.attribs[rule.attribute] : (node.attribs.href ?? node.attribs.src));
export const annexReferences = ($: cheerio.CheerioAPI, profile: ExtractionProfile): string[] =>
  profile.attachmentSelector ? picked($, profile.attachmentSelector).map((node) => written(node, profile.attachmentLink) ?? "") : [];

export function annexLinks($: cheerio.CheerioAPI, profile: ExtractionProfile, base: string): AnnexLink[] {
  if (!profile.attachmentSelector) return [];
  const rule = profile.attachmentLink,
    pattern = rule && new RegExp(rule.pattern, "u"),
    links: AnnexLink[] = [];
  for (const node of picked($, profile.attachmentSelector)) {
    const words = $(node).text().replace(/\s+/gu, " ").trim().slice(0, 120);
    let link: string | undefined = written(node, rule);
    if (rule) {
      const parts = pattern!.exec(link ?? "");
      link = parts ? rule.url.replace(/\$(\d)/g, (_, group: string) => encodeURIComponent(parts[Number(group)] ?? "")) : undefined;
    }
    const url = fileAddress(link, base);
    if (url === base) continue;
    // An icon beside the words often links the same file.
    const same = url && links.find((other) => other.url === url);
    if (!same) links.push({ url, words });
    else if (words.length > same.words.length) same.words = words;
  }
  return links;
}
