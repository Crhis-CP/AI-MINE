/**
 * Where an article begins in the midst of a line (TASK-1062). Pure. A recognition can give a whole page as one
 * paragraph, and an article is found by the line it begins (core/provisions.ts). But a text also refers to articles,
 * its own and those of other laws: "en los términos del Art. 22 - inciso b) de la Ley N° 24.196". What begins one
 * stands behind the end of a sentence or below a title, a new sentence follows it, and its number goes on with the one
 * before it. In an annex the numbers begin anew, and those behind go on from there; a text that only names the article
 * of an annex goes on with its own. Where that is not plain the line stays whole: an article that is not parted from
 * the one before it still says its number, but a reference that is taken for one has every article behind it counted
 * under the wrong one.
 */
import { ANNEX_GOES_ON, ANNEX_NUMBER, beginsAnnex, breaksOff, headingOf } from "../../core/provisions.ts";
import type { LayoutBlock } from "./layout.ts";

const NUMERAL = String.raw`[零〇一二两三四五六七八九十百千\d０-９]+`,
  /** What an article begins with. None begins in brackets: "ANEXO I (Artículo 1°)". */
  ARTICLE = new RegExp(String.raw`(?<![(（]\s*)(?:第\s*(?=${NUMERAL}\s*条)|(?<!\p{L})(?:ART[ÍI]CULO|Art[íi]culo|ART\.|Art\.)\s*(?=[\p{L}\d]))`, "gu"),
  ORDINAL = "(?:Primer|Segund|Tercer|Cuart|Quint|Sext|S[ée]ptim|Octav|Noven|D[ée]cim|[ÚU]nic)[oa]",
  CHAPTER = String.raw`(?:第\s*${NUMERAL}\s*[编章节]|(?:T[ÍI]TULO|CAP[ÍI]TULO|SECCI[ÓO]N|T[íi]tulo|Cap[íi]tulo|Secci[óo]n)\s+(?:(?:[IVXLC]+|\d+)[ªº°]?|\p{Lu}{4,}|${ORDINAL})(?!\p{L}))`,
  ANNEX = String.raw`(?:附\s*[件表录]|附(?=\s*[:：])|(?:ANEXO|Anexo)(?!\p{L}))(?:\s*${ANNEX_NUMBER})?`,
  /** What stands before one that a text only names: "MODIFICACIONES AL CAPÍTULO I", "según el ANEXO II". */
  NAMING = `(?<!\\p{L})(?:${["a", "al", "de", "del", "el", "la", "en", "por", "con", "como", "según", "segun", "y", "e", "o"].flatMap((word) => [word, word.toUpperCase()]).join("|")})\\s+`,
  /** Where the title of an annex can begin, or that of a chapter. */
  TITLE = new RegExp(
    [
      String.raw`(?<!${NAMING}|[,;，；、]\s*)(?<annex>[(（[【]\s*${ANNEX}\s*[)）\]】]|(?<![(（[【]\s*)${ANNEX})`,
      String.raw`(?<=^|[\s.:。：！!？?"”’»)）\]》])(?<!${NAMING})${CHAPTER}`,
    ].join("|"),
    "gu",
  ),
  /** What goes on to the word "附件" or "ANEXO" behind it, "具体样式见附件", "el presente ANEXO", "la Resolución N° 5/2020 ANEXO I"; a date does not. */
  GLUED =
    /(?:(?!日)\p{Script=Han}|(?<!\p{L})\p{Ll}+\s*|(?<!\p{L})(?:el|la|los|las|del|al|de|su)\s+\p{Lu}[^,;:]{0,60}?N[°º]\s*[\d.]+(?:\/\d{2,4})?\s+(?:[-–—]\s*)?)$/u,
  /**
   * The words behind it: nothing in them ends a sentence but a full stop at the end. One behind a number or a letter
   * ends none, nor does an abbreviation: "1. OBJETO", "RESOLUCIÓN S.M. N° 45/2026", "del Art. 7°". What stands in brackets
   * belongs to the title. Before or behind a comma stands no title: "Anexo I de la Ley N° 8.200, Artículo 1°".
   */
  TITLE_WORDS =
    /^(?!\s*[,，]|[\s\S]*[,，]\s*$)(?:\s*[.:：]{1,2})?(?:[^.;:。；：，！!？?《》()（）]|\.(?<=\d\.(?=\d)|(?<![\p{L}\d])(?:\d{1,3}|[IVXLC]{1,5}|\p{Lu}|N[Rr][Oo]|[Aa][Rr][Tt]|[Ii][Nn][Cc]|[Rr]es|[Dd]ec)\.)|《[^《》]{2,80}》|[(（][^()（）]{0,200}(?:[)）]|$)|[)）]){0,300}(?:\.\s*)?$/u,
  /** Whether they go on to a sentence, "附件1所列…", or hold a name. */
  SAYS = new RegExp(String.raw`^\s*${ANNEX_GOES_ON}`, "u"),
  NAME = /\p{Script=Han}{2}|\p{L}{4}/u,
  /** What a title begins behind, if nothing else says that it is one. */
  OPENING = /(?:^|[.。！!？?]["”’»)）\]]*)\s*$/u,
  /** The date below a signature: "2025年6月18日", "Salta, 18 de junio de 2025". */
  DATED = /(?:[\d一二三四五六七八九十]\s*日|(?<!\p{L})de\s+\d{4})\s*$/u,
  INTRODUCED = /[:：]\s*$/u,
  INTRODUCES = /^\s*[:：–—-]/u,
  /** What stands behind the number of an annex in its title: a mark, a space or nothing. */
  PARTED = /^(?:\s*[.:：、–—-]{1,2}|(?=\s|$))/u,
  ANNEX_LINE = new RegExp(String.raw`^\s*(?:[(（[【]\s*)?${ANNEX}\s*[)）\]】]?${PARTED.source.slice(1)}`, "u"),
  /** Behind it a sentence of its own can stand in brackets. */
  SENTENCE_END = /[.。！!？?]["”’»)）\]]*(?:\s*[(（][^()（）]{1,100}[)）])?\s*$/u,
  ABBREVIATIONS = "conf|cfr?|v|ver|arts?|incs?|cit|op|p[áa]gs?|n[úu]m|nro|sgtes?|ss|concs?|cc|ap|dec|res|disp",
  /** "conf. Art. 19 - …": the full stop of an abbreviation. */
  ABBREVIATED = new RegExp(String.raw`(?<!\p{L})(?:${ABBREVIATIONS})\.\s*$`, "iu"),
  /** Where the first sentence of an article ends: not behind an abbreviation or an initial, but behind "Anexo I.". */
  FIRST_END = new RegExp(String.raw`[。！!？?:：]|(?<!(?<!\p{L})(?:${ABBREVIATIONS}|(?<!(?:anexo|t[íi]tulo|secci[óo]n)\s+)\p{L}))\.["”’»)）\]]*\s`, "iu"),
  /** A word that can be the last one of a sentence whose full stop was not read. */
  LAST_WORD = /(?<!\p{Script=Latin})(?:\p{L}{4,}|[\d０-９]+[°ºª]?|[ivxlc]+|\p{Script=Han}+)\s+$/iu,
  /** What only names the article behind it: "del Art. 22", "el citado Artículo 5°", "按照《某某办法》附件1第一条", "违反第一条", "标准与第一条不一致的". */
  CITING = new RegExp(
    [
      `(?<!\\p{L})(?:${["al", "de", "del", "el", "la", "los", "las", "en", "por", "con", "como", "según", "segun", "conforme", "mediante"].flatMap((word) => [word, word.toUpperCase()]).join("|")}|[aeoy]|(?:pre)?citad[oa]s?|referid[oa]s?|mencionad[oa]s?|dich[oa]s?)\\s+$`,
      String.raw`(?:(?:依照|按照|依据|根据|遵照|参照|比照|违反|符合)|见(?=\s*《))\s*(?:《[^《》]{1,80}》\s*(?:[(（][^()（）]{0,60}[)）])?\s*)?(?:附\s*[件表录][\p{L}\d]{0,3})?\s*$`,
      "[与和及或同按依以由对将在从自至到于除]$",
      "[本该](?:办法|规定|细则|条例|规程|规则|标准|制度|方案|通知|决定|意见|公告|法)$",
    ].join("|"),
    "u",
  ),
  /**
   * Behind it stands the article of a law that is named if no space parts the number from its words: a bracket that has not
   * closed yet, "（根据《某某条例》第十条制定）", or the name of that law in a sentence, "附件1的标准低于《某某条例》第一条标准的".
   */
  NAMED_IF_GLUED = /[(（][^()（）]*$|附\s*[件表录](?![^。；《》]*[:：]\s*《[^《》]*》$)[^。；《》]{0,60}《[^《》]{1,80}》$/u,
  /** What goes on from the number of an article to what is said about it: "第八条的规定", "第八条执行。". */
  REFERS = new RegExp(
    String.raw`^(?:[的、，。；：）》]|之(?![前后](?!的|增|新增|补充|插入))|所[称列述指]|第\s*${NUMERAL}\s*[款项]|(?:[至及和或与]者?|以及)\s*第\s*${NUMERAL}\s*[条款项]|(?:规定|要求|明确)的|(?:规定|要求|执行|办理|处理|处罚)[，。；）])`,
    "u",
  ),
  /**
   * "第八条明确了…" explains a law. An article can begin so as well, "第九条 要求听证的，…", but with a space or with the case
   * that it is about.
   */
  EXPLAINS = /^(?:规定|(?:明确|要求)(?!\p{Script=Han}{1,20}的，)|细化|(?:修?改|调整)为|新增|删[去除]|(?!为了|除了)\p{Script=Han}{2,6}了(?!解))/u,
  NEW_SENTENCE = /^["“«(（《【¿¡]*\s*(?:[\p{Lu}\p{Script=Han}\d]|[a-z]{1,4}\))/u;
/** So many articles in a row can have been left out before one that still goes on with the last. */
const LEFT_OUT = 5,
  /** The title of an annex is looked for in so many characters before an article. */
  TITLE_LENGTH = 300,
  /** The next article is looked for in so many places behind one. */
  AHEAD = 100;

type Place = { block: number; at: number };
/**
 * How the title of an annex or a chapter stands: `apart`, at the beginning of a paragraph that the one above does not
 * introduce; `plain`, at that of another or behind the end of a sentence; `named`, with a name, further on in an article
 * than its first sentence; or `within` a sentence that can as well only name it.
 */
type Title = Place & {
  isAnnex: boolean;
  hasName: boolean;
  /** The words before it go on to it: "en su ANEXO I", "la Resolución N° 5/2020 ANEXO I". */
  isCited: boolean;
  stands: "apart" | "plain" | "named" | "within";
};
/** What may be the beginning of an article. `isFull`: it is written as a beginning is, "ARTÍCULO 2°.-", "Art. 2° La" or "第二条 ". */
type Written = {
  number: number;
  rank: number;
  word: string;
  isFull: boolean;
  /** What stands between its number and its words, ".-", and null when no words follow. */
  mark: string | null;
};
type Head = Place &
  Written & {
    /**
     * What stands before it, in its line or in the one above; null for what no article can stand behind. `name`: Chinese
     * characters without a space, `mark`: a bracket that closes, "某某办法（试行） 第一条".
     */
    behind: "sentence" | "colon" | "word" | "name" | "mark" | null;
    /** The titles of chapters right before it. */
    chapters: readonly Title[];
    /** Those of an annex that it can stand under, the likeliest first. */
    annexes: readonly Title[];
    /** One of them stands right before it, and not in the midst of a sentence. */
    isTitled: boolean;
    /** It is written as only the beginning of an article is, "ARTÍCULO 2°.-", or as the last one that plainly is one, "ARTÍCULO 2° El". */
    isHeading: boolean;
  };
const isAfter = (one: Head, two: Head) => one.number > two.number || (one.number === two.number && one.rank > two.rank),
  isBehind = (one: Place, two: Place) => one.block > two.block || (one.block === two.block && one.at > two.at),
  isPlain = ({ stands }: Title) => stands === "apart" || stands === "plain";

/**
 * The titles right before the end of a part of a paragraph, the outermost first, "ANEXO I REGLAMENTO CAPÍTULO I OBJETO",
 * that of an annex among them, and the last plain one of an annex anywhere in it.
 */
type Titles = { titles: readonly Title[]; annex: Title | undefined; plain: Title | undefined };
/** `above`: what stands before the paragraph. `isLast`: it ends with this part, and the name of an annex can stand in the next one. */
function titlesOf(text: string, { block, at }: Place, above: string, isLast: boolean): Titles {
  const titles: Title[] = [],
    beginning = text.slice(0, 200),
    article = headingOf(beginning.trimStart()),
    // Before the first sentence of an article has ended a title is only named in it.
    from = article ? beginning.length - article.rest.length : 0,
    end = article ? text.slice(from).search(FIRST_END) : 0,
    ended = end < 0 ? text.length : from + end;
  let next = text.length,
    isRight = true,
    plain: Title | undefined;
  for (const { 0: mark, index, groups } of [...text.matchAll(TITLE)].reverse()) {
    const words = text.slice(index + mark.length, next),
      before = text.slice(Math.max(0, index - 40), index),
      isAnnex = groups!.annex !== undefined,
      isCited = GLUED.test(before),
      isGlued = isCited || (mark.startsWith("Anexo") && /\p{Ll}\s*$/u.test(before)),
      isFirst = !before.trim() && index <= 40,
      isSaid = SAYS.test(words) || (isAnnex && breaksOff(words.trim())),
      hasName = !isSaid && NAME.test(words),
      begins = !(isAnnex && isSaid) && (isFirst || (OPENING.test(before) && !ABBREVIATED.test(before)) || (isAnnex ? DATED : INTRODUCED).test(before)),
      // "…印发附件：某某办法", "Ana López Anexo I - Régimen": behind such a mark stands the name of an annex. "附件1《某某条例》第一条" names an article of that law.
      isIntroduced = INTRODUCES.test(words),
      isNamed =
        (hasName ? isLast || !/》$/u.test(words) || (isIntroduced && !isGlued) : isLast && !words.trim()) && (!isGlued || isIntroduced) && index >= ended,
      title: Title = {
        block,
        at: at + index,
        isAnnex,
        hasName,
        isCited,
        stands: begins ? (isFirst && !INTRODUCED.test(above) ? "apart" : "plain") : isNamed ? "named" : "within",
      };
    isRight &&= TITLE_WORDS.test(words);
    if (isRight) titles.push(title);
    if (isAnnex && isPlain(title) && (isRight || PARTED.test(words))) plain ??= title;
    if (!isRight && plain) break;
    next = index;
  }
  const annexes = titles.filter(({ isAnnex }) => isAnnex);
  return { titles: titles.reverse(), annex: annexes.find(({ stands }) => stands !== "within") ?? annexes[0], plain };
}
function behindWhat(before: string, isTitled: boolean): Head["behind"] {
  if (SENTENCE_END.test(before)) return ABBREVIATED.test(before) ? null : "sentence";
  if (INTRODUCED.test(before)) return "colon";
  if (/["”’»)）\]》]\s*$/u.test(before)) return "mark";
  return isTitled || LAST_WORD.test(before) ? "word" : /\p{Script=Han}[\d０-９]*$/u.test(before) ? "name" : null;
}
const OPENS = /[“«]|(?<![^\s:：(（])"(?=\S)/gu,
  CLOSES = /[”»]|(?<=[^\s:：(（])"/gu;
/**
 * Whether a place of a text stands between quotation marks: what does is the text of another law. One mark can have been
 * left out or misread. The places are asked for in their order.
 */
function quotesOf(text: string): (at: number) => boolean {
  const [opens, closes] = [OPENS, CLOSES].map((mark) => [...text.matchAll(mark)].map(({ index }) => index)) as [number[], number[]];
  let opened = 0,
    closed = 0;
  return (at) => {
    while (opens[opened]! < at) opened++;
    while (closes[closed]! < at) closed++;
    return (
      (opened > closed || (opens[opened - 1] ?? -1) > (closes[closed - 1] ?? -1)) &&
      (closes[closed] ?? Number.POSITIVE_INFINITY) < (opens[opened] ?? Number.POSITIVE_INFINITY)
    );
  };
}
/** How the article is written that a text begins with; null when what follows shows that it is only named there. */
function writtenAs(text: string, isInSentence: boolean): Written | null {
  const heading = headingOf(text);
  if (!heading) return null;
  const { number, rank, rest } = heading,
    written = text.slice(0, text.length - rest.length);
  if (REFERS.test(rest) || (EXPLAINS.test(rest) && !/\s$/u.test(written)) || (isInSentence && rest && !NEW_SENTENCE.test(rest))) return null;
  return {
    number,
    rank,
    word: /^(?:第|\p{L}+)/u.exec(written)![0].normalize("NFD").replace(/\p{M}/gu, ""),
    isFull: !rest || (written.startsWith("第") ? /\s$/u : /[.:\-–—)°º]\s*$/u).test(written),
    mark: rest && rest.search(ARTICLE) !== 0 ? /[°ºª.:\s\-–—]*$/u.exec(written)![0].replace(/[°ºª\s]+/gu, "") : null,
  };
}
function headsOf(blocks: readonly LayoutBlock[]): Head[] {
  const heads: Head[] = [];
  // What stands before the next article, the end of the paragraph above or the words in its own, with the titles in it;
  // and the last titles of an annex before that, a likely one and one in the midst of a sentence.
  let before = "",
    own = titlesOf("", { block: 0, at: 0 }, "", true),
    likely: Title | undefined,
    within: Title | undefined,
    style = "";
  for (const [block, { html, text }] of blocks.entries()) {
    if (html) continue;
    const above = before,
      isQuoted = quotesOf(text),
      start = text.search(/\S/u);
    let from = 0,
      // Where the part begins with the title of an annex that runs on over the name of an article: "ANEXO I REGLAMENTACIÓN DEL ARTÍCULO 5° DE LA LEY N° 100".
      running: number | undefined;
    const goTo = (at: number, isLast: boolean): void => {
      before = text.slice(from, at);
      own = titlesOf(before, { block, at: from }, above, isLast);
      if (own.annex || running === undefined) running = own.annex && from;
      else own = { ...own, annex: titlesOf(text.slice(running, at), { block, at: running }, above, isLast).annex };
    };
    for (const { index } of text.matchAll(ARTICLE)) {
      const at = index > start ? index : 0;
      if (at) goTo(at, false);
      const { titles, annex, plain } = own,
        isNamed = at > 0 && (isQuoted(at) || CITING.test(before.slice(-200))),
        written = isNamed ? null : writtenAs(text.slice(index, index + 300), at > 0),
        // A sentence that names an article ends with "ARTÍCULO 2°." as well.
        isHeading = written !== null && (/^\.[-–—]$/u.test(written.mark ?? "") || (style === `${written.word}${written.mark}` && !style.endsWith("."))),
        isTitled = annex !== undefined && (annex.stands !== "within" || (isHeading && !annex.hasName && !annex.isCited));
      if (written && (written.isFull || !at || !NAMED_IF_GLUED.test(before.slice(-200)))) {
        // "…de la Resolución N° 12 CAPÍTULO III. CAPÍTULO I OBJETO": what stands before a plain title belongs to the sentence.
        const first = titles.findIndex((title) => isPlain(title) || title.isAnnex),
          chapters = first < 0 ? [] : titles.slice(first).filter(({ isAnnex }) => !isAnnex),
          isBelow = (chapters.length > 0 && (isPlain(titles[first]!) || chapters.some(isPlain))) || (annex?.hasName && isPlain(annex) && /\s$/u.test(before));
        const behind = isBelow ? "sentence" : behindWhat(at ? text.slice(Math.max(0, at - 200), at) : before, isTitled || annex?.hasName === false);
        if ((!at || behind === "sentence") && written.word !== "第") style = `${written.word}${written.mark}`;
        heads.push({
          block,
          at,
          ...written,
          behind,
          isHeading,
          chapters,
          annexes: [isTitled ? annex : undefined, plain, likely, annex, within].filter((title) => title !== undefined),
          isTitled,
        });
      }
      likely = plain ?? likely;
      if (!annex || annex.block !== block || index - annex.at > TITLE_LENGTH || (written && (written.isFull || written.number === 1))) running = undefined;
      from = index;
    }
    goTo(text.length, true);
    if (own.annex?.stands === "within") within = own.annex;
    likely = (own.annex?.stands === "within" ? undefined : own.annex) ?? own.plain ?? likely;
  }
  return heads;
}

/** Whether the next one is the new text of an article of another law that has the same number, behind the article that brings it in. */
const isTwice = (head: Head, next: Head) => head.isFull && next.isFull && head.word === next.word;
/** Whether an article can begin at a place in a line when `last` is the one before it and `next` the one after it. */
function goesOn(head: Head, last: Head | undefined, next: Head | undefined): boolean {
  if (last && !isAfter(head, last)) return false;
  const steps = head.number - (last?.number ?? 0),
    ahead = next ? next.number - head.number : Number.POSITIVE_INFINITY,
    // "ARTÍCULO 1°.-" is followed by "Art. 2°.-" in many laws; between two that begin otherwise it names an article of another law.
    isAlike = !last || last.number === 1 || last.word === head.word || next?.word === head.word;
  if (!isAlike) return false;
  if (head.behind === "sentence" || (head.behind === "colon" && !last))
    return steps <= 1 || (last !== undefined && steps <= LEFT_OUT && (head.isFull || ahead === 1)) || (head.isFull && ahead <= LEFT_OUT);
  // The full stop before it can be missing, and right before the first one stands the name of the law.
  return steps <= 1 && ((head.behind === "word" && head.isFull) || (head.behind !== null && (last ? head.isFull && ahead === 1 : ahead <= LEFT_OUT)));
}
/**
 * Whether the articles of an annex begin with one whose number does not go on from the last: those behind it go on from
 * it, and not from the last one. Where they can go on from both, as behind a law of one article, or where none follows,
 * the title must be more than words in a sentence, or the article be written as only the beginning of one is.
 */
function beginsAnew(head: Head, last: Head, title: Title, behind: readonly Head[]): boolean {
  const isOwn = (one: Head | undefined) => one !== undefined && one.number > head.number && one.number <= head.number + LEFT_OUT && !isAfter(one, last),
    [next] = behind,
    steps = next ? next.number - head.number : 0;
  if (head.at && head.behind === null) return false;
  // One number can have been misread.
  if (isOwn(next) || (isOwn(behind[1]) && isOwn(behind[2]))) {
    if (head.number > 1) return isPlain(title) && head.isFull && steps === 1;
    // "附件1第一条…" and "第二条…" of the same annex can be named one behind the other.
    return isPlain(title) || !behind.slice(1, 3).some((one, k) => one.number === last.number + 1 && one.number !== behind[k]!.number + 1);
  }
  if (head.number > 1 || (next && steps <= 0)) return false;
  if (next && isAfter(next, last) && last.number > 1) return title.stands === "apart" && !head.at && steps <= 2;
  // "附件：某某办法 第一条企业应当…": right behind the name of an annex, the title of a chapter or a bracket the first article needs no space.
  const isWritten =
    !head.at ||
    head.isFull ||
    head.chapters.length > 0 ||
    title.block < head.block ||
    (head.isTitled && (title.hasName || (head.behind === "mark" && isPlain(title))));
  return isWritten && (title.stands !== "within" || (head.isHeading && !title.isCited)) && steps <= LEFT_OUT;
}

/**
 * The paragraphs of a text with every article at the beginning of one, and so the titles above it. `astray` are those
 * that begin with a number the text does not plainly go on to: it was misread, or is that of an article of another law.
 */
export function byArticles(blocks: readonly LayoutBlock[]): LayoutBlock[] {
  const heads = headsOf(blocks),
    // Where the paragraphs are parted, and whether what begins there is astray.
    parts = blocks.map(() => new Map([[0, false]]));
  const part = ({ block, at }: Place, astray = false): void => {
    if (!parts[block]!.has(at) && blocks[block]!.text.slice(0, at).trim()) parts[block]!.set(at, astray);
  };
  /** Parts a paragraph before the title of an annex, and behind its number where it would not be known as one with the number of its first article. */
  const partAnnex = (title: Title, head: Head): void => {
    part(title);
    const end = [...head.chapters, head].find((one) => one.block === title.block && one.at > title.at),
      line = blocks[title.block]!.text.slice(title.at, end?.at),
      word = ANNEX_LINE.exec(line);
    if (word && !beginsAnnex(line, head.number) && line.slice(word[0].length).trim()) part({ block: title.block, at: title.at + word[0].length });
  };
  let last: Head | undefined;
  for (const [n, head] of heads.entries()) {
    const behind = heads.slice(n + 1, n + 1 + AHEAD),
      isParted = (one: Head) => one.annexes.some((title) => isBehind(title, head)),
      isShown = (one: Head) => !one.at || one.behind === "sentence" || one.isTitled,
      annex = last && head.annexes.find((title) => isBehind(title, last!)),
      // The articles behind it that count with it if an annex begins here; below a plain title also one whose full stop before it is missing.
      own = behind.filter((one) => isShown(one) || (annex && isPlain(annex) && one.isFull && one.behind !== null)),
      other = own.findIndex((one) => one.number === 1 && isParted(one)),
      isAnnexed = last !== undefined && annex !== undefined && !isAfter(head, last) && beginsAnew(head, last, annex, other < 0 ? own : own.slice(0, other)),
      before = isAnnexed ? undefined : last,
      // The articles behind this place, as far as they are plain, and the one the text goes on with.
      plain = behind.filter(isShown),
      isOver = (one: Head) => one.number === 1 || (before !== undefined && isParted(one) && !isAfter(one, before)),
      ahead = plain.find((one) => isOver(one) || !before || isAfter(one, before)),
      next = ahead && !isOver(ahead) ? ahead : undefined,
      steps = head.number - (before?.number ?? 0),
      // The numbers come back to one before this. Of two with the same number this is left if it skips some, or if the other one stands more plainly.
      isPlainer = (one: Head) => (head.behind === "sentence" ? !one.at && !isTwice(head, one) : !one.at || one === plain[0]),
      isLeft =
        next !== undefined &&
        !isAfter(next, head) &&
        (isAfter(head, next) || steps > 1 || (head.at > 0 && next.behind !== "colon" && !isParted(next) && isPlainer(next))),
      // A second law counts from 1 again: then the next one does not go on from the last before it.
      isAnew = head.number === 1 && plain[0] !== undefined && plain[0].number <= 3 && !isParted(plain[0]) && !(before && isAfter(plain[0], before)),
      // Nothing is known against the first number of a text: what was read can be a part of it.
      isSure = isAnew || !before || steps <= 1 || (next !== undefined && (steps <= LEFT_OUT || next.number - head.number <= LEFT_OUT)),
      begins = isAnnexed || (!isLeft && (head.at ? goesOn(head, before, next) : isAnew || !before || isAfter(head, before)));
    if (!head.at && (!begins || !isSure)) parts[head.block]!.set(0, true);
    if (!begins) continue;
    last = head;
    for (const title of head.chapters) part(title);
    if (head.at) part(head, !isSure);
    if (isAnnexed) partAnnex(annex, head);
  }
  return blocks.flatMap((block, k) =>
    [...parts[k]!]
      .sort(([one], [two]) => one - two)
      .map(([at, astray], n, all) => ({
        ...block,
        ...(all.length > 1 ? { text: block.text.slice(at, all[n + 1]?.[0]).trim() } : {}),
        ...(astray ? { astray } : {}),
      })),
  );
}
