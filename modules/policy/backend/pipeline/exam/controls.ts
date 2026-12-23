/**
 * The two false pages every round of the policy exam puts before the invigilator (TASK-1060), so that a round it slept
 * through can be told from a round the pages earned. On an altered page the dates and numbers that answer a question
 * have been changed: it must be marked wrong, not passed and not overlooked. On a swapped page the questions of one
 * document are asked of another's page: none may be answered right. One miss voids the round.
 */
import { addDays, isValidDate } from "@amp/contracts/time";
import { sha256 } from "@amp/backend/lib/ids";
import type { PageLine, Question } from "./invigilator.ts";
import { compared, type PaperItem } from "./paper.ts";

/** A date or a number as written in a text, with its value: 6.13 亿 and 613,430,234 are the same number to a reader. */
interface Figure {
  at: number;
  text: string;
  kind: "day" | "month" | "yearless" | "year" | "number" | "percent";
  /** A date as written out in digits, a number as its value in full. */
  value: string | number;
  /** For a number: what one unit of its digits stands for, and how the digits are written. */
  scale: number;
  digits: string;
}

const UNITS: Record<string, number> = { 百: 1e2, 千: 1e3, 万: 1e4, 百万: 1e6, 千万: 1e7, 亿: 1e8, 十亿: 1e9 };
const FIGURE = new RegExp(
  [
    String.raw`(?<day>(\d{4})(?:\s*年\s*|-)(\d{1,2})(?:\s*月\s*|-)(\d{1,2})(?!\d)(?:\s*日)?)`,
    String.raw`(?<month>(\d{4})\s*年\s*(\d{1,2})\s*月)`,
    String.raw`(?<yearless>(\d{1,2})\s*月\s*(\d{1,2})\s*日)`,
    String.raw`(?<year>(\d{4})\s*年)`,
    String.raw`(?<number>(\d{1,3}(?:[,.]\d{3}){2,}|\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(十亿|千万|百万|亿|万|千|百)?\s*(%|个百分点)?)`,
  ].join("|"),
  "gu",
);
const two = (value: number) => String(value).padStart(2, "0");

function figures(text: string): Figure[] {
  return [...text.matchAll(FIGURE)].flatMap((match): Figure[] => {
    const [year, month, day] = match.slice(2, 5).map(Number) as [number, number, number];
    const base = { at: match.index, text: match[0], scale: 1, digits: "" };
    const groups = match.groups!;
    if (groups.day) {
      const value = `${year}-${two(month)}-${two(day)}`;
      return isValidDate(value) ? [{ ...base, kind: "day", value }] : [];
    }
    if (groups.month) return [{ ...base, kind: "month", value: `${match[6]}-${two(Number(match[7]))}` }];
    if (groups.yearless) return [{ ...base, kind: "yearless", value: `${two(Number(match[9]))}-${two(Number(match[10]))}` }];
    if (groups.year) return [{ ...base, kind: "year", value: match[12]! }];
    const digits = match[14]!;
    const plain = /^\d{1,3}(?:\.\d{3}){2,}$/.test(digits) ? digits.replaceAll(".", "") : digits.replaceAll(",", "");
    const scale = UNITS[match[15] ?? ""] ?? 1;
    return [{ ...base, kind: match[16] ? "percent" : "number", value: Number(plain) * scale, scale, digits }];
  });
}
const same = (a: Figure, b: Figure) =>
  a.kind === b.kind &&
  (typeof a.value === "number" && typeof b.value === "number" ? Math.abs(a.value - b.value) <= 0.005 * Math.max(a.value, b.value) : a.value === b.value);

/** Far enough that no date of the page lands on another of its dates or stays in its month. */
const SHIFT_DAYS = 45;
/** The figure's text with another value in the same dress. */
function altered(figure: Figure, taken: readonly Figure[]): string {
  if (figure.kind === "day" || figure.kind === "yearless" || figure.kind === "month") {
    const full = figure.kind === "day" ? String(figure.value) : figure.kind === "month" ? `${figure.value}-01` : `2026-${figure.value}`;
    const [year, month, day] = addDays(full, SHIFT_DAYS).split("-") as [string, string, string];
    if (figure.text.includes("-")) return `${year}-${month}-${day}`;
    if (figure.kind === "yearless") return `${Number(month)} 月 ${Number(day)} 日`;
    return `${year} 年 ${Number(month)} 月${figure.kind === "day" ? ` ${Number(day)} 日` : ""}`;
  }
  if (figure.kind === "year") return figure.text.replace(/\d{4}/, (year) => String(Number(year) + 3));
  const value = figure.value as number;
  // Another number of the same size, and none that some option of these questions gives.
  const next =
    [1.5, 2, 0.5, 2.5, 3]
      .map((factor) => value * factor)
      .find((candidate) => !(figure.kind === "percent" && candidate > 100) && !taken.some((other) => same({ ...figure, value: candidate }, other))) ??
    value * 7;
  const decimals = /^\d+\.(\d{1,2})$/.exec(figure.digits)?.[1]?.length ?? 0;
  const shown = decimals ? (next / figure.scale).toFixed(decimals) : String(Math.ceil(next / figure.scale));
  return figure.text.replace(figure.digits, figure.digits.includes(",") ? shown.replace(/\B(?=(?:\d{3})+(?!\d))/g, ",") : shown);
}

/** A question the real page answered right, with the words of the page that answered it. */
export interface Probe extends Question {
  answer: string;
  quotes: string[];
}

/**
 * The page with every date moved and the numbers that answer these questions changed, wherever they stand on it. The
 * questions named are those whose right option the page now contradicts; one that rests on no figure is left out.
 */
export function alteredPage(lines: readonly PageLine[], probes: readonly Probe[]): { lines: PageLine[]; items: string[] } {
  const options = probes.flatMap((probe) => Object.values(probe.options).flatMap(figures));
  const resting = new Map(
    probes.map((probe) => {
      const right = figures(probe.options[probe.answer]!);
      return [probe.item, probe.quotes.flatMap(figures).filter((figure) => right.some((other) => same(figure, other)))];
    }),
  );
  const numbers = [...resting.values()].flat().filter((figure) => figure.kind === "number" || figure.kind === "percent");
  const changed = lines.map((line) => {
    let text = "";
    let at = 0;
    for (const figure of figures(line.text)) {
      const move = figure.kind === "number" || figure.kind === "percent" ? numbers.some((other) => same(figure, other)) : true;
      if (!move) continue;
      text += line.text.slice(at, figure.at) + altered(figure, options);
      at = figure.at + figure.text.length;
    }
    return { ...line, text: text + line.text.slice(at) };
  });
  const left = changed.flatMap((line) => figures(line.text));
  return {
    lines: changed,
    items: [...resting].filter(([, figs]) => figs.length > 0 && !figs.some((figure) => left.some((other) => same(figure, other)))).map(([item]) => item),
  };
}

/** How alike two pages read: the share of their two-letter pieces they have in common. */
function alike(a: readonly PageLine[], b: readonly PageLine[]): number {
  const pieces = (lines: readonly PageLine[]) => {
    const text = compared(lines.map((line) => line.text).join(""));
    return new Set(Array.from({ length: Math.max(0, text.length - 1) }, (_, at) => text.slice(at, at + 2)));
  };
  const [left, right] = [pieces(a), pieces(b)];
  const shared = [...left].filter((piece) => right.has(piece)).length;
  return shared / Math.max(1, Math.min(left.size, right.size));
}
/** Where the page says its document stands: a question like “生效了吗” must not find the same answer on both pages. */
const stage = (lines: readonly PageLine[]) =>
  lines
    .filter((line) => line.section === "进度")
    .map((line) => /^(\S+).*（当前）$/u.exec(line.text)?.[1])
    .find(Boolean) ?? "";

/** The page least like this document's among the others shown, at another stage where there is one. Null when it is alone. */
export function swapPartner(document: string, pages: ReadonlyMap<string, readonly PageLine[]>): string | null {
  const own = pages.get(document)!;
  const ranked = [...pages]
    .filter(([other]) => other !== document)
    .map(([other, lines]) => ({ other, order: [stage(lines) === stage(own) ? 1 : 0, alike(own, lines)] as const }))
    .sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.other.localeCompare(b.other));
  return ranked[0]?.other ?? null;
}

/**
 * Whether the other page cannot happen to hold this question's answer: two decrees may be of the same day, and most
 * documents are in force. Its figures stand nowhere on that page, or that page is at another stage.
 */
export function foreign(question: Pick<PaperItem, "aspect" | "options" | "answer">, own: readonly PageLine[], other: readonly PageLine[]): boolean {
  if (question.aspect === "stage") return stage(own) !== stage(other);
  const right = figures(question.options[question.answer]!);
  const there = other.flatMap((line) => figures(line.text));
  return right.length > 0 && !right.some((figure) => there.some((candidate) => same(figure, candidate)));
}

/** `count` of these, a different draw for every seed and the same one whenever the seed is. */
export function draw<T>(values: readonly T[], count: number, seed: string, name: (value: T) => string): T[] {
  return values
    .map((value) => ({ value, lot: sha256(`${seed}\n${name(value)}`) }))
    .sort((a, b) => a.lot.localeCompare(b.lot))
    .slice(0, count)
    .map(({ value }) => value);
}
