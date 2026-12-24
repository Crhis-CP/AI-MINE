import * as cheerio from "cheerio";
import { isTag, isText, type AnyNode } from "domhandler";
import { writtenNumbers } from "../core/numbers.ts";
/** `disputed`: of the sentences given to `proseFragments`, what stands in this fragment. */
export type PolicyFragment = { source: string; suffix: string; sourceStart?: number; sourceEnd?: number; disputed?: string[] };

type Range = { from: number; to: number };
const within = (ranges: Range[]) => new Set(ranges.flatMap(({ from, to }) => Array.from({ length: Math.max(0, to - from - 1) }, (_, i) => from + 1 + i)));
/**
 * Where a text may be cut, the better places first. A number stays whole, and with the words it goes with ("30 (treinta)
 * días", "1° de enero", "Anexo II", "art. 5"): each half would say something else. So does a sentence that the
 * readings of a scan disagree on.
 */
function placesToCut(text: string, sentences: Range[]): number[][] {
  const gaps = [...text.matchAll(/[.!?。！？;；\n]\s*|\s+/gu)].map((m) => ({ from: m.index, at: m.index + m[0].length }));
  if (gaps.at(-1)?.at !== text.length) gaps.push({ from: text.length, at: text.length });
  const numbers = writtenNumbers(text),
    [inNumbers, inSentences] = [within(numbers), within(sentences)],
    begins = new Set(numbers.map(({ from }) => from)),
    ends = new Set(
      numbers.flatMap(({ to }) => {
        const end = to + /^[)）°º%％]*/u.exec(text.slice(to, to + 8))![0].length,
          // "1 (un) año"
          again = end + (/^[^\S\n]*[(（][^()（）\n]{1,40}[)）]/u.exec(text.slice(end, end + 50))?.[0].length ?? 0),
          word = /^[^\S\n]+\p{L}+/u.exec(text.slice(again, again + 40));
        return [end, again, again + (word?.[0].length ?? 0)];
      }),
    );
  const goesWithNumber = ({ from, at }: { from: number; at: number }) =>
    /^[^\S\n]+$/u.test(text.slice(from, at))
      ? begins.has(at) || ends.has(from)
      : begins.has(at) && /(?<!\p{L})\p{L}{1,4}\.[^\S\n]*$/u.test(text.slice(Math.max(0, from - 5), at));
  const uncut = gaps.filter(({ at }) => !inNumbers.has(at)),
    best = uncut.filter((gap) => !inSentences.has(gap.at) && !goesWithNumber(gap));
  return [best, uncut, gaps].map((list) => list.map(({ at }) => at));
}

/** Cuts only at explicit sentence/clause/word boundaries. HTML ancestors are copied, text is never discarded. */
export function proseFragments(source: string, html: boolean, limit: number, disputed: string[] = []): PolicyFragment[] {
  if (Buffer.byteLength(source) <= limit) return [{ source, suffix: "" }];
  const $ = html ? cheerio.load(source, null, false) : null;
  if ($?.root().find("table,img,svg,math").length) return [{ source, suffix: "" }];
  if ($)
    $.root()
      .find("ol")
      .each((_, list) => {
        let number = Number($(list).attr("start") ?? 1);
        $(list)
          .children("li")
          .each((_, item) => {
            if ($(item).attr("value")) number = Number($(item).attr("value"));
            if (Number.isSafeInteger(number)) $(item).attr("data-policy-item-number", String(number));
            number++;
          });
      });
  const text = $ ? $.root().text() : source;
  const sentences: Range[] = [];
  for (const words of disputed)
    for (let at = text.indexOf(words); words && at >= 0; at = text.indexOf(words, at + words.length)) sentences.push({ from: at, to: at + words.length });
  const places = placesToCut(text, sentences);
  const render = (from: number, to: number) => {
    if (!$) return text.slice(from, to);
    const root = $.root().clone();
    let offset = 0;
    const visit = (node: AnyNode, opened: number) => {
      if (isText(node)) {
        const end = offset + node.data.length;
        node.data = node.data.slice(Math.max(0, from - offset), Math.max(0, Math.min(end, to) - offset));
        offset = end;
        if (!node.data) $(node).remove();
      } else if (isTag(node)) {
        const start = offset;
        if (!$(node).text()) {
          // A line break has no text of its own. Standing exactly at a cut it goes once, with the text before it in the
          // same element, or with the text after it where it opens that element.
          if (start > opened ? start <= from || start > to : start < from || start >= to) $(node).remove();
          return;
        }
        for (const child of [...node.children]) visit(child, start);
        if (offset <= from || start >= to) $(node).remove();
      }
    };
    for (const node of [...root.contents()]) visit(node, 0);
    // Numbers follow original sibling positions, including repeated text and explicit value resets.
    root.find("ol").each((_, list) => {
      const number = $(list).children("li").first().attr("data-policy-item-number");
      if (number) $(list).attr("start", number);
    });
    root.find("[data-policy-item-number]").removeAttr("data-policy-item-number");
    return root.html() ?? "";
  };
  const output: PolicyFragment[] = [];
  let from = 0;
  while (from < text.length) {
    let to = from,
      content = "";
    for (const boundaries of places) {
      for (const boundary of boundaries) {
        if (boundary <= from) continue;
        const next = render(from, boundary);
        if (Buffer.byteLength(next) > limit) break;
        to = boundary;
        content = next;
      }
      if (to > from) break;
    }
    if (to === from) return [{ source, suffix: "" }];
    const pieces = sentences.map((range) => text.slice(Math.max(range.from, from), Math.min(range.to, to)).trim()).filter(Boolean);
    output.push({ source: content, suffix: `/text:${from}-${to}`, sourceStart: from, sourceEnd: to, disputed: [...new Set(pieces)] });
    from = to;
  }
  return output;
}
