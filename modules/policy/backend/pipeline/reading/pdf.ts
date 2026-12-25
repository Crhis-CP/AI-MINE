/**
 * The text layer of a PDF, page by page (TASK-1062): what pdf.js reports as text runs, ruled lines and image areas,
 * handed to layout.ts. Decides per page whether the text layer is the content (core/pdf-text.ts) or the page is a
 * picture that has to be recognised. No model, no network: fonts and character maps come with the library.
 */
import { fileURLToPath } from "node:url";
import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDF_IMAGE_AREA_MIXED, type PdfPageKind, pdfPageKind, pdfTextCounts } from "../../core/pdf-text.ts";
import type { LayoutPage, Rule, Run } from "./layout.ts";

export type PdfPageReading = LayoutPage & {
  kind: PdfPageKind;
  /** Beside its text it shows a map or another large drawing made of lines. */
  drawn: boolean;
  /** Some words stand at a slant or another way round than the rest of the page, and are not among its runs. */
  turned: boolean;
};
export type PdfReading = { pages: PdfPageReading[]; embeddedFiles: number };
/** More pages than allowed: nothing is read, because a part of a legal text must never pass for the whole. */
export class PdfTooLong extends Error {
  readonly pages: number;
  constructor(pages: number) {
    super(`PDF has ${pages} pages`);
    this.pages = pages;
  }
}

/** Bullets of the symbol fonts Word uses sit in the private-use area; other private-use characters and NUL are lost mappings. */
const readable = (text: string) =>
  text
    .replace(/[\uF0A7\uF0B7\uF0D8\uF0FC\uF0A8\uF06E\uF075\uF076]/g, "•")
    .replace(/[\uE000-\uF8FF\0]/g, "\uFFFD")
    .toWellFormed();
/** Fifty megabytes of library: read when a file comes in, not when the process starts. */
type Pdfjs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
const images = ({ OPS }: Pdfjs) =>
  new Set<number>([
    OPS.paintImageXObject,
    OPS.paintInlineImageXObject,
    OPS.paintImageMaskXObject,
    OPS.paintImageXObjectRepeat,
    OPS.paintImageMaskXObjectRepeat,
    OPS.paintImageMaskXObjectGroup,
    OPS.paintInlineImageXObjectGroup,
  ]);
const lettering = ({ OPS }: Pdfjs) => new Set<number>([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
/** Longest side across of something that is drawn as a rule: Word fills its table borders as thin boxes. */
const THIN = 2.5;
/** A page of so many curves and slanting lines shows more than frames and rules. */
const DRAWING_STROKES = 200;
/** Beyond this the lines are a drawing, not the borders of tables. */
const MAX_RULES = 5_000;

type Drawing = {
  rules: Rule[];
  imageArea: number;
  hiddenText: boolean;
  /** Curves and lines that are neither level nor upright. */
  strokes: number;
  /** The boxes around these, summed and as a share of the page. */
  strokeArea: number;
};
/** Rules, image area and hidden text of one page, following the transformation in effect through its drawing operators. */
async function drawing(pdfjs: Pdfjs, page: PDFPageProxy, base: number[], area: number): Promise<Drawing> {
  const { OPS, Util } = pdfjs,
    pictures = images(pdfjs),
    letters = lettering(pdfjs);
  const { fnArray, argsArray } = await page.getOperatorList();
  const rules: Rule[] = [],
    stack: number[][] = [];
  let matrix = base,
    pictured = 0,
    mode = 0,
    hidden = 0,
    shown = 0,
    strokes = 0,
    strokeArea = 0;
  const point = (x: number, y: number) => [matrix[0]! * x + matrix[2]! * y + matrix[4]!, matrix[1]! * x + matrix[3]! * y + matrix[5]!] as const;
  const rule = (x0: number, y0: number, x1: number, y1: number) => {
    const width = Math.abs(x1 - x0),
      height = Math.abs(y1 - y0);
    if (height <= THIN && width > THIN) rules.push({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0: (y0 + y1) / 2, y1: (y0 + y1) / 2 });
    else if (width <= THIN && height > THIN) rules.push({ x0: (x0 + x1) / 2, x1: (x0 + x1) / 2, y0: Math.min(y0, y1), y1: Math.max(y0, y1) });
  };
  for (const [i, op] of fnArray.entries()) {
    const args = argsArray[i];
    if (op === OPS.save) stack.push(matrix);
    else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) matrix = stack.pop() ?? base;
    else if (op === OPS.transform) matrix = Util.transform(matrix, args as number[]);
    else if (op === OPS.paintFormXObjectBegin) {
      stack.push(matrix);
      if (Array.isArray(args[0])) matrix = Util.transform(matrix, args[0]);
    } else if (op === OPS.setTextRenderingMode) mode = Number(args[0]);
    else if (letters.has(op)) {
      shown++;
      if (mode === 3 || mode === 7) hidden++;
    } else if (pictures.has(op)) pictured += Math.abs(matrix[0]! * matrix[3]! - matrix[1]! * matrix[2]!);
    else if (op === OPS.constructPath && args[0] !== OPS.endPath && args[1]?.[0]) {
      const stroked = args[0] !== OPS.fill && args[0] !== OPS.eoFill,
        path = subPaths(args[1][0] as ArrayLike<number>);
      const before = strokes;
      strokes += path.curves;
      for (const points of path.straight) {
        const placed = points.map(([x, y]) => point(x, y));
        for (let at = 1; at < placed.length; at++)
          if (Math.abs(placed[at]![0] - placed[at - 1]![0]) > THIN && Math.abs(placed[at]![1] - placed[at - 1]![1]) > THIN) strokes++;
        const xs = placed.map((p) => p[0]),
          ys = placed.map((p) => p[1]);
        if (Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) <= THIN)
          rule(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
        else if (stroked) for (let at = 1; at < placed.length; at++) rule(...placed[at - 1]!, ...placed[at]!);
      }
      const box = args[2] as ArrayLike<number> | null;
      if (strokes > before && box?.length === 4) {
        const [x0, y0] = point(box[0]!, box[1]!),
          [x1, y1] = point(box[2]!, box[3]!);
        strokeArea += Math.abs((x1 - x0) * (y1 - y0));
      }
    }
  }
  return {
    rules: rules.length > MAX_RULES ? [] : rules,
    imageArea: pictured / area,
    hiddenText: shown > 0 && hidden / shown > 0.8,
    strokes,
    strokeArea: strokeArea / area,
  };
}
/** The straight-sided parts of a path, and how many parts have a curve in them, which is no rule. */
function subPaths(data: ArrayLike<number>): { straight: [number, number][][]; curves: number } {
  const straight: [number, number][][] = [];
  let curves = 0;
  let open: [number, number][] = [],
    curved = false;
  const close = () => {
    if (curved) curves++;
    else if (open.length > 1) straight.push(open);
    open = [];
    curved = false;
  };
  for (let i = 0; i < data.length; ) {
    const op = data[i++]!;
    if (op === 0) {
      close();
      open.push([data[i]!, data[i + 1]!]);
      i += 2;
    } else if (op === 1) {
      open.push([data[i]!, data[i + 1]!]);
      i += 2;
    } else if (op === 4) {
      if (open.length) open.push(open[0]!);
    } else {
      curved = true;
      i += op === 2 ? 6 : 4;
    }
  }
  close();
  return { straight, curves };
}

/** Quarter turns clockwise the words run in on the page as displayed; null when they stand at a slant. */
function turnOf(a: number, b: number): number | null {
  const quarters = (Math.atan2(b, a) * 2) / Math.PI;
  return Math.abs(quarters - Math.round(quarters)) > 0.07 ? null : (Math.round(quarters) + 4) % 4;
}
/** A page whose words run down, up or upside down, turned back until they run from left to right. */
function upright<Page extends LayoutPage>(page: Page, turn: number): Page {
  if (!turn) return page;
  const { width, height } = page;
  const place = (x: number, y: number): [number, number] => (turn === 1 ? [y, width - x] : turn === 2 ? [width - x, height - y] : [height - y, x]);
  return {
    ...page,
    width: turn === 2 ? width : height,
    height: turn === 2 ? height : width,
    runs: page.runs.map((run) => {
      const [x, y] = place(run.x, run.y);
      return { ...run, x, y };
    }),
    rules: page.rules.map((rule) => {
      const [a, b] = place(rule.x0, rule.y0),
        [c, d] = place(rule.x1, rule.y1);
      return { x0: Math.min(a, c), y0: Math.min(b, d), x1: Math.max(a, c), y1: Math.max(b, d) };
    }),
  };
}

export async function readPdf(body: Uint8Array, maxPages: number): Promise<PdfReading> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs"),
    { getDocument, Util } = pdfjs;
  const entry = import.meta.resolve("pdfjs-dist/legacy/build/pdf.mjs"),
    folder = (name: string) => fileURLToPath(new URL(`../../${name}/`, entry));
  const task = getDocument({
    data: Uint8Array.from(body),
    stopAtErrors: true,
    useWorkerFetch: false,
    disableAutoFetch: true,
    disableStream: true,
    enableXfa: false,
    verbosity: 0,
    cMapUrl: folder("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: folder("standard_fonts"),
    wasmUrl: folder("wasm"),
  });
  try {
    const document = await task.promise;
    if (document.numPages > maxPages) throw new PdfTooLong(document.numPages);
    const pages: PdfPageReading[] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number),
        view = page.getViewport({ scale: 1 }),
        content = await page.getTextContent();
      const placed = content.items.flatMap((item) => {
        if (!("str" in item) || !item.str) return [];
        const [a, b, c, d, x, y] = Util.transform(view.transform, item.transform) as [number, number, number, number, number, number];
        return [{ turn: turnOf(a, b), run: { text: readable(item.str), x, y, width: item.width, size: Math.hypot(c, d) } satisfies Run }];
      });
      // The page is read the way most of its words run: a wide table is often set sideways on an upright page.
      const letters = (turn: number | null) => placed.reduce((sum, one) => sum + (one.turn === turn ? one.run.text.trim().length : 0), 0),
        turn = [0, 1, 2, 3].reduce((best, one) => (letters(one) > letters(best) ? one : best));
      const drawn = await drawing(pdfjs, page, view.transform, view.width * view.height),
        counts = pdfTextCounts(placed.map((one) => one.run.text).join(""));
      // Hidden text over a picture is what a scanner's own recognition left behind: the page is a scan. A page that shows
      // nothing, no picture and no drawing or lettering made of lines either, is a blank page or a signature sheet.
      const empty = drawn.imageArea < 0.05 && drawn.strokes < DRAWING_STROKES && counts.replacementChars === 0;
      const kind = drawn.hiddenText ? "scan" : empty ? "text" : pdfPageKind({ ...counts, imageArea: drawn.imageArea });
      const own = placed.filter((one) => one.turn === turn).map((one) => one.run);
      pages.push({
        ...upright({ page: number, width: view.width, height: view.height, runs: own, rules: drawn.rules }, turn),
        kind,
        drawn: drawn.strokes >= DRAWING_STROKES && drawn.strokeArea >= PDF_IMAGE_AREA_MIXED,
        turned: placed.some((one) => one.turn !== turn && one.run.text.trim()),
      });
      page.cleanup();
    }
    // pdf.js 6 gives a Map, earlier versions gave an object.
    const attachments: unknown = await document.getAttachments();
    return { pages, embeddedFiles: attachments instanceof Map ? attachments.size : Object.keys(attachments ?? {}).length };
  } finally {
    await task.destroy();
  }
}
