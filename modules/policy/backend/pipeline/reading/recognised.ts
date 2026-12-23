/**
 * What a document recognition says, as paragraphs and tables (TASK-1062). Pure. The provider hands back its model's raw
 * text page by page; that text is stored as it came (recognition.ts) and read here, so that a better reading never costs
 * a second recognition.
 *
 * A page is plain text, or a list of areas: `<｜ref｜>…<｜/ref｜><｜box｜>[[x1, y1, x2, y2]]<｜/box｜>`, the corners in
 * thousandths of the page. Either `ref` says what the area is and its words follow, or `ref` is the words themselves;
 * which of the two it is shows on the page.
 */
import * as cheerio from "cheerio";
import { readingMarkup, squash } from "./html.ts";
import { edgeLines } from "./edges.ts";
import { byClauses } from "./clauses.ts";
import { continues, joinText, type LayoutBlock, layoutBlocks, type Run, tableHtml } from "./layout.ts";

export type RecognisedPage = { index: number; text: string; finish_reason: string };
export type RecognisedWords = {
  /** Page numbers count from 1. */
  page: number;
  blocks: LayoutBlock[];
  text: string;
  /** Characters on the page without white space, headers and page numbers included. */
  chars: number;
  /** False when the model stopped in the middle of the page. */
  whole: boolean;
  /** The largest picture on the page, as a share of it, that no words are given for. */
  picture: number;
  /** What the page says for the sake of the paper: its number, a running head. It is no part of the document's text. */
  furniture: string[];
};

const AREA = /<[|｜]ref[|｜]>([\s\S]*?)<[|｜]\/ref[|｜]>\s*<[|｜](?:box|det)[|｜]>([\s\S]*?)<[|｜]\/(?:box|det)[|｜]>/gu;
const MARK = /<[|｜][^<>|｜]{1,40}[|｜]>/gu;
const PICTURE = /^(?:image|picture|figure|chart|photo|seal|stamp|signature|图片|图像|图表|插图|照片|印章|公章|签名|签章)$/iu;
const HEADER = /^(?:(?:page[_ -]?)?header|页眉)$/iu,
  FOOTER = /^(?:(?:page[_ -]?)?(?:footer|number)|页脚|页码)$/iu;
const NAME =
  /^(?:(?:doc|sub|table|image|figure|chart)?[_ -]?(?:title|caption|footnote|note)|heading|text|plain[_ -]?text|paragraph|list(?:[_ -]?item)?|table|equation|formula|reference|code|aside[_ -]?text|标题|副标题|正文|文本|文字|段落|列表|表格|图注|图题|表题|表注|脚注|公式|参考文献)$/iu;
const isName = (ref: string) => PICTURE.test(ref) || HEADER.test(ref) || FOOTER.test(ref) || NAME.test(ref);

const RAISED = "⁰¹²³⁴⁵⁶⁷⁸⁹",
  LOWERED = "₀₁₂₃₄₅₆₇₈₉";
const SIGNS: Record<string, string> = {
  circ: "°",
  times: "×",
  leq: "≤",
  le: "≤",
  leqslant: "≤",
  geq: "≥",
  ge: "≥",
  geqslant: "≥",
  pm: "±",
  sim: "~",
  cdot: "·",
  approx: "≈",
  mu: "μ",
  quad: " ",
};
/** A formula in the characters a printed page has: `N^{\circ}` is N°, `\geq 5\%` is ≥5%. */
function plainFormula(formula: string): string {
  let text = formula;
  for (let before = ""; before !== text; ) {
    before = text;
    text = text
      .replace(/\\(?:mathrm|mathbf|mathit|text|textbf|operatorname|rm)\s*\{([^{}]*)\}/gu, "$1")
      .replace(/\\d?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/gu, "$1/$2");
  }
  const digits = (set: string) => (_: string, many?: string, one?: string) => [...(many ?? one ?? "")].map((digit) => set[Number(digit)]).join("");
  return text
    .replace(/\^\s*(?:\{\s*\\circ\s*\}|\\circ)/gu, "°")
    .replace(/\^\s*(?:\{(\d+)\}|(\d))/gu, digits(RAISED))
    .replace(/_\s*(?:\{(\d+)\}|(\d))/gu, digits(LOWERED))
    .replace(/\\([A-Za-z]+)\s*/gu, (whole, name: string) => SIGNS[name] ?? whole)
    .replace(/\\([%$#&_{}])/gu, "$1")
    .replace(/\\[,;!: ]/gu, " ")
    .replace(/[{}]/gu, "")
    .trim();
}
/** A dollar sign belongs to a formula only where a formula stands between two of them; elsewhere it is money. */
const withoutFormulas = (text: string, finish: (words: string) => string = (words) => words) =>
  text
    .replace(/\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]/gu, (_, inline?: string, block?: string) => finish(plainFormula(inline ?? block ?? "")))
    .replace(/\$([^$\n]{1,80})\$/gu, (whole, inner: string) => (/[\\^_]/u.test(inner) ? finish(plainFormula(inner)) : whole));
const asMarkup = (text: string) => text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
/** One line without the marks a model sets it with. */
function plainLine(line: string): string {
  const words = withoutFormulas(line)
    .replace(/^\s{0,3}#{1,6}\s+/u, "")
    .replace(/\*\*([^*]+)\*\*/gu, "$1");
  const bare = /<\/?[a-z][^>]*>|&[a-z#\d]+;/iu.test(words) ? cheerio.load(words, null, false).root().text() : words;
  return bare.replace(/\s+/gu, " ").trim();
}

const wide = (text: string) => [...text].reduce((sum, char) => sum + (/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u.test(char) ? 2 : 1), 0);
/**
 * Lines to paragraphs. An empty line parts two; so does a line end, unless the line ran to the edge of its page and
 * broke off there: recognised pages keep the line ends of the paper, text taken out of a Word file does not have them.
 * A model can also give a whole page as one line: every article begins a paragraph.
 */
function paragraphs(text: string, page: number): LayoutBlock[] {
  const lines = text
    .replace(/<br\s*\/?>/giu, "\n")
    .split("\n")
    .map(plainLine);
  const edge = 0.8 * Math.max(0, ...lines.map(wide));
  const out: LayoutBlock[] = [];
  let before = "";
  for (const line of lines) {
    const open = out.at(-1);
    if (squash(line)) {
      if (open && before && wide(before) >= edge && continues(before, line)) open.text = joinText(open.text, line);
      else out.push({ page, text: line });
    }
    before = line;
  }
  return out.flatMap((block) => byClauses(block.text).map((words) => ({ ...block, text: words })));
}

const TABLE = /<table[\s\S]*?<\/table>|(?:^|\n)(?:[ \t]*\|[^\n]*\|[ \t]*(?:\n|$)){2,}/giu;
function tableOf(source: string, page: number): LayoutBlock | null {
  if (/^<table/iu.test(source)) {
    const table = readingMarkup(withoutFormulas(source, asMarkup), "https://localhost/");
    return squash(table.text) ? { page, ...table } : null;
  }
  const rows = source
    .split("\n")
    .filter((line) => line.trim() && !/^[\s|:-]+$/u.test(line))
    .map((line) =>
      line
        .trim()
        .slice(1, -1)
        .split(/(?<!\\)\|/u)
        .map((cell) => ({ text: plainLine(cell.replace(/\\\|/gu, "|")) })),
    );
  return rows.length ? { page, text: rows.map((row) => row.map((cell) => cell.text).join("\t")).join("\n"), html: tableHtml(rows) } : null;
}
/** Words as the model writes them, tables as tables and the rest in paragraphs. */
function blocksOf(words: string, page: number): LayoutBlock[] {
  const out: LayoutBlock[] = [];
  let from = 0;
  for (const match of words.matchAll(TABLE)) {
    out.push(...paragraphs(words.slice(from, match.index), page));
    const table = tableOf(match[0].trim(), page);
    if (table) out.push(table);
    from = match.index + match[0].length;
  }
  return [...out, ...paragraphs(words.slice(from), page)];
}

type Area = { ref: string; box: [number, number, number, number] | null; after: string };
function areasOf(text: string): { lead: string; areas: Area[] } {
  const marks = [...text.matchAll(AREA)];
  return {
    lead: text.slice(0, marks[0]?.index ?? text.length).replace(MARK, ""),
    areas: marks.map((mark, i) => {
      // One area can have several boxes; what counts is where it begins and ends.
      const corners = (mark[2]!.match(/-?\d+(?:\.\d+)?/gu) ?? []).map(Number),
        at = (offset: number) => corners.filter((_, index) => index % 4 === offset);
      return {
        ref: mark[1]!.trim(),
        box: corners.length >= 4 && corners.length % 4 === 0 ? [Math.min(...at(0)), Math.min(...at(1)), Math.max(...at(2)), Math.max(...at(3))] : null,
        after: text
          .slice(mark.index + mark[0].length, marks[i + 1]?.index ?? text.length)
          .replace(MARK, "")
          .trim(),
      };
    }),
  };
}
/** Areas that are single lines of the page: where they stand puts them together to paragraphs. A4 serves for every page. */
function drawn(areas: readonly Area[], page: number) {
  const width = 595,
    height = 842;
  const boxes = areas.flatMap((area) => (area.box ? [{ words: plainLine([area.ref, area.after].join(" ")), box: area.box }] : []));
  const heights = boxes.map(({ box }) => box[3] - box[1]).sort((a, b) => a - b),
    usual = heights[Math.floor(heights.length / 2)] ?? 0;
  const runs: Run[] = boxes.map(({ words, box: [x0, y0, x1, y1] }) => {
    // Lines of one size differ in height by the letters in them; only what is plainly larger is another size.
    const size = y1 - y0 > 0.6 * usual && y1 - y0 < 1.6 * usual ? usual : y1 - y0;
    return { text: words, x: (x0 * width) / 1000, y: (y1 * height) / 1000, width: ((x1 - x0) * width) / 1000, size: (0.75 * size * height) / 1000 };
  });
  return { page, width, height, runs, rules: [] };
}

/** A paragraph that an area of the page's header or footer gives, or that may be the page's number by where it stands. */
type EdgeBlock = { page: number; text: string; block: LayoutBlock };
/**
 * The blocks of the pages without what is there for the sake of the paper. A name is not enough for that: a recognition
 * calls the last clause of a page its footer as well. What does not repeat on another page is text.
 */
function withoutEdges(pages: readonly { page: number; blocks: LayoutBlock[]; named: Map<LayoutBlock, "top" | "bottom"> }[]) {
  const gone = new Set<LayoutBlock>(),
    beside = new Set<LayoutBlock>();
  for (const side of ["top", "bottom"] as const) {
    const lines = (named: boolean) =>
      pages.flatMap(({ page, blocks, named: areas }): EdgeBlock[] => {
        const own = named ? blocks.filter((block) => areas.get(block) === side) : blocks.length > 1 ? [blocks.at(side === "top" ? 0 : -1)!] : [];
        return own.filter((block) => !block.html && (named || !areas.has(block))).map((block) => ({ page, text: block.text, block }));
      });
    const areas = edgeLines(lines(true), side, pages.length, { often: 2, named: true });
    for (const { block } of areas.gone) gone.add(block);
    for (const { block } of [...areas.heads, ...areas.counting]) beside.add(block);
    // Without a name only its shape and its place tell the number of a page from the text.
    for (const { block } of edgeLines(lines(false), side, pages.length, { often: Number.POSITIVE_INFINITY }).gone) gone.add(block);
  }
  return { gone, beside };
}

export function readRecognition(pages: readonly RecognisedPage[]): RecognisedWords[] {
  const lines: ReturnType<typeof drawn>[] = [];
  const read = pages.map((source) => {
    const page = source.index + 1,
      { lead, areas } = areasOf(source.text);
    const blocks = blocksOf(lead, page);
    const named = new Map<LayoutBlock, "top" | "bottom">();
    let picture = 0;
    const names = areas.filter((area) => isName(area.ref)).length,
      followed = areas.some((area) => area.after);
    // Where no words follow any area they are in `ref`; a page of nothing but names holds pictures.
    if (areas.length && !followed && names < areas.length) lines.push(drawn(areas, page));
    else
      for (const { ref, box, after } of areas) {
        if (PICTURE.test(ref) && !after && box) picture = Math.max(picture, ((box[2] - box[0]) * (box[3] - box[1])) / 1e6);
        const name = isName(ref) || (names >= areas.length / 2 && /^[a-z][a-z_ -]{2,30}$/u.test(ref));
        const own = blocksOf(name ? after : `${ref}\n${after}`, page);
        if (HEADER.test(ref) || FOOTER.test(ref)) for (const block of own) named.set(block, HEADER.test(ref) ? "top" : "bottom");
        blocks.push(...own);
      }
    return { page, blocks, named, whole: source.finish_reason === "stop", picture };
  });
  const placed = layoutBlocks(lines, { acrossPages: false });
  for (const { page, blocks } of read) blocks.push(...placed.filter((block) => block.page === page));
  const { gone, beside } = withoutEdges(read);
  return read.map(({ page, blocks, whole, picture }) => {
    const kept = blocks.filter((block) => !gone.has(block)).map((block) => (beside.has(block) ? { ...block, beside: true as const } : block));
    return {
      page,
      blocks: kept,
      text: kept.map((block) => block.text).join("\n"),
      chars: squash(blocks.map((block) => block.text).join("")).length,
      whole,
      picture,
      furniture: blocks.filter((block) => gone.has(block)).map((block) => block.text),
    };
  });
}
