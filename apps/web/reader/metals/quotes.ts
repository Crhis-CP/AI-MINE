// What the rewritten /metals page (TASK-0941) works out from the public payload: which quote leads a metal, how its
// period reads, whether it is behind, and where every published price sits on a chart. Nothing here invents a price,
// a date or a comparison: a chart has one vertex per published period at that period's value, and the only derived
// number is the change between the first and last period shown. The first half is the old page's helpers
// (modules/metals/web/quotes.ts), which go when the old page does; apps/web may not import a module's files.
import type { MetalPrices } from "@amp/contracts/http/public";
import { beijingDate } from "@amp/contracts/time";

export type Metal = MetalPrices["metals"][number];
export type Quote = Metal["quotes"][number];
export type Source = MetalPrices["sources"][number];
export type Note = MetalPrices["notes"][number];

/** A period label without the current Beijing year ("2026年11月4日" → "11月4日"). */
export function shortLabel(prices: Pick<MetalPrices, "generatedAt">, label: string): string {
  const prefix = `${beijingDate(prices.generatedAt).slice(0, 4)}年`;
  return label.startsWith(prefix) ? label.slice(prefix.length) : label;
}

/** The frequency tag of a quote's source (日, 周, 旬, 月). */
export function tagOf(prices: Pick<MetalPrices, "sources">, quote: Quote): string {
  return prices.sources.find((source) => source.key === quote.source)?.tag ?? "";
}

/** Whether the quote's period is one the API marks as earlier data (较早期数据). */
export function isBehind(prices: MetalPrices, metal: Metal, quote: Quote): boolean {
  if (!quote.period) return false;
  const latest = prices.latest.find((entry) => entry.tag === tagOf(prices, quote));
  if (!latest) return false;
  const label = shortLabel(prices, quote.period.label);
  if (latest.label === label) return latest.stale;
  return latest.extras.some((extra) => extra.stale && extra.label === label && extra.metals.includes(metal.name));
}

/**
 * The quote that leads a metal: one with a price before none, current before earlier data, the more frequent source
 * first, then the later period, then the API's own order. A metal with no price leads with its first quote (暂缺).
 */
export function headlineIndex(prices: MetalPrices, metal: Metal): number {
  const rank = (quote: Quote) => {
    const index = prices.latest.findIndex((entry) => entry.tag === tagOf(prices, quote));
    return index < 0 ? prices.latest.length : index;
  };
  const order = metal.quotes.map((quote, index) => ({ quote, index }));
  order.sort(
    (a, b) =>
      Number(a.quote.value === null) - Number(b.quote.value === null) ||
      Number(isBehind(prices, metal, a.quote)) - Number(isBehind(prices, metal, b.quote)) ||
      rank(a.quote) - rank(b.quote) ||
      (b.quote.period?.end ?? "").localeCompare(a.quote.period?.end ?? "") ||
      a.index - b.index,
  );
  return order[0]!.index;
}

/** The opening words of a held quote's footnote (modules/metals/backend/read.ts HELD_MARK). */
export const HELD_MARK = "待下期确认";

/** Whether the quote's newest value is held back, waiting for the next period to confirm it. */
export function isHeld(prices: Pick<MetalPrices, "notes">, quote: Quote): boolean {
  if (quote.footnote === null) return false;
  return prices.notes.some((note) => note.ref === quote.footnote && note.text.startsWith(`${HELD_MARK}：`));
}

/** A decimal string with thousands separators; `decimals` fixes the places, else the published digits are kept. */
export function priceText(value: string, decimals: number | null): string {
  if (decimals !== null) {
    // Intl accepts a decimal string without the precision loss of a JavaScript number; lib.d.ts lacks that overload.
    return new Intl.NumberFormat("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value as unknown as number);
  }
  const [integer = "", fraction] = value.split(".");
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction === undefined ? "" : `.${fraction}`);
}

/** "+1.2%", "−1.6%" (a true minus sign) or "0.0%", and the direction that decides the colour. */
export function changeText(percent: string): { text: string; size: string; direction: "up" | "down" | "flat" } {
  if (percent === "0.0") return { text: "0.0%", size: "0.0%", direction: "flat" };
  return percent.startsWith("-")
    ? { text: `−${percent.slice(1)}%`, size: `${percent.slice(1)}%`, direction: "down" }
    : { text: `+${percent}%`, size: `${percent}%`, direction: "up" };
}

/** Notes with a link that name a source (the World Bank's CC BY 4.0 licence): shown with that source's quotes too. */
export function licenceNotes(notes: Note[], source: Source): Note[] {
  return notes.filter((note) => note.ref === null && note.link && note.text.includes(source.name));
}

/** A note's text with its {link} placeholder split around the link. */
export function noteParts(note: Note): [string, string] {
  const [before = "", after = ""] = note.text.split("{link}");
  return [before, after];
}

/** Links a source's numbers carry: its licence note and the linked footnotes of its quotes (the data page to cite). */
export function sourceLinks(prices: MetalPrices, source: Source) {
  const refs = new Set(prices.metals.flatMap((metal) => metal.quotes.filter((q) => q.source === source.key).map((q) => q.footnote)));
  const notes = [...licenceNotes(prices.notes, source), ...prices.notes.filter((note) => note.ref !== null && refs.has(note.ref) && note.link)];
  return [...new Map(notes.map((note) => [note.link!.url, note.link!])).values()].filter((link) => link.name !== source.name);
}

// ── The list ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** How the list groups metals. A metal the page does not know yet still shows, under "other", in the API's order. */
export const METAL_GROUPS = [
  { key: "precious", metals: ["gold", "silver", "platinum", "palladium"] },
  { key: "base", metals: ["copper", "aluminum", "zinc", "lead", "tin", "nickel"] },
  { key: "materials", metals: ["lithium", "iron_ore", "sulfuric_acid"] },
] as const;
export type MetalGroup = (typeof METAL_GROUPS)[number]["key"] | "other";

export function groupMetals(metals: Metal[]): Array<{ key: MetalGroup; metals: Metal[] }> {
  const known = new Set<string>(METAL_GROUPS.flatMap((group) => group.metals));
  const groups: Array<{ key: MetalGroup; metals: Metal[] }> = METAL_GROUPS.map((group) => ({
    key: group.key,
    metals: group.metals.flatMap((key) => metals.filter((metal) => metal.key === key)),
  }));
  groups.push({ key: "other", metals: metals.filter((metal) => !known.has(metal.key)) });
  return groups.filter((group) => group.metals.length > 0);
}

// ── The trend ────────────────────────────────────────────────────────────────────────────────────────────────────

/** One published period of a quote: its dates, its label, the value as published (`raw`) and as a number. */
export interface TrendPoint {
  start: string;
  end: string;
  label: string;
  raw: string;
  value: number;
}
export const TREND_RANGES = [
  { key: "1m", days: 31 },
  { key: "3m", days: 93 },
  { key: "1y", days: 366 },
] as const;
export type TrendRange = (typeof TREND_RANGES)[number]["key"];

/** A quote's stored periods; none when the quote has no history or a value does not read as a number. */
export function trendPoints(quote: Quote): TrendPoint[] {
  const points = (quote.history ?? []).map((point) => ({ ...point.period, raw: point.value, value: Number(point.value) }));
  return points.every((point) => Number.isFinite(point.value)) ? points : [];
}
/** The points whose period ended within `days` of the latest one. */
export function trendWindow(points: TrendPoint[], days: number): TrendPoint[] {
  const last = points.at(-1);
  if (!last) return [];
  const from = new Date(Date.parse(`${last.end}T00:00:00Z`) - days * 86400_000).toISOString().slice(0, 10);
  return points.filter((point) => point.end >= from);
}
/** Ranges worth offering: each must show more periods than the one before it, and at least two. */
export function trendRanges(points: TrendPoint[]) {
  let shown = 1;
  return TREND_RANGES.filter((range) => {
    const count = trendWindow(points, range.days).length;
    if (count <= shown) return false;
    shown = count;
    return true;
  });
}
/**
 * The vertical scale. The band is never narrower than TREND_MIN_BAND of the level, so a week of prices that moved by
 * half a percent draws as nearly flat instead of filling the chart with peaks: the height of a move says how big it was.
 */
export const TREND_MIN_BAND = 0.04;
export function trendScale(values: number[]): { min: number; max: number } {
  const low = Math.min(...values),
    high = Math.max(...values),
    middle = (low + high) / 2,
    half = Math.max((high - low) / 2, (Math.abs(middle) * TREND_MIN_BAND) / 2) * 1.08 || 1;
  return { min: middle - half, max: middle + half };
}
/** A period longer than a day is one value for the whole period (ten-day and monthly prices): drawn as a flat step. */
export const trendStepped = (points: TrendPoint[]) => points.some((point) => point.start !== point.end);

const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86400_000;

export interface ChartFrame {
  width: number;
  height: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
}
export interface ChartMark {
  /** Where the period ends on the time axis; a daily price is this single place. */
  x: number;
  /** Where the period starts; equal to `x` for a daily price. */
  from: number;
  y: number;
}

/**
 * Where each published period sits. Time runs left to right by calendar date, so a weekend or a pause in publication
 * shows as a gap in time instead of being closed up. A daily price is a vertex at its date; a longer period is a flat
 * stretch from its first day to its last. No value is drawn between periods except the straight join.
 */
export function chartGeometry(points: TrendPoint[], frame: ChartFrame) {
  const stepped = trendStepped(points);
  const first = points[0]!,
    last = points.at(-1)!;
  const t0 = dayNumber(stepped ? first.start : first.end),
    t1 = dayNumber(last.end);
  const { min, max } = trendScale(points.map((point) => point.value));
  const innerWidth = frame.width - frame.left - frame.right,
    innerHeight = frame.height - frame.top - frame.bottom;
  const xOf = (iso: string) => (t1 === t0 ? frame.left + innerWidth / 2 : frame.left + (innerWidth * (dayNumber(iso) - t0)) / (t1 - t0));
  const yOf = (value: number) => frame.top + innerHeight * (1 - (value - min) / (max - min));
  const marks: ChartMark[] = points.map((point) => ({ x: xOf(point.end), from: xOf(stepped ? point.start : point.end), y: yOf(point.value) }));
  const n = (value: number) => Number(value.toFixed(2));
  let line = "";
  for (const [index, mark] of marks.entries()) {
    line += `${index ? "L" : "M"}${n(mark.from)} ${n(mark.y)}`;
    if (mark.x !== mark.from) line += `H${n(mark.x)}`;
  }
  const floor = n(frame.height - frame.bottom);
  const area = `${line}V${floor}H${n(marks[0]!.from)}Z`;
  return { marks, line, area, min, max, stepped, xOf, yOf, days: t1 - t0 };
}
export type Geometry = ReturnType<typeof chartGeometry>;

/** Where everything drawn in one window of a quote's history stands in another: a stretch and a shift each way. */
export function between(points: TrendPoint[], from: Geometry, to: Geometry): [a: number, b: number, c: number, d: number, e: number, f: number] {
  const [first, last] = [points[0]!.end, points.at(-1)!.end];
  const wide = (to.xOf(last) - to.xOf(first)) / (from.xOf(last) - from.xOf(first)),
    tall = (to.yOf(to.max) - to.yOf(to.min)) / (from.yOf(to.max) - from.yOf(to.min));
  return [wide, 0, 0, tall, to.xOf(first) - wide * from.xOf(first), to.yOf(to.min) - tall * from.yOf(to.min)];
}

/** The period under a place on the time axis: the one whose stretch is nearest. */
export function nearestMark(marks: ChartMark[], x: number): number {
  let best = 0,
    distance = Number.POSITIVE_INFINITY;
  for (const [index, mark] of marks.entries()) {
    const d = x < mark.from ? mark.from - x : x > mark.x ? x - mark.x : 0;
    if (d < distance || (d === distance && d === 0)) {
      best = index;
      distance = d;
    }
  }
  return best;
}

/** Round values inside the scale for the horizontal guide lines (1, 2, 2.5 or 5 times a power of ten apart). */
export function valueTicks(min: number, max: number, wanted = 3): Array<{ value: number; text: string }> {
  const rough = (max - min) / (wanted + 1);
  if (!(rough > 0)) return [];
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((candidate) => candidate >= rough)!;
  // As many decimals as the step itself needs (2.5 → 1, 0.05 → 2, 500 → 0).
  const decimals = Math.min(6, (String(Number(step.toPrecision(12))).split(".")[1] ?? "").length);
  const format = new Intl.NumberFormat("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const ticks: Array<{ value: number; text: string }> = [];
  for (let k = Math.ceil(min / step); k * step <= max; k++) {
    const value = Number((k * step).toPrecision(12));
    // Keep clear of the top and bottom edges, where the label would be cut off or sit on the axis.
    if ((value - min) / (max - min) > 0.06 && (value - min) / (max - min) < 0.94) ticks.push({ value, text: format.format(value) });
  }
  return ticks;
}

export type TimeTick = { x: number; month: number } | { x: number; index: number };

/**
 * Labels under the time axis: month starts when the chart spans more than about ten weeks (at most six), otherwise
 * up to `wanted` of the periods themselves, the first and the last among them.
 */
export function timeTicks(points: TrendPoint[], geometry: Pick<Geometry, "marks" | "xOf" | "days" | "stepped">, wanted = 4): TimeTick[] {
  if (geometry.days > 75) {
    const first = geometry.stepped ? points[0]!.start : points[0]!.end,
      last = points.at(-1)!.end;
    const months: string[] = [];
    let [year, month] = [Number(first.slice(0, 4)), Number(first.slice(5, 7))];
    for (;;) {
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
      const iso = `${year}-${String(month).padStart(2, "0")}-01`;
      if (iso > last) break;
      months.push(iso);
    }
    const every = Math.ceil(months.length / 6);
    return months.filter((_, index) => index % every === 0).map((iso) => ({ x: geometry.xOf(iso), month: Number(iso.slice(5, 7)) }));
  }
  const count = Math.min(wanted, points.length);
  const indexes = [...new Set(Array.from({ length: count }, (_, i) => (count === 1 ? 0 : Math.round((i * (points.length - 1)) / (count - 1)))))];
  return indexes.map((index) => ({ x: (geometry.marks[index]!.from + geometry.marks[index]!.x) / 2, index }));
}

/** The highest and lowest period shown, and how far the last period is from the first (one decimal, like the API's change). */
export function rangeStats(points: TrendPoint[]) {
  let high = points[0]!,
    low = points[0]!;
  for (const point of points) {
    if (point.value > high.value) high = point;
    if (point.value < low.value) low = point;
  }
  const first = points[0]!,
    last = points.at(-1)!;
  let change: ReturnType<typeof changeText> | null = null;
  if (points.length > 1 && first.value > 0) {
    const percent = (((last.value - first.value) / first.value) * 100).toFixed(1);
    change = changeText(percent === "-0.0" ? "0.0" : percent);
  }
  return { high, low, first, last, change };
}
