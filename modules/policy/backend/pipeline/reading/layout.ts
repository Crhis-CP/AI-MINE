/**
 * From the runs of text a PDF page draws to paragraphs and tables (TASK-1062). Pure geometry: no PDF library, no model,
 * no I/O. A PDF knows no paragraphs, only pieces of text at positions; quotes, clause numbers and amounts are lost when
 * those pieces are taken one by one, so they are put back together here the way a reader sees them:
 *
 * - runs on one baseline are a line; lines are a paragraph until the next one starts deliberately (its first word would
 *   still have fitted on the line before, a wider gap, a clause number, an indent, another size);
 * - ruled tables become table markup from their own lines, so an amount stays in the row it belongs to;
 * - headers and footers that say the same at the same place on most pages are told once, page numbers not at all (edges.ts);
 * - a paragraph or table cut by a page break is joined again.
 *
 * Coordinates are the page as displayed: origin top left, y grows downwards, in PDF points.
 */
import { headingOf, isAnnexTitle } from "../../core/provisions.ts";
import { edgeLines } from "./edges.ts";

export type Run = { text: string; x: number; y: number; width: number; size: number };
/** A thin straight line: horizontal when y0 = y1, vertical when x0 = x1. */
export type Rule = { x0: number; y0: number; x1: number; y1: number };
export type LayoutPage = { page: number; width: number; height: number; runs: Run[]; rules: Rule[] };
/**
 * `html` only for a table; its text is exactly the text of that markup. `beside`: it may be a running head, which cuts no
 * sentence. `astray`: it begins with the number of an article that the text does not go on from.
 */
export type LayoutBlock = { page: number; text: string; html?: string; beside?: true; astray?: true };

type Line = {
  text: string;
  x0: number;
  x1: number;
  y: number;
  size: number;
  page: number;
  /** Where the line stands empty for more than a word space, and how many characters of it come before. */
  gaps: { from: number; to: number; at: number }[];
  /** A row of a table without rules: it is a line of its own, with tabs between its cells. */
  row?: true;
};
type Table = { page: number; lastPage: number; x0: number; y0: number; x1: number; y1: number; columns: number[]; cells: Cell[]; rows: number };
type Cell = { row: number; column: number; rows: number; columns: number; text: string };
/** `beside`: a line that may be there for the sake of the paper; `head` is one that certainly is. */
type Element = { line: Line; beside?: "head" | "counting"; table?: undefined } | { table: Table; line?: undefined; beside?: undefined };

const HAN = /[\p{Script=Han}　-〿＀-￯]/u;
const FINISHED = /[.;:。；：！？!?…]["”’»)）\]】]*$/u;
/** How a clause, item or heading of a legal text begins. Case matters: a wrapped "artículo 5°" is a reference. */
const CLAUSE =
  /^(?:(?:ART[ÍI]CULO|Art[íi]culo|ART\.|Art\.|T[ÍI]TULO|T[íi]tulo|CAP[ÍI]TULO|Cap[íi]tulo|SECCI[ÓO]N|Secci[óo]n|ANEXO|Anexo|ARTICLE|Article|SECTION|Section|CHAPTER|Chapter|ANNEX|Annex|SCHEDULE|Schedule)(?![\p{L}])|第\s*[零〇一二三四五六七八九十百千\d]+\s*[编章节条]|[（(](?:[一二三四五六七八九十]{1,3}|\d{1,3}|[a-zñ]{1,2}|[ivxlc]{1,5})[)）]|[一二三四五六七八九十]{1,3}、|(?:\d{1,3}|[A-Za-zñ]|[ivxlc]{1,5})(?:[)）]|\.-?(?=\s|\p{Script=Han}|$)|、|．)|\d{1,2}(?:\.\d{1,2}){1,4}\.?(?=\s|\p{Script=Han})|[•·▪◦‣–—-]\s)/u;
/** An article that is itself given here, "ARTÍCULO 5°.- El canon…", "第五条 占用费…": no sentence that names one goes on so. */
const ARTICLE =
  /^(?:(?:ART[ÍI]CULO|Art[íi]culo|ART\.|Art\.)\s*(?:\d+|\p{Lu}{4,})\s*[°ºª]?\s*(?:\.\s*[-–—]|:)(?!\s*del?\s)|第\s*[零〇一二三四五六七八九十百千\d]+\s*条\s+(?![有相]关(?:规定|条款)(?:的|[，。；]))(?=\p{Script=Han})[^的规中内所和及与或至第前后款项])/u;
/**
 * A word that asks for another one: behind it "附件1" or "第八条" is only named, "具体标准按照 | 附件1标准执行". A verb does not:
 * "本表由企业填写" ends a form, and the next annex begins below it. Nor does the last character of a name: "联系人：李平、张和".
 */
const EXPECTS =
  /(?:[，、]|[依按参遵比]照|根据|(?:或|(?<![饱总共])和|(?<!参)与|(?<!普)及|(?<![目标])的|(?<!意)见|[按将把])(?<!(?:^|[长任记理人员]\s+|[：:]\s*(?:\p{Script=Han}{2,4}[、，\s]\s*){0,6})\p{Script=Han}{1,2}.))\s*$/u;
/** What the article of a law stands behind in a sentence: "参照本办法 | 第八条 有关条件", "lo dispuesto en el | ARTÍCULO 12: …". */
const CITES =
  /(?:[本该](?:办法|规定|细则|条例|规程|规则|标准|制度|方案|通知|决定|意见|公告|法)|(?<!\p{L})(?:[aeouy]|al|del?|el|l[ao]s?|en|por|con|como|seg[úu]n|que|AL|DEL?|EL|L[AO]S?|EN|POR|CON|COMO|SEG[ÚU]N|QUE))\s*$/u;
/** What is over without a full stop: the date below a signature, "（此件公开发布）". */
const DATED = /(?:[\d一二三四五六七八九十]\s*日(?:印发)?|(?<!\p{L})de\s+\d{4}|^\s*[（(][^（）()]*[）)])\s*$/u;
/** The names of those who sign a document: "示例省自然资源厅 示例省财政厅（盖章）". */
const SIGNED = /^[^，。；：]*[厅局委会府部院署处办室司心站所](?:[（(][^（）()]{1,8}[）)])?$/u;
/** What has a line of its own at the end of a document: "（此件公开发布）", "联系人：张三". */
const APART = /^(?:[（(]此件[^（）()]{2,20}[）)]$|(?:联系人|联系电话|抄送|抄报|主送|主题词)\s*[：:])/u;
/** The title of a chapter by itself: "第三章 矿业权出让收益的征收、管理和使用". */
const CHAPTER = /^第\s*[零〇一二三四五六七八九十百千\d]+\s*[编章节](?!\s*(?:的|规定|所|中))/u;
/** Whether an article begins right below the title of its chapter or, the first one, of its annex: it is no part of that, however long it is. */
const beginsBelow = (title: string, line: string): boolean => {
  const article = line.startsWith("第") && !/[，。；]/u.test(title) ? headingOf(line) : null;
  return article !== null && (CHAPTER.test(title) || (article.number === 1 && isAnnexTitle(title)));
};
/** Whether a line begins an annex: "附件1 某某办法", "ANEXO I". */
const beginsAnnex = (text: string, before: string): boolean =>
  /^[(（[【]?\s*(?:附|ANEXO|Anexo|ANNEX|Annex|SCHEDULE|Schedule)/u.test(text) && isAnnexTitle(text) && !EXPECTS.test(before);
const isMarker = (text: string, before: string): boolean => CLAUSE.test(text) || beginsAnnex(text, before);

const near = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance;
const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);
/** The value most of the numbers agree on within a tolerance, and how many do. */
function mode(values: readonly number[], tolerance: number): { value: number; count: number } {
  const sorted = [...values].sort((a, b) => a - b);
  let best = { value: values[0] ?? 0, count: 0 },
    from = 0,
    to = 0,
    sum = 0;
  for (const value of sorted) {
    while (to < sorted.length && sorted[to]! <= value + tolerance) sum += sorted[to++]!;
    while (sorted[from]! < value - tolerance) sum -= sorted[from++]!;
    if (to - from > best.count) best = { value: sum / (to - from), count: to - from };
  }
  return best;
}

/** Text over a line end: no space between Chinese characters, a word divided by a hyphen in one piece again. */
export function joinText(before: string, after: string, whole = ""): string {
  const left = before.trimEnd(),
    right = after.trimStart();
  if (!left || !right) return left + right;
  if (HAN.test(left.at(-1)!) || HAN.test(right[0]!)) return left + right;
  const divided = /(\p{L}+)-$/u.exec(left),
    rest = /^\p{Ll}+/u.exec(right);
  // "técnico-económico" cut at its own hyphen keeps it when the document writes the word with one elsewhere.
  if (divided && rest && !whole.includes(`${divided[1]}-${rest[0]}`)) return left.slice(0, -1) + right;
  return divided && rest ? left + right : `${left} ${right}`;
}

/** The space two texts need between them in one line. */
export const spaceBetween = (before: string, after: string): string => (joinText(before.slice(-1), after.slice(0, 1)).length > 2 ? " " : "");

/** Whether a text that breaks off goes on in the next one: it is not finished, and the next does not begin a clause. */
export const continues = (before: string, after: string) => !FINISHED.test(before.trimEnd()) && !isMarker(after.trimStart(), before);

/** Runs in the order the page draws them, which for generated documents is the reading order, also inside table cells. */
function linesOf(runs: readonly Run[], page: number): Line[] {
  const lines: Line[] = [];
  let current: Line | null = null,
    space = false;
  for (const run of runs) {
    if (!run.text.trim()) {
      space = true;
      continue;
    }
    const size = current ? Math.max(current.size, run.size) : run.size;
    if (current && Math.abs(run.y - current.y) <= 0.5 * size && run.x >= current.x1 - 0.35 * size) {
      const gap = run.x - current.x1,
        han = HAN.test(current.text.at(-1)!) && HAN.test(run.text.trimStart()[0]!);
      const apart = han ? gap > 0.6 * size : space || gap > 0.18 * size || /\s$/.test(current.text) || /^\s/.test(run.text);
      if (gap > 1.2 * size) current.gaps.push({ from: current.x1, to: run.x, at: current.text.trimEnd().length });
      current.text = current.text.trimEnd() + (apart ? " " : "") + run.text.trimStart();
      current.x1 = Math.max(current.x1, run.x + run.width);
      // A raised or lowered small run (N°, m²) does not move the line it belongs to.
      if (run.size > current.size) {
        current.y = run.y;
        current.size = run.size;
      }
    } else {
      current = { text: run.text.trim(), x0: run.x, x1: run.x + run.width, y: run.y, size: run.size, page, gaps: [] };
      lines.push(current);
    }
    space = /\s$/.test(run.text);
  }
  return lines;
}

/** With fewer letters on either side of the gap a row is one of a table; a Chinese character says as much as two of them. */
const COLUMN_LETTERS = 20;
type Part = Pick<Line, "text" | "x0" | "x1" | "size">;
/**
 * How far what stands on one side of a gap runs on from line to line, as prose does and the items or amounts of a table
 * do not, and at which lines something new can begin. A line that begins with a figure can be an amount in a cell of its
 * own or the middle of a sentence, so it does not count for the first and counts for the second.
 */
function runningOn(parts: readonly Part[]): { share: number; starts: Set<number> } {
  const edge = Math.max(...parts.map((part) => part.x1)),
    starts = new Set<number>();
  let [on, anew] = [0, 0];
  for (const [i, part] of parts.entries()) {
    const before = parts[i - 1];
    if (!before) continue;
    const figure = /^[^\p{L}]*\d/u.test(part.text),
      goesOn = HAN.test(part.text[0]!) ? before.x1 > edge - 2 * before.size : /^[^\p{L}]*\p{Ll}/u.test(part.text);
    if (!figure && goesOn && !FINISHED.test(before.text) && !isMarker(part.text, before.text)) on++;
    else {
      starts.add(i);
      if (!figure) anew++;
    }
  }
  return { share: on / (on + anew || 1), starts };
}
/**
 * Whether both sides of a gap are text of their own. In a table what is new on the left is new on the right as well, an
 * offence and its fine, and where one of the two is longer its last lines have nothing beside them (`alone`); the
 * paragraphs of two columns begin side by side only by chance.
 */
function areColumns(left: readonly Part[], right: readonly Part[], alone: number): boolean {
  const rows = left.length,
    letters = (parts: readonly Part[]) => parts.reduce((sum, { text }) => sum + text.length + (text.match(/\p{Script=Han}/gu)?.length ?? 0), 0) / rows;
  if (rows < 8 || alone > 0.1 * rows || Math.min(letters(left), letters(right)) < COLUMN_LETTERS) return false;
  const [one, two] = [runningOn(left), runningOn(right)],
    together = [...one.starts].filter((i) => two.starts.has(i)).length,
    byChance = (one.starts.size * two.starts.size) / (rows - 1);
  return Math.min(one.share, two.share) >= 0.1 && (together < 2 || together <= 0.3 * byChance + 0.7 * Math.min(one.starts.size, two.starts.size));
}
/** Columns of text that a page draws row by row, taken apart where most of its rows have the same gap. */
function intoColumns(lines: Line[]): Line[] {
  const gapAt = (line: Line, x: number) => line.gaps.find((gap) => gap.from < x && gap.to > x);
  let best = { x: 0, rows: [] as Line[] };
  for (const line of lines)
    for (const { from, to } of line.gaps) {
      const x = (from + to) / 2,
        rows = lines.filter((other) => gapAt(other, x));
      if (rows.length > best.rows.length) best = { x, rows };
    }
  const { x, rows } = best,
    crossing = lines.filter((line) => line.x0 < x && line.x1 > x).length;
  const leftOf = (line: Line): Line => {
    const gap = gapAt(line, x)!;
    return { ...line, text: line.text.slice(0, gap.at), x1: gap.from, gaps: line.gaps.filter(({ at }) => at < gap.at) };
  };
  const rightOf = (line: Line): Line => {
    const gap = gapAt(line, x)!,
      rest = line.text.slice(gap.at),
      cut = gap.at + rest.length - rest.trimStart().length;
    return { ...line, text: rest.trimStart(), x0: gap.to, gaps: line.gaps.filter(({ at }) => at > gap.at).map((own) => ({ ...own, at: own.at - cut })) };
  };
  if (rows.length < 0.6 * crossing) return lines;
  const between = lines.slice(lines.indexOf(rows[0]!), lines.indexOf(rows.at(-1)!)),
    alone = between.filter((line) => !gapAt(line, x) && (line.x1 <= x || line.x0 >= x)).length;
  if (!areColumns(rows.map(leftOf), rows.map(rightOf), alone)) return lines;
  const out: Line[] = [];
  let left: Line[] = [],
    right: Line[] = [];
  const flush = () => {
    out.push(...intoColumns(left), ...intoColumns(right));
    left = [];
    right = [];
  };
  for (const line of lines) {
    if (gapAt(line, x)) {
      left.push(leftOf(line));
      right.push(rightOf(line));
    } else if (line.x1 <= x) left.push(line);
    else if (line.x0 >= x) right.push(line);
    else {
      // A line over both columns parts what stands above it from what stands below.
      flush();
      out.push(line);
    }
  }
  flush();
  return out;
}

/** "a)", "12." or a bullet: what stands behind it is indented text, not another cell. */
const ITEM = /^(?:[（(]?[\p{L}\p{N}]{1,5}[)）.、．:-]+|[•·▪◦‣–—-])$/u;
/** With fewer lines one below the other a common gap is chance. */
const FEWEST_ROWS = 3;
/** Marks the rows of tables that have no rules: lines one below the other with a gap at the same place. */
function withRows(lines: Line[]): Line[] {
  const out = [...lines];
  const gapsOf = (line: Line) => line.gaps.filter((gap) => !ITEM.test(line.text.slice(0, gap.at).trim()));
  for (let from = 0; from < lines.length; from++) {
    let common = gapsOf(lines[from]!).map((gap) => ({ from: gap.from, to: gap.to })),
      last = lines[from]!;
    const rows = [from];
    for (let i = from + 1; i < lines.length && common.length; i++) {
      const line = lines[i]!;
      if (line.y <= last.y) break;
      const shared = common.flatMap((one) =>
        gapsOf(line).flatMap((gap) => {
          const both = { from: Math.max(one.from, gap.from), to: Math.min(one.to, gap.to) };
          return both.to - both.from >= 0.8 * line.size ? [both] : [];
        }),
      );
      // A cell that takes several lines leaves the others of its row empty.
      if (shared.length) {
        common = shared;
        rows.push(i);
      } else if (!common.every((gap) => line.x1 <= gap.to || line.x0 >= gap.from)) break;
      last = line;
    }
    if (rows.length < FEWEST_ROWS) continue;
    for (const i of rows) {
      const { text, gaps } = lines[i]!;
      out[i] = { ...lines[i]!, row: true, text: gaps.reduce((words, { at }) => `${words.slice(0, at)}\t${words.slice(at + 1)}`, text) };
    }
    from = rows.at(-1)!;
  }
  return out;
}

/** Positions that lie within a few points of each other are one border of the grid. */
function grid(values: number[], tolerance = 4): number[] {
  const out: number[][] = [];
  for (const value of [...values].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && value - last.at(-1)! <= tolerance) last.push(value);
    else out.push([value]);
  }
  return out.map((group) => group.reduce((a, b) => a + b, 0) / group.length);
}

/** Ruled tables of a page: rules that touch each other enclose cells; a border that is missing between two joins them. */
function tablesOf(page: LayoutPage): { tables: Table[]; rest: Run[] } {
  const horizontal = page.rules.filter((r) => near(r.y0, r.y1, 0.01) && r.x1 - r.x0 >= 8),
    vertical = page.rules.filter((r) => near(r.x0, r.x1, 0.01) && r.y1 - r.y0 >= 5);
  const rules = [...horizontal, ...vertical],
    group = rules.map((_, i) => i);
  const root = (i: number): number => {
    let at = i;
    while (group[at] !== at) at = group[at]!;
    group[i] = at;
    return at;
  };
  const touch = (a: Rule, b: Rule) => overlap(a.x0, a.x1, b.x0, b.x1) >= -3 && overlap(a.y0, a.y1, b.y0, b.y1) >= -3;
  for (let i = 0; i < rules.length; i++)
    for (let j = i + 1; j < rules.length; j++) if (root(i) !== root(j) && touch(rules[i]!, rules[j]!)) group[root(j)] = root(i);
  const tables: Table[] = [],
    taken = new Set<Run>();
  for (const id of new Set(rules.map((_, i) => root(i)))) {
    const own = rules.filter((_, i) => root(i) === id),
      across = own.filter((r) => r.y0 === r.y1),
      down = own.filter((r) => r.x0 === r.x1);
    if (across.length < 2 || down.length < 1) continue;
    const xs = grid([...down.map((r) => r.x0), Math.min(...own.map((r) => r.x0)), Math.max(...own.map((r) => r.x1))]),
      ys = grid([...across.map((r) => r.y0), Math.min(...own.map((r) => r.y0)), Math.max(...own.map((r) => r.y1))]);
    const columns = xs.length - 1,
      rows = ys.length - 1;
    // One frame around text is no table, and thousands of cells are a drawing.
    if (columns < 1 || rows < 1 || columns * rows < 2 || columns > 40 || rows > 400) continue;
    const at = (row: number, column: number) => row * columns + column,
      merged = Array.from({ length: rows * columns }, (_, i) => i);
    const top = (i: number): number => (merged[i] === i ? i : top(merged[i]!));
    const middle = (values: number[], i: number) => (values[i]! + values[i + 1]!) / 2;
    for (let row = 0; row < rows; row++)
      for (let column = 0; column < columns; column++) {
        const x = middle(xs, column),
          y = middle(ys, row);
        if (column + 1 < columns && !down.some((r) => near(r.x0, xs[column + 1]!, 4) && r.y0 <= y + 1 && r.y1 >= y - 1))
          merged[Math.max(top(at(row, column)), top(at(row, column + 1)))] = Math.min(top(at(row, column)), top(at(row, column + 1)));
        if (row + 1 < rows && !across.some((r) => near(r.y0, ys[row + 1]!, 4) && r.x0 <= x + 1 && r.x1 >= x - 1))
          merged[Math.max(top(at(row, column)), top(at(row + 1, column)))] = Math.min(top(at(row, column)), top(at(row + 1, column)));
      }
    const cells: (Cell & { runs: Run[] })[] = [],
      cellAt = new Map<number, Cell & { runs: Run[] }>();
    for (const start of new Set(merged.map((_, i) => top(i)))) {
      const members = merged.flatMap((_, i) => (top(i) === start ? [i] : []));
      const memberRows = members.map((i) => Math.floor(i / columns)),
        memberColumns = members.map((i) => i % columns);
      const row = Math.min(...memberRows),
        column = Math.min(...memberColumns),
        height = Math.max(...memberRows) - row + 1,
        width = Math.max(...memberColumns) - column + 1;
      // Borders that leave an L-shaped rest cannot be written as one cell: keep its squares apart.
      const parts =
        height * width === members.length
          ? [{ row, column, rows: height, columns: width, members }]
          : members.map((i) => ({ row: Math.floor(i / columns), column: i % columns, rows: 1, columns: 1, members: [i] }));
      for (const { members: squares, ...cell } of parts) {
        const made = { ...cell, text: "", runs: [] };
        cells.push(made);
        for (const square of squares) cellAt.set(square, made);
      }
    }
    if (cells.length < 2) continue;
    const inside = page.runs.filter((run) => {
      const x = run.x + run.width / 2,
        y = run.y - run.size / 3;
      return !taken.has(run) && x > xs[0]! && x < xs.at(-1)! && y > ys[0]! && y < ys.at(-1)!;
    });
    if (!inside.some((run) => run.text.trim())) continue;
    for (const run of inside) {
      taken.add(run);
      const x = run.text.trim() ? run.x + Math.min(run.width, run.size) / 2 : run.x,
        y = run.y - run.size / 3;
      const column = Math.max(
          0,
          xs.findLastIndex((value) => value <= x),
        ),
        row = Math.max(
          0,
          ys.findLastIndex((value) => value <= y),
        );
      cellAt.get(at(Math.min(row, rows - 1), Math.min(column, columns - 1)))!.runs.push(run);
    }
    for (const cell of cells) cell.text = linesOf(cell.runs, page.page).reduce((text, line) => joinText(text, line.text), "");
    tables.push({
      page: page.page,
      lastPage: page.page,
      x0: xs[0]!,
      x1: xs.at(-1)!,
      y0: ys[0]!,
      y1: ys.at(-1)!,
      columns: xs,
      rows,
      cells: cells.map(({ runs: _, ...cell }) => cell).sort((a, b) => a.row - b.row || a.column - b.column),
    });
  }
  return { tables, rest: page.runs.filter((run) => !taken.has(run)) };
}

const asMarkup = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/**
 * Table markup whose own text keeps rows and cells apart: a tab between two cells, a line end between two rows. Whatever
 * takes the text out of the markup later (quotes, translation, provisions) still sees which amount stands in which row.
 */
export function tableHtml(rows: readonly (readonly { text: string; columns?: number; rows?: number }[])[]): string {
  const span = (name: string, value = 1) => (value > 1 ? ` ${name}="${value}"` : "");
  return `<table><tbody>${rows
    .map((row) => `<tr>${row.map((cell) => `<td${span("colspan", cell.columns)}${span("rowspan", cell.rows)}>${asMarkup(cell.text)}</td>`).join("\t")}</tr>`)
    .join("\n")}</tbody></table>`;
}
function tableBlock(table: Table): LayoutBlock {
  const rows: Cell[][] = Array.from({ length: table.rows }, () => []);
  for (const cell of table.cells) rows[cell.row]!.push(cell);
  const shown = rows.filter((row) => row.some((cell) => cell.text) || row.some((cell) => cell.rows > 1));
  return { page: table.page, text: shown.map((row) => row.map((cell) => cell.text).join("\t")).join("\n"), html: tableHtml(shown) };
}

/** The lines at the top and at the bottom of the pages, from the edge inwards, told apart from the text. */
function edgesOf(pages: readonly { page: LayoutPage; lines: Line[] }[]) {
  const sides = (["top", "bottom"] as const).map((side) =>
    edgeLines(
      pages.flatMap(({ page, lines }) => {
        const down = [...lines].sort((a, b) => a.y - b.y);
        return side === "top"
          ? down.slice(0, 3).filter((line) => line.y < page.height * 0.2)
          : down
              .slice(-3)
              .filter((line) => line.y > page.height * 0.8)
              .reverse();
      }),
      side,
      pages.length,
    ),
  );
  return {
    gone: new Set(sides.flatMap(({ gone }) => [...gone])),
    beside: new Map(
      sides.flatMap(({ heads, counting }) => [
        ...[...heads].map((line) => [line, "head"] as const),
        ...[...counting].map((line) => [line, "counting"] as const),
      ]),
    ),
  };
}

/** The right edge a line could have run to: what most lines of its column share, or the farthest when text is ragged. */
function rightEdge(line: Line, column: readonly Line[]): number {
  const ends = column
    .filter((other) => overlap(line.x0, line.x1, other.x0, other.x1) > 0 && near(other.size, line.size, 0.15 * line.size))
    .map((other) => other.x1);
  const common = mode(ends, 3);
  return common.count >= 3 && common.count >= ends.length * 0.25 ? common.value : Math.max(line.x1, ...ends);
}

function wordWidth(line: Line): number {
  const first = HAN.test(line.text[0]!) ? line.text.slice(0, 1) : (/^\S+/.exec(line.text)?.[0] ?? line.text);
  return HAN.test(line.text[0]!) ? line.size * 1.5 : ((line.x1 - line.x0) * first.length) / line.text.length;
}

/** Lines of one text flow to paragraphs. `pitch` is the usual distance between two lines of one paragraph. */
function paragraphs(elements: readonly Element[], whole: string, acrossPages: boolean): LayoutBlock[] {
  const lines = elements.flatMap((element) => (element.line && !element.beside ? [element.line] : []));
  const columnsOf = Map.groupBy(lines, (line) => line.page);
  const pitches = lines.slice(1).flatMap((line, i) => {
    const before = lines[i]!;
    return line.page === before.page && line.y > before.y && near(line.size, before.size, 0.6) ? [(line.y - before.y) / line.size] : [];
  });
  const pitch = mode(pitches.filter((value) => value < 3).slice(0, 2000), 0.06).value || 1.2;
  const out: (LayoutBlock & { last?: Line; first?: Line; count?: number })[] = [];
  /** Whether a line goes on with the paragraph that is open. Nothing is joined over a page that is not there: what it said stands between the two. */
  const goesOn = (line: Line): boolean => {
    const open = out.at(-1),
      before = open?.last;
    if (!open || !before || (before.page !== line.page && (!acrossPages || line.page > before.page + 1))) return false;
    return !startsParagraph(before, line, open, pitch, columnsOf);
  };
  let beside: LayoutBlock[] = [];
  for (const [i, element] of elements.entries()) {
    if (element.beside) {
      const { page, text } = element.line,
        next = elements.slice(i + 1).find((one) => !one.beside)?.line;
      if (next && goesOn(next)) beside.push({ page, text });
      else out.push({ page, text, ...(element.beside === "counting" ? { first: element.line, last: element.line, count: 1 } : {}) });
      continue;
    }
    const { line } = element,
      open = out.at(-1);
    if (line && open && goesOn(line)) {
      open.text = joinText(open.text, line.text, whole);
      open.last = line;
      open.count = open.count! + 1;
      continue;
    }
    out.push(...beside, line ? { page: line.page, text: line.text, first: line, last: line, count: 1 } : tableBlock(element.table));
    beside = [];
  }
  return [...out, ...beside].map(({ page, text, html }) => ({ page, text, ...(html ? { html } : {}) }));
}
function startsParagraph(
  above: Line,
  line: Line,
  open: { first?: Line; count?: number; text: string },
  pitch: number,
  columnsOf: Map<number, Line[]>,
): boolean {
  const cell = above.row && above.gaps.at(-1);
  // Only the last cell of a row can go on in the next line: anything else would stand behind the wrong cell.
  if (line.row || (cell && line.x0 < cell.to - 0.5 * line.size)) return true;
  const before = cell ? { ...above, x0: cell.to, text: above.text.slice(cell.at + 1) } : above,
    size = Math.max(before.size, line.size),
    annex = beginsAnnex(line.text, before.text),
    marker = annex || CLAUSE.test(line.text),
    finished = FINISHED.test(before.text);
  if (Math.abs(before.size - line.size) > 0.12 * size || APART.test(line.text) || beginsBelow(open.text, line.text)) return true;
  const right = rightEdge(before, columnsOf.get(before.page)!),
    middle = (l: Line) => (l.x0 + l.x1) / 2;
  const left = Math.min(
    ...columnsOf
      .get(before.page)!
      .filter((l) => overlap(l.x0, l.x1, before.x0, before.x1) > 0)
      .map((l) => l.x0),
  );
  const centred = (l: Line) => l.x0 - left > 0.8 * size && near(middle(l), (left + right) / 2, 0.6 * size);
  if (centred(before) && centred(line)) return before.x1 - before.x0 + wordWidth(line) < right - left || marker;
  // The first word of this line would still have fitted on the one before: the paragraph ended there on purpose. A
  // sentence that is not over needs more room than a word before that is believed: lines break early at brackets too.
  const han = HAN.test(line.text[0]!),
    room = finished ? 0 : (han ? 2.5 : 1) * size;
  if (before.x1 + 0.3 * size + wordWidth(line) + room < right - 0.3 * size) return true;
  // The title of an annex goes on from no date, nor from a signature that stands to the right.
  const aside =
    line.x0 < before.x0 - 1.2 * size && (before.x0 > (Math.min(left, line.x0) + right) / 2 || (line.x0 < before.x0 - 5 * size && SIGNED.test(before.text)));
  if (
    marker &&
    (finished || (annex && (aside || DATED.test(before.text))) || (ARTICLE.test(line.text) && !EXPECTS.test(before.text) && !CITES.test(before.text)))
  )
    return true;
  if (before.page !== line.page) return marker ? line.x0 < before.x0 - 0.5 * size : finished && !/^\p{Ll}/u.test(line.text);
  if (line.y - before.y > (pitch + 0.3) * size) return true;
  // Hanging text under "a)" and the first-line indent of the paragraph before are the paragraph's own shape. So is the rest of
  // a long title under "附件1：", but not the first article under it.
  const item = open.count === 1 && isMarker(before.text, "") && !/^(?:ART|Art|第)/u.test(before.text) && !(marker && beginsAnnex(before.text, ""));
  // Chinese paragraphs begin two characters in, also when the one before happened to fill its last line.
  if (han && finished && open.count === 1 && !item && near(line.x0, before.x0, 0.5 * size) && line.x0 - left > 1.2 * size) return true;
  if (line.x0 > before.x0 + 1.2 * size) return !item;
  // A Chinese date to the right, and a title in the middle above its first article, stand further in than any first line does.
  if (line.x0 < before.x0 - 1.2 * size) return open.count! > 1 || (han && line.x0 - left < 2.5 * size && (aside || (marker && line.x0 < before.x0 - 5 * size)));
  return false;
}

/** Whether lines stand beside each other, as columns do: then the drawing order is the only reading order there is. */
function sideBySide(elements: readonly Element[]): boolean {
  const boxes = elements.map((e) =>
    e.table ? { x0: e.table.x0, x1: e.table.x1, y0: e.table.y0, y1: e.table.y1 } : { x0: e.line.x0, x1: e.line.x1, y0: e.line.y - e.line.size, y1: e.line.y },
  );
  let pairs = 0;
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!,
        b = boxes[j]!;
      if (overlap(a.y0, a.y1, b.y0, b.y1) > 0.5 * Math.min(a.y1 - a.y0, b.y1 - b.y0) && overlap(a.x0, a.x1, b.x0, b.x1) < 0) pairs++;
    }
  return pairs >= 3;
}

/**
 * The pages in reading order. `acrossPages`: whether a paragraph or table cut by a page break is joined again.
 */
export function layoutBlocks(pages: readonly LayoutPage[], { acrossPages = true } = {}): LayoutBlock[] {
  const read = pages.map((page) => {
    const { tables, rest } = tablesOf(page);
    return { page, tables, lines: withRows(intoColumns(linesOf(rest, page.page))) };
  });
  const { gone, beside } = edgesOf(read);
  const elements = read.flatMap(({ page, tables, lines }): Element[] => {
    const own: Element[] = [
      ...lines.filter((line) => !gone.has(line)).map((line) => ({ line, ...(beside.has(line) ? { beside: beside.get(line)! } : {}) })),
      ...tables.map((table) => ({ table })),
    ];
    const y = (element: Element) => (element.table ? element.table.y0 : element.line.y);
    // Drawn once per column, a page is read as drawn, tables where they stand; otherwise from top to bottom.
    if (!sideBySide(own))
      return own
        .map((element, i) => ({ element, i }))
        .sort((a, b) => y(a.element) - y(b.element) || a.i - b.i)
        .map((e) => e.element);
    const ordered: Element[] = own.filter((element) => element.line && !element.beside);
    for (const table of tables) {
      const after = ordered.findLastIndex((element) => y(element) <= table.y0 && overlap(table.x0, table.x1, element.line!.x0, element.line!.x1) > 0);
      ordered.splice(after + 1, 0, { table });
    }
    const edge = own.filter((element) => element.beside),
      above = (element: Element) => y(element) < page.height / 2;
    return [...edge.filter(above), ...ordered, ...edge.filter((element) => !above(element))];
  });
  // A table that ends one page and goes on with the same columns at the top of the next is one table.
  const joined: Element[] = [];
  for (const element of elements) {
    const last = joined.findLast((one) => one.beside !== "head")?.table,
      next = element.table;
    if (
      last &&
      next &&
      acrossPages &&
      next.page === last.lastPage + 1 &&
      last.columns.length === next.columns.length &&
      last.columns.every((x, i) => near(x, next.columns[i]!, 5))
    ) {
      last.cells.push(...next.cells.map((cell) => ({ ...cell, row: cell.row + last.rows })));
      last.rows += next.rows;
      last.lastPage = next.page;
    } else joined.push(next ? { table: { ...next, cells: [...next.cells] } } : element);
  }
  const whole = elements.map((element) => element.line?.text ?? "").join("\n");
  return paragraphs(joined, whole, acrossPages);
}
