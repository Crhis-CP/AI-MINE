/**
 * All files of one archived document to what it says (TASK-1062): its page and every attachment as paragraphs and
 * tables, and in plain words what was not read. No database and no network; the exam reads archived files with it too.
 *
 * The document's own text is read in full or not at all. An attachment that cannot be read is left out and named, and
 * the document goes on; one that is still to be fetched or recognised holds the document until it is there.
 */
import { sha256, stableJson } from "@amp/backend/lib/ids";
import * as cheerio from "cheerio";
import type { Element } from "domhandler";
import { type AnnexLink, annexLinks, fileAddress } from "../../core/annex-links.ts";
import { sourceAnnotations, xmlReadingHtml } from "../../core/annotations.ts";
import { PolicyEncodingError } from "../../core/encoding.ts";
import {
  decodeOriginal,
  type ExtractionProfile,
  fileName,
  type OriginalNode,
  type PolicyExtraction,
  type ResourceExtraction,
} from "../../core/extraction-parse.ts";
import { annexedRules } from "./annexed-rules.ts";
import { type LinkedFile, linksAnnex, missingAnnexes, quoted } from "./annexes.ts";
import { type FileRecognition, readFile } from "./file.ts";
import { FILE_ADDRESS, readingMarkup, readPage, squash } from "./html.ts";
import { fileKind } from "./kind.ts";

export type SourceFile = {
  url: string;
  sha256: string | null;
  body: Uint8Array | null;
  mediaType: string | null;
  reason: string | null;
  attachment: boolean;
  /** As archived: a file over the size limit is not fetched again, a missing one is. */
  state: "acquired" | "missing" | "failed" | "blocked_capacity";
  /** False for an attachment the document no longer waits for. */
  required?: boolean;
};
/** What the recognition of a file gave; null while it has none. */
export type Recognised = (file: { sha256: string }) => FileRecognition | null;
type NodeDraft = Omit<OriginalNode, "id" | "ordinal">;
type Page = {
  nodes: NodeDraft[];
  gaps: string[];
  /** Addresses of the pictures in the text that may carry words of it. */
  pictures: string[];
  lostPictures: number;
  /** The words each linked address is linked by. */
  titles: Map<string, string>;
  /** Links in the text that lead to a file or say that they lead to an annex; null for one without a usable address. */
  files: AnnexLink[];
  /** What the source's rule for attachments picks here, those without a usable address included. */
  listed: AnnexLink[];
};

/** Wrappers of the Justice Canada and legislation.gov.uk vocabularies: what is inside them are the blocks. */
const XML_WRAPPER = /^(?:Regulation|Statute|Body|Schedule|RegulationPiece|TableGroup)$/iu;
function readMarkup(file: SourceFile & { body: Uint8Array }, profile: ExtractionProfile): Page {
  const page: Page = { nodes: [], gaps: [], pictures: [], lostPictures: 0, titles: new Map(), files: [], listed: [] };
  const xml = /xml/iu.test(file.mediaType ?? "") && !/html/iu.test(file.mediaType ?? ""),
    decoded = decodeOriginal(file.body, file.mediaType);
  if (xml && /<!DOCTYPE|<!ENTITY|\0/iu.test(decoded)) return { ...page, gaps: ["XML外部实体、文档类型或字符完整性未通过"] };
  const $ = xml ? cheerio.load(decoded, { xml: true }) : cheerio.load(decoded),
    selected = profile.bodySelector ? $(profile.bodySelector) : null,
    body = selected?.length === 1 ? (selected[0] as Element) : null;
  if (!body) return { ...page, gaps: ["正文选择器未明确或未唯一命中"] };
  page.listed = annexLinks($, profile, file.url);
  for (const { url, words } of page.listed) if (url && words) page.titles.set(url, words);
  const add = (block: { html: string; text: string }, element: Element) =>
    page.nodes.push({ text: block.text, html: block.html, selector: profile.bodySelector!, annotations: sourceAnnotations($, element, file.sha256 ?? "") });
  if (xml) {
    if ($(body).find("img,svg,object,embed,iframe,math,Image,Formula").length) page.gaps.push("正文含未核验图件、公式或嵌入材料");
    const unwrap = (element: Element): Element[] => (XML_WRAPPER.test(element.name) ? $(element).children().toArray().flatMap(unwrap) : [element]);
    for (const element of $(body).children().toArray().flatMap(unwrap)) {
      const block = readingMarkup(xmlReadingHtml($, element), file.url);
      if (squash(block.text)) add(block, element);
    }
    if (squash($(body).text()) !== squash(page.nodes.map((node) => node.text).join(""))) page.gaps.push("正文有文字没有归进段落");
  } else {
    const read = readPage($, body, { url: file.url, ...(profile.omitSelector ? { omit: profile.omitSelector } : {}) });
    for (const block of read.blocks) add(block, block.element);
    page.gaps.push(...read.gaps);
    page.pictures.push(...read.pictures);
    page.lostPictures = read.lostPictures;
    for (const link of $("a[href]").toArray()) {
      const words = $(link).text().replace(/\s+/gu, " ").trim(),
        url = fileAddress($(link).attr("href"), file.url);
      if (words && url) page.titles.set(url, words.slice(0, 120));
    }
    for (const link of $(body).find("a").toArray()) {
      const href = $(link).attr("href") ?? "",
        words = $(link).text().replace(/\s+/gu, " ").trim();
      if ((!FILE_ADDRESS.test(href) && !linksAnnex(words)) || (profile.omitSelector && $(link).closest(profile.omitSelector).length)) continue;
      const url = fileAddress(href, file.url);
      // A picture of a file type often links the same file as the words beside it.
      if (!page.files.some((file) => file.url !== null && file.url === url)) page.files.push({ url, words: words || (url && page.titles.get(url)) || "" });
    }
  }
  // An annex listed beside the text is as much one of the document's files as one linked in it.
  for (const { url, words } of page.listed) if (url && !page.files.some((other) => other.url === url)) page.files.push({ url, words });
  if (!page.nodes.length) page.gaps.push("正文没有可提取节点");
  return page;
}

/**
 * The files that belong to a document by its page: the annexes its source's rule picks, then the pictures that may
 * carry words of it, each in the order of the page. `closed` is false when an annex among them has no address.
 */
export function pageFiles(file: SourceFile & { body: Uint8Array }, profile: ExtractionProfile): { annexes: string[]; pictures: string[]; closed: boolean } {
  const page = readMarkup(file, profile),
    concerns = !profile.filesOnlyIf || new RegExp(profile.filesOnlyIf, "u").test(page.nodes.map((node) => node.text).join("\n"));
  if (!concerns) return { annexes: [], pictures: [], closed: !page.listed.length };
  const annexes = page.listed.flatMap(({ url }) => url ?? []);
  return { annexes, pictures: page.pictures.filter((url) => !annexes.includes(url)), closed: annexes.length === page.listed.length };
}

export async function readDocument(
  original: { revisionId: string; language: string; title: string; resources: readonly SourceFile[] },
  profile: ExtractionProfile,
  recognised: Recognised = () => null,
): Promise<PolicyExtraction> {
  const pictures = new Set<string>(),
    titles = new Map<string, string>(),
    unread: string[] = [],
    /** Attachments of which something is there and something is not. */
    inPart = new Set<string>();
  let listed = 0,
    lostPictures = 0,
    linked: Page["files"] = [];
  const read = async (file: SourceFile): Promise<ResourceExtraction> => {
    const title = titles.get(file.url) ?? (pictures.has(file.url) ? "正文里的图片" : undefined),
      result: ResourceExtraction = { url: file.url, sha256: file.sha256, state: "extracted", nodes: [], gaps: [], ...(title ? { title } : {}) };
    const who = !file.attachment ? "正文" : pictures.has(file.url) ? "正文里的图片" : `附件“${title ?? fileName(file.url)}”`;
    const tooLarge = (words: string): ResourceExtraction =>
      file.attachment ? { ...result, state: "left_out", unread: [who + words] } : { ...result, state: "blocked_capacity", gaps: [who + words] };
    if (!file.body)
      return file.state === "blocked_capacity"
        ? tooLarge("文件太大，没有取回，也没有读。")
        : file.attachment && file.required === false
          ? { ...result, state: "left_out", unread: [`${who}没有取到，没有读。`] }
          : { ...result, state: "incomplete", gaps: [file.reason ?? "原件未取得"], ...(file.attachment ? { unread: [`${who}还没有取到。`] } : {}) };
    if (file.body.byteLength > profile.maxBytes) return tooLarge("文件太大，没有读。");
    const kind = fileKind(file.body, file.mediaType);
    let drafts: NodeDraft[];
    if (kind === "page") {
      const page = readMarkup({ ...file, body: file.body }, profile);
      if (!file.attachment) {
        for (const url of page.pictures) pictures.add(url);
        for (const [url, words] of page.titles) titles.set(url, words);
        ({ lostPictures, files: linked } = page);
        listed = page.listed.length;
      }
      // A web page where a file should be: a notice of maintenance, a viewer. It says nothing of the document.
      if (file.attachment && (page.gaps.length || pictures.has(file.url)))
        return { ...result, state: "left_out", unread: [`${who}打开是一个网页，不是文件，没有读。`] };
      drafts = page.nodes;
      result.gaps.push(...page.gaps);
    } else {
      const reading = await readFile(kind, file.body, who, profile.maxPages, file.sha256 ? recognised({ sha256: file.sha256 }) : null);
      if (reading.waits)
        return {
          ...result,
          state: "incomplete",
          waits: true,
          gaps: [`${who}等待文字识别`],
          unread: [`${who}要先识别文字才能读，还没有识别。`],
        };
      // Of the document's own text nothing may be missing; an attachment is used as far as it was read.
      if (!file.attachment) result.gaps.push(...reading.lost);
      const left = file.attachment ? [...reading.lost, ...reading.aside] : reading.aside;
      if (file.attachment && !reading.blocks.length) return { ...result, state: "left_out", unread: left };
      if (left.length) result.unread = left;
      if (file.attachment && reading.lost.length) inPart.add(file.url);
      if (reading.caution) result.caution = reading.caution;
      drafts = reading.blocks;
    }
    if (drafts.some((node) => /[\uFFFD\0]/u.test(node.text))) result.gaps.push("字符完整性未通过");
    if (Buffer.byteLength(drafts.map((node) => node.text).join("")) > profile.maxTextBytes) return tooLarge("文字太多，没有读。");
    result.nodes = drafts.map((node, ordinal) => ({ ...node, ordinal, id: sha256(stableJson([file.sha256, ordinal, node])) }));
    if (result.gaps.length) result.state = "incomplete";
    return result;
  };

  const resources: ResourceExtraction[] = [];
  for (const file of original.resources) {
    try {
      resources.push(await read(file));
    } catch (error) {
      const gap = error instanceof PolicyEncodingError ? error.message : "原件解码或结构解析失败";
      resources.push({ url: file.url, sha256: file.sha256, state: "incomplete", nodes: [], gaps: [gap] });
    }
  }
  const attached = original.resources.filter((file) => file.attachment && !pictures.has(file.url)),
    known = new Set(original.resources.map((file) => file.url)),
    name = (url: string | null, words: string) => words || (url ? fileName(url) : "附件");
  const readAs = (url: string) => resources.find((resource) => resource.url === url),
    nodesOf = (url: string) => readAs(url)?.nodes ?? [],
    body = resources[0]?.nodes ?? [],
    files = attached.map(({ url }) => ({ url, words: name(url, titles.get(url) ?? ""), taken: true, text: nodesOf(url) })),
    missed: LinkedFile[] = linked
      .filter((file) => !file.url || !known.has(file.url))
      .map((file) => ({ words: name(file.url, file.words), taken: false, blind: !file.url }));
  const pictured = [...pictures].flatMap((url) => nodesOf(url).map((node) => node.text));
  unread.push(...missingAnnexes(body, original.language, [...files, ...missed], pictured));
  // Where the rules themselves stand in an annex, it is read like the text itself: in full, or nothing is said of them.
  const inFull = files.map((file) => ({ ...file, taken: readAs(file.url)?.state === "extracted" && !inPart.has(file.url) })),
    rules = annexedRules(original.title, body, original.language, [...inFull, ...missed], pictured);
  for (const file of inFull) if (rules.files.has(file)) readAs(file.url)!.decisive = true;
  if (rules.unread.length) unread.unshift(`具体内容写在${quoted(rules.unread)}里，本站没有读全，所以只列基本信息，没有解读。`);
  // What the source's own rule picks and no address leads to: only when nothing was said of it yet.
  if (listed > attached.length && !unread.length) unread.push(`来源页面列出 ${listed} 份附件，本站只取到 ${attached.length} 份，其余没有读。`);
  const absent = lostPictures + [...pictures].filter((url) => !original.resources.some((file) => file.url === url)).length;
  if (absent) unread.push(`正文里有 ${absent} 张图片没有取到，图里的文字没有读。`);
  const is = (state: ResourceExtraction["state"]) => resources.some((resource) => resource.state === state);
  return {
    revisionId: original.revisionId,
    state: is("blocked_capacity") ? "blocked_capacity" : is("incomplete") ? "incomplete" : "extracted",
    gaps: rules.unread.map(({ name: annex }) => `附件里的规定没有读全：${annex}`),
    resources,
    ...(unread.length ? { unread } : {}),
  };
}
