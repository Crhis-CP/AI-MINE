/**
 * One archived file that is no web page to its paragraphs and tables (TASK-1062): the text layer of a PDF is read here,
 * scanned pages, pictures and Word files through the recognition bought for them (recognition.ts). What is not read is
 * said in the words a reader is told; a part of a file never passes for the whole.
 */
import { squash } from "./html.ts";
import { joinPages, joinReadings } from "./agreement.ts";
import type { FileKind } from "./kind.ts";
import { layoutBlocks } from "./layout.ts";
import { likeness } from "./likeness.ts";
import type { ReadBlock } from "./merge.ts";
import { type PdfReading, PdfTooLong, readPdf } from "./pdf.ts";
import type { RecognisedPage } from "./recognised.ts";

/** `direct`: the text was taken out of the file itself, not read from its printed pages. */
export type Reading = { pages: RecognisedPage[]; direct: boolean };
export type Refusal = "protected" | "unreadable" | "too_many_pages" | "too_large" | "timeout" | "not_accepted" | "unavailable";
/** What the provider said about a file: its two readings, or why there will be none. */
export type FileRecognition = { plain: Reading | null; layout: Reading | null; refusal: Refusal | null };
/** What one request for a file came to; `inputTokens` is zero when no page of the file was looked at. */
export type Answered = { pages: RecognisedPage[]; inputTokens: number | null } | { refusal: Refusal };
const MARKED = /<[|｜][^<>|｜]{1,40}[|｜]>/u;
/** Whether a file is read in the second way too. How long a Word file is shows only in its first reading; its pages are not looked at when there are too many. */
export const readTwice = (plain: Answered) => "pages" in plain && plain.pages.length <= RECOGNITION_MAX_PAGES;
/** A file's recognition from its answers in both ways. Without the second one its words are there, but none of its numbers is confirmed. */
export function fileRecognition(plain: Answered, layout: Answered | null): FileRecognition {
  if ("refusal" in plain) return { plain: null, layout: null, refusal: plain.refusal };
  return {
    plain: { pages: plain.pages, direct: plain.inputTokens === 0 && !plain.pages.some((page) => MARKED.test(page.text)) },
    layout: layout && "pages" in layout ? { pages: layout.pages, direct: false } : null,
    refusal: null,
  };
}
export type FileReading = {
  blocks: ReadBlock[];
  /** Text of the file that was not read. */
  lost: string[];
  /** What is in the file beside its text: maps and drawings, files inside the file. */
  aside: string[];
  /** That words of it come from pictures of the text. */
  caution?: string;
  /** The file has to be recognised first; nothing of it is used before. */
  waits?: true;
};

/** A file of more pages is not sent for recognition: it would hardly be read within the provider's three minutes. */
export const RECOGNITION_MAX_PAGES = 200;
const REFUSED: Record<Refusal, string> = {
  protected: "设有打开密码，读不了。",
  unreadable: "损坏或格式不支持，读不了。",
  too_many_pages: "页数太多，没有读。",
  too_large: "太大，没有读。",
  timeout: "太长，文字识别没能完成，没有读。",
  not_accepted: "文字识别服务不收，没有读。",
  unavailable: "文字识别服务一直没能读出来，没有读。",
};
const PAGE_REASON = {
  cut_off: "没有识别完整，没有采用。",
  unreliable: "两遍识别对不上，没有采用。",
  picture: "有图（可能是地图或示意图），图里的内容没有读。",
  turned: "有横放、倒置或斜放的文字，没有读。",
  empty: "没有认出文字。",
};
/** 第 3–5、9 页 */
function pagesText(pages: readonly number[]): string {
  const ranges: [number, number][] = [];
  for (const page of [...new Set(pages)].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && page === last[1] + 1) last[1] = page;
    else ranges.push([page, page]);
  }
  return `第 ${ranges.map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`)).join("、")} 页`;
}
function pageReasons(who: string, unread: readonly { page: number; why: keyof typeof PAGE_REASON }[]): Pick<FileReading, "lost" | "aside"> {
  const of = (why: keyof typeof PAGE_REASON) => {
    const pages = unread.filter((page) => page.why === why).map(({ page }) => page);
    return pages.length ? [`${who}${pagesText(pages)}${PAGE_REASON[why]}`] : [];
  };
  return { lost: [...of("cut_off"), ...of("unreliable")], aside: [...of("picture"), ...of("turned"), ...of("empty")] };
}
/** A recognised word may be wrong, and the reader is the one who has to know. */
const cautious = (who: string, blocks: readonly ReadBlock[]): Pick<FileReading, "caution"> => {
  if (!blocks.some((block) => block.recognised)) return {};
  const twice = blocks.some((block) => block.disputed?.length) ? "两遍识别不一样的地方，两种读法都列了出来。" : "";
  return { caution: `${who}的文字由机器识别，可能有错，请以官方原件为准。${twice}` };
};
/** The paragraphs as they are kept: once sentences are joined over the pages it no longer matters what stood between their parts. */
const settled = (blocks: readonly ReadBlock[]): ReadBlock[] => blocks.map(({ beside: _, again: __, astray: ___, ...block }) => block);
const nothing = (reason: string): FileReading => ({ blocks: [], lost: [reason], aside: [] });
const waiting: FileReading = { blocks: [], lost: [], aside: [], waits: true };

const joined = ({ plain, layout }: FileRecognition) => joinReadings(plain?.pages ?? null, layout?.pages ?? null, plain?.direct ?? false);
function recognisedFile(who: string, recognition: FileRecognition | null): FileReading {
  if (!recognition) return waiting;
  if (recognition.refusal) return nothing(`${who}${REFUSED[recognition.refusal]}`);
  const { blocks, unread } = joined(recognition);
  return blocks.length || unread.length
    ? { blocks: settled(blocks), ...pageReasons(who, unread), ...cautious(who, blocks) }
    : nothing(`${who}里没有认出文字。`);
}

async function pdfFile(body: Uint8Array, who: string, maxPages: number, recognition: FileRecognition | null): Promise<FileReading> {
  let read: PdfReading;
  try {
    read = await readPdf(body, maxPages);
  } catch (error) {
    if (error instanceof PdfTooLong) return nothing(`${who}共 ${error.pages} 页，超过单份 ${maxPages} 页的上限，没有读。`);
    // What pdf.js cannot open may still be printed, so it is treated like a scan.
    return recognisedFile(who, recognition);
  }
  const drawn = read.pages.filter((page) => page.kind !== "text"),
    layered = read.pages.filter((page) => page.kind !== "scan"),
    own = layoutBlocks(layered);
  const aside = [
    ...pageReasons(
      who,
      layered.flatMap((page) => [
        ...(page.kind === "text" && page.drawn ? [{ page: page.page, why: "picture" as const }] : []),
        ...(page.turned ? [{ page: page.page, why: "turned" as const }] : []),
      ]),
    ).aside,
    ...(read.embeddedFiles ? [`${who}里另外嵌有 ${read.embeddedFiles} 个文件，没有读。`] : []),
  ];
  if (!drawn.length) return { blocks: own, lost: own.length ? [] : [`${who}里没有读到文字。`], aside };
  const without = (reason: string): FileReading => ({
    blocks: own,
    lost: [`${who}${pagesText(drawn.map(({ page }) => page))}是扫描件或图片，${reason}`],
    aside,
  });
  if (read.pages.length > RECOGNITION_MAX_PAGES) return without(`整份共 ${read.pages.length} 页，超过 ${RECOGNITION_MAX_PAGES} 页的识别上限，没有读。`);
  if (!recognition) return waiting;
  if (recognition.refusal) return without(REFUSED[recognition.refusal]);
  const seen = joined(recognition),
    layer = new Map(read.pages.map((page) => [page.page, page.runs.map((run) => run.text).join("")]));
  // Beside its text layer a page with a large picture gives only the words the layer does not have.
  const added = seen.blocks.filter((block) => {
    const page = drawn.find((one) => one.page === block.page);
    return page?.kind === "scan" || (page?.kind === "mixed" && squash(block.text).length > 3 && likeness(block.text, layer.get(block.page)!) < 0.6);
  });
  // A sheet scanned on both sides has blank pages; that nothing was read on them is told all the same.
  const reasons = pageReasons(who, [
    ...seen.unread.filter(({ page }) => drawn.some((one) => one.page === page)),
    ...drawn
      .filter(({ page, kind }) => kind === "scan" && ![...added, ...seen.unread].some((one) => one.page === page))
      .map(({ page }) => ({ page, why: "empty" as const })),
  ]);
  const part = own.length ? who + pagesText(added.map((block) => block.page)) : who;
  return {
    blocks: settled(joinPages([...own, ...added].sort((a, b) => a.page - b.page))),
    lost: reasons.lost,
    aside: [...reasons.aside, ...aside],
    ...cautious(part, added),
  };
}

/** `who` names the file for the reader: 正文, 附件“…”. */
export async function readFile(
  kind: Exclude<FileKind, "page">,
  body: Uint8Array,
  who: string,
  maxPages: number,
  recognition: FileRecognition | null,
): Promise<FileReading> {
  switch (kind) {
    case "pdf":
      return pdfFile(body, who, maxPages, recognition);
    case "word":
    case "slides":
    case "image":
      return recognisedFile(who, recognition);
    case "sheet":
      return nothing(`${who}是 Excel 表格，没有读。`);
    case "archive":
      return nothing(`${who}是压缩包，没有读。`);
    default:
      return nothing(`${who}的文件格式读不了。`);
  }
}
