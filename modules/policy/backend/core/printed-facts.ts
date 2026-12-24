/**
 * What an official page prints of its own document: title, number, issuing body, kind of instrument, and the link to
 * the published original (TASK-1063).
 *
 * The archive identifies a document by its address and by what the source registration states. It stays that way, so that
 * reading a page better never makes a new revision or a new paid step. What readers, the instrument gate and the model
 * are told of a document comes from here: from the archived page itself, by the places its source names.
 */
import type * as cheerio from "cheerio";
import { type AnyNode, isTag, isText } from "domhandler";
import { issuerNameZh } from "@amp/industry/policy-issuers";
import { fileAddress } from "./annex-links.ts";
import type { PolicyAutomationProfile } from "./automation-profile.ts";

type Printed = NonNullable<PolicyAutomationProfile["printed"]>;
type Part = NonNullable<Printed["title"]>[number];
export type PrintedFacts = { title?: string; number?: string; issuer?: string; type?: string; link?: string };
type Archived = {
  originalTitle: string;
  titleZh?: string;
  documentNumber: string | null;
  authority: string | null;
  documentType: string | null;
  officialUrl: string;
};
/** Of the document's source: its forms, whose addresses nobody can open as a link, and its official register. */
type Source = { forms: readonly string[]; register: string };
/** A document as it is told. `documentType` stays the archive's, which permissions are bound to. */
export type AsPrinted<T> = T & {
  /** The issuing body in the page's own words: what the gate and the model read. `authority` is what readers are told, in Chinese where the name is known. */
  issuer: string | null;
  /** Who published the page the document was taken from: a gazette, a ministry's law portal, or the issuing body itself. */
  publisher: string | null;
  /** The kind of instrument the gate goes by. */
  instrumentType: string | null;
  /** Where readers are sent for the original. */
  link: string;
  forms: readonly string[];
};
const fromForm = (url: string, forms: readonly string[]) => forms.some((form) => url.startsWith(`${form}?`));
/** Where readers are sent for one of the document's files: to the document where only a posted form hands the file out. */
export const readerLink = ({ officialUrl, link, forms }: AsPrinted<{ officialUrl: string }>, url: string): string =>
  url === officialUrl || fromForm(url, forms) ? link : url;

/** Elements that stand inside a line. Any other is a line of its own ("\n"), which the markup shows by no white space at all. */
const IN_LINE = new Set("a,abbr,b,bdi,cite,em,font,i,ins,label,mark,small,span,strong,sub,sup,time,u".split(","));
const words = (nodes: readonly AnyNode[]): string =>
  nodes
    .map((node) => {
      if (isText(node)) return squeeze(node.data);
      if (!isTag(node) || node.name === "script" || node.name === "style") return "";
      return IN_LINE.has(node.name) ? words(node.children) : `\n${words(node.children)}\n`;
    })
    .join("");
const squeeze = (text: string) => text.replace(/\s+/gu, " ");
const squash = (text: string) => squeeze(text).trim();
/** Chinese words that go on in the next line are one run; a space the page has of its own is a pause and stays. */
const BROKEN = /(?<=[\p{Script=Han}（）《》“”、，；：])\s*\n\s*(?=[\p{Script=Han}（）《》“”、，；：])/gu;
/** One place on the page: its text, what the pattern takes of it, or the words `value` puts together from that. */
function read($: cheerio.CheerioAPI, part: Part, oneLine = false): string {
  const node = $(part.selector).first();
  if (!node.length) return "";
  const lines = words(node.toArray()),
    text = squash(node.attr("content") ?? (oneLine ? lines.replace(BROKEN, "") : lines));
  if (!part.pattern) return part.value ?? text;
  const match = new RegExp(part.pattern, "u").exec(text);
  if (!match) return "";
  return squash(part.value ? part.value.replace(/\$(\d)/g, (_, group: string) => match[Number(group)] ?? "") : (match[1] ?? ""));
}
const firstOf = ($: cheerio.CheerioAPI, parts: readonly Part[] = []) => parts.map((part) => read($, part)).find(Boolean);

/** A title is everything its places say, one after the other; of the other facts the first place that says something counts. */
export function readPrintedFacts($: cheerio.CheerioAPI, printed: Printed | undefined, url: string): PrintedFacts {
  if (!printed) return {};
  const title = (printed.title ?? [])
    .map((part) => read($, part, true))
    .filter(Boolean)
    .reduce((said, part) => (said ? `${said}${/[.。]$/u.test(said) ? "" : "."} ${part}` : part), "");
  const facts = {
    title,
    number: firstOf($, printed.number),
    issuer: firstOf($, printed.issuer),
    type: firstOf($, printed.type),
    link: printed.link && fileAddress($(printed.link).first().attr("href"), url),
  };
  return Object.fromEntries(Object.entries(facts).filter(([, value]) => value));
}

/** Chinese pages list joint issuers side by side; past three, readers are told the first three and how many there are. */
function issuers(printed: string): string {
  if (!/\p{Script=Han}/u.test(printed)) return issuerNameZh(printed) ?? printed;
  const names = printed.split(/[\s、，]+/u).filter(Boolean);
  return names.length > 3 ? `${names.slice(0, 3).join("、")}等 ${names.length} 部门` : names.join("、");
}

/** An archived document with the page's own words where they were found, else with what the archive has. */
export function asPrinted<T extends Archived>(archived: T, printed: PrintedFacts, source?: Source): AsPrinted<T> {
  const title = printed.title ?? squash(archived.originalTitle),
    forms = source?.forms ?? [];
  return {
    ...archived,
    originalTitle: title,
    ...(archived.titleZh ? { titleZh: title } : {}),
    documentNumber: printed.number ?? archived.documentNumber,
    authority: printed.issuer ? issuers(printed.issuer) : archived.authority,
    issuer: printed.issuer ?? archived.authority,
    publisher: archived.authority,
    instrumentType: printed.type ?? archived.documentType,
    link: printed.link ?? (source && fromForm(archived.officialUrl, forms) ? source.register : archived.officialUrl),
    forms,
  };
}
