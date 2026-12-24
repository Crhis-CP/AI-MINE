/**
 * The body of an official page to paragraphs, lists and tables (TASK-1062). Pure: a parsed page in, blocks out.
 *
 * - What a reader sees as one block is one block here, whatever the page wraps around it; words that stand bare between
 *   two blocks are a paragraph too.
 * - Lines are written into the markup: white space of the page's source is laid out as a browser does, and where a
 *   <br>, a new block, a table row or a cell separates words the text itself has a line end or a tab. Whatever takes the
 *   words out of the markup later (quotes, translation, provisions) sees the lines a reader sees.
 * - A picture that may carry words of the document is named; icons, buttons and spacers are not.
 * - Every word of the body is in exactly one block, which is checked, not assumed.
 */
import * as cheerio from "cheerio";
import { type AnyNode, type Element, isTag, isText, type Text } from "domhandler";
import { fileAddress } from "../../core/annex-links.ts";
import { policySemanticHtml } from "../../core/semantic-html.ts";

export type PageBlock = { html: string; text: string; element: Element };
export type PageReading = {
  blocks: PageBlock[];
  /** Addresses of the pictures that may carry words, in the order of the page. */
  pictures: string[];
  /** Pictures that may carry words and have no address they could be fetched from. */
  lostPictures: number;
  /** What of the body is in no block, as a reader is told it. */
  gaps: string[];
};

const SILENT = "script,style,noscript,template,link,meta,base,title";
const BLOCKS =
  "address,article,aside,blockquote,center,dd,details,dir,div,dl,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,li,main,menu,nav,ol,p,pre,section,summary,table,tbody,td,tfoot,th,thead,tr,ul,caption";
const BLOCK = new Set(BLOCKS.split(","));
/** Kept in one piece whatever is in them: a list keeps its numbering, a quoted passage its frame. */
const WHOLE = new Set(["ol", "ul", "dl", "menu", "dir", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6"]);
const INVISIBLE = /[\u00ad\u200b-\u200f\u2060\ufeff]/gu;

/** Words without their layout: two readings of the same words are equal, however each breaks its lines. */
export const squash = (text: string) => text.replace(INVISIBLE, "").replace(/\s+/gu, "");

/** Lays the words under a node out in lines, in place: see the head of this file. */
function layOut(root: Element): void {
  let before: Text | null = null,
    due = "";
  const trimEnd = () => {
    if (before) before.data = before.data.trimEnd();
  };
  const lineEnd = () => {
    trimEnd();
    if (before) due ||= "\n";
  };
  const visit = (node: AnyNode, verbatim: boolean) => {
    if (isText(node)) {
      let words = node.data.replace(INVISIBLE, "");
      words = verbatim ? words.replace(/\r\n?/gu, "\n") : words.replace(/\s+/gu, " ");
      if (!verbatim && (!before || due || /\s$/u.test(before.data))) words = words.trimStart();
      node.data = words && due + words;
      if (!words) return;
      due = "";
      before = node;
      return;
    }
    if (!isTag(node)) return;
    if (node.name === "tr") {
      lineEnd();
      for (const child of node.children) if (isText(child) && !child.data.trim()) child.data = "";
      for (const [index, cell] of node.children.filter(isTag).entries()) {
        trimEnd();
        if (index) due += "\t";
        const last = before;
        for (const child of cell.children) visit(child, verbatim);
        // The line ends inside a cell are its own; what parts it from the next cell is the tab.
        if (before !== last) due = "";
      }
      lineEnd();
      return;
    }
    const line = node.name === "br" || BLOCK.has(node.name);
    if (line) lineEnd();
    for (const child of node.children) visit(child, verbatim || node.name === "pre");
    if (line) lineEnd();
  };
  for (const child of root.children) visit(child, root.name === "pre");
  trimEnd();
}

/** The markup of one block, laid out and reduced to the reading markup, and its text. */
export function readingMarkup(markup: string, url: string): { html: string; text: string } {
  const $ = cheerio.load(`<body>${markup}</body>`, { scriptingEnabled: true });
  $(SILENT).remove();
  layOut($("body")[0]!);
  // Written once more as every later step writes markup, so that a part cut out of it has the bytes it has here.
  const reduced = cheerio.load(policySemanticHtml($("body").html() ?? "", url), null, false);
  return { html: reduced.html(), text: reduced.root().text() };
}

/** An address that ends in the name of a file, not of a page. */
export const FILE_ADDRESS = /\.(?:pdf|docx?|xlsx?|pptx?|wps|et|rtf|zip|rar|7z|csv|txt)(?:$|[?#])/iu;
const OUTFIT = "icons?|icos?|logos?|buttons?|btns?|arrows?|bullets?|spacers?|blank|pixel";
/** A directory of icons, or a file name that says what the picture is for: `/icon16/a.gif`, `pdf_download.png`, `xls.gif`. */
const FURNITURE = new RegExp(
  `/(?:${OUTFIT})[_-]?(?:\\d+(?:x\\d+)?)?/|(?:^|[/_.-])(?:${OUTFIT}|print|share|download|qr(?:code)?|file(?:type)?)(?:[_.-]|\\d)[^/]*$|(?:^|/)(?:pdf|docx?|xlsx?|pptx?|wps|rar|zip|txt)\\.[a-z]+$`,
  "iu",
);
/** Below this many pixels a side holds no line of a document. */
const SMALL = 80;
/** Whether a picture can carry words of the document: not one that says itself it is an icon, a button or a spacer. */
export function carriesWords(picture: Element): boolean {
  for (let at: Element | null = picture; at; at = at.parent && isTag(at.parent) ? at.parent : null) {
    if (at.name === "button") return false;
    if (at.name === "a" && FILE_ADDRESS.test(at.attribs.href ?? "")) return false;
  }
  const side = (name: "width" | "height") => {
    const value = picture.attribs[name] ?? new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([\\d.]+)px`, "iu").exec(picture.attribs.style ?? "")?.[1];
    return value && /^[\d.]+(?:px)?$/iu.test(value.trim()) ? Number.parseFloat(value) : null;
  };
  if ([side("width"), side("height")].some((length) => length !== null && length <= SMALL)) return false;
  return !FURNITURE.test((picture.attribs.src ?? "").split(/[?#]/u)[0]!) && !/\b(?:presentation|none)\b/iu.test(picture.attribs.role ?? "");
}

/** `omit` names parts of the body that are not the document: links to related news, a share bar. */
export function readPage($: cheerio.CheerioAPI, body: Element, options: { url: string; omit?: string }): PageReading {
  const silent = [SILENT, options.omit].filter(Boolean).join(",");
  const blocks: PageBlock[] = [],
    pictures: string[] = [];
  const add = (markup: string, element: Element) => {
    const block = readingMarkup(markup, options.url);
    if (squash(block.text)) blocks.push({ ...block, element });
  };
  /** The elements with one of these somewhere inside them, gone through once: a page can be nested thousands deep. */
  const around = (selector: string) => {
    const found = new Set<AnyNode>();
    for (const inner of $(body).find(selector).toArray()) for (let at = inner.parent; at && isTag(at) && !found.has(at); at = at.parent) found.add(at);
    return found;
  };
  const withBlocks = around(BLOCKS),
    withTables = around("table");
  const inline = (node: AnyNode): boolean => !isTag(node) || (!BLOCK.has(node.name) && !withBlocks.has(node));
  const isBreak = (node: AnyNode | null) => !!node && isTag(node) && node.name === "br";
  /** The next node that is not white space. */
  const following = (node: AnyNode): AnyNode | null => {
    let next = node.next;
    while (next && isText(next) && !next.data.trim()) next = next.next;
    return next;
  };
  const emptyLine = (element: Element) => element.children.some((child) => isBreak(child) && isBreak(following(child)));
  /** The children of a wrapper: blocks for themselves, what stands between them in paragraphs parted by an empty line. */
  const open = (element: Element) => {
    let run: AnyNode[] = [];
    const flush = () => {
      if (run.length) add(`<p>${run.map((node) => $.html(node)).join("")}</p>`, element);
      run = [];
    };
    for (const child of element.children) {
      if (isTag(child) && $(child).is(silent)) continue;
      if (isBreak(child) && isBreak(following(child))) flush();
      else if (inline(child)) run.push(child);
      else {
        flush();
        visit(child as Element);
      }
    }
    flush();
  };
  const visit = (element: Element) => {
    if ($(element).is(silent)) return;
    if (element.name === "table" && !withTables.has(element)) {
      const rows = $(element).find("tr").toArray();
      const filled = (row: Element) =>
        $(row)
          .children("td,th")
          .toArray()
          .filter((cell) => squash($(cell).text())).length;
      // Rows of one cell each are a frame around text, not a table.
      if (rows.some((row) => filled(row) > 1)) add($.html(element), element);
      else open(element);
    } else if (WHOLE.has(element.name)) add($.html(element), element);
    else if (withBlocks.has(element) || emptyLine(element)) open(element);
    else add($.html(element), element);
  };
  open(body);

  const gaps: string[] = [];
  let lostPictures = 0;
  for (const picture of $(body).find("img").toArray()) {
    if ($(picture).closest(silent).length || !carriesWords(picture)) continue;
    const address = fileAddress(picture.attribs.src || picture.attribs["data-src"], options.url);
    if (!address) lostPictures++;
    else if (!pictures.includes(address)) pictures.push(address);
  }
  const embedded = $(body).find("object,embed,iframe,math,canvas,svg").toArray();
  if (embedded.some((element) => !$(element).closest(silent).length && (element.name !== "svg" || $(element).find("text").length)))
    gaps.push("正文嵌有公式或外部内容，没有读到");
  const whole = $(body).clone();
  whole.find(silent).remove();
  if (squash(whole.text()) !== squash(blocks.map((block) => block.text).join(""))) gaps.push("正文有文字没有归进段落");
  return { blocks, pictures, lostPictures, gaps };
}
