/**
 * The parts of a document that words speak of (TASK-1064), so that “第5条a项” can be held against “el inciso a) del
 * artículo 5°” and “附件三” against “el Anexo II”. Pure. Only the kind of part and its number or letter count; “Título” is
 * put into Chinese in more than one way, so all that is above an article is one kind.
 */
import { chineseNumber, romanNumber } from "./provisions.ts";
import { foldKeepingPositions } from "./written-dates.ts";

type Kind = "article" | "annex" | "above" | "below";
type Part = `${Kind}:${string}`;

const ORDINALS = ["primer", "segund", "tercer", "cuart", "quint", "sext", "septim", "octav", "noven", "decim"],
  AGAIN: Record<string, string> = { bis: "2", ter: "3", quater: "4", quinquies: "5", sexies: "6", septies: "7", octies: "8" };
/** “5”, “五”, “ii”, “segundo” as one number; a letter stays one. */
function numberOf(written: string, letters = false): string {
  const word = written.trim(),
    ordinal = ORDINALS.findIndex((stem) => word.startsWith(stem));
  if (ordinal >= 0) return String(ordinal + 1);
  return String(chineseNumber(word) ?? (letters && word.length === 1 ? null : romanNumber(word.toUpperCase())) ?? word);
}

const HAN_NUMBER = "[〇零一二两三四五六七八九十百]+",
  ONE = String.raw`(?:\d+(?:\.\d+)*|${HAN_NUMBER}|[ivxlc]+\b)`,
  UP_TO = String.raw`\s*(?:、|,|和|及|与|至|到|[-—–~])\s*`,
  /** 款, 项 and what else is smaller than an article is `below`. */
  UNITS: Readonly<Record<string, Kind>> = { 条: "article", 编: "above", 篇: "above", 章: "above", 节: "above", 部分: "above", 标题: "above" };
/** 第五条, 第5、8条, 第十条之二, 第IV章, 第二款, 第a项. */
const CHINESE = new RegExp(
    String.raw`第\s*(${ONE}(?:${UP_TO}${ONE})*|[a-z])\s*(编|篇|章|节|部分|标题|条|款|项|点|段|目)(?:\s*(?:之\s*(${HAN_NUMBER}|\d+)|(${Object.keys(AGAIN).join("|")})\b))?`,
    "gu",
  ),
  /** a项, a、b项, （二）, （三）项 */
  ITEM = new RegExp(
    String.raw`(?<![a-z])((?:[a-z]|[ivx]{2,5})(?:${UP_TO}(?:[a-z]|[ivx]{2,5}))*)\s*[)]?\s*[项款点目]|[(]\s*(${HAN_NUMBER}|\d{1,2}|[a-z])\s*[)]`,
    "gu",
  ),
  ANNEX = new RegExp(String.raw`(?:附件|附表|附录)\s*(${ONE})?`, "gu");

/** “a) y b)”, “5° a 9°”; “a)” is a letter and joins nothing. */
const AND = String.raw`\s*(?:,|;|\b(?:y|e|o|al?|hasta)\b(?!\s*["”]?\s*\))|[-–—])\s*(?:(?:el|los|las?)\s+)?`,
  list = (one: string) => `(${one}(?:${AND}${one})*)`;
const NUMBERED = String.raw`\d+\s*[°º]?(?:\s*(?:${Object.keys(AGAIN).join("|")})\b)?`,
  RANK = `(?:${ORDINALS.join("|")})[oa]?`,
  RANKED = String.raw`(?:[ivxlc]+|\d+|${RANK})\b`,
  LETTERED = String.raw`["“]?(?:[a-zñ]|[ivx]+|\d+(?:\.\d+)*)\b["”]?\s*[).°º]?`;
const SPANISH: [RegExp, Kind][] = [
  [new RegExp(String.raw`\b(?:articulos?|arts?\.?)\s+${list(NUMBERED)}`, "gu"), "article"],
  [new RegExp(String.raw`\b(?:sub)?anexos?\b(?:\s+(?:n[°º.]*\s*)?${list(String.raw`(?:[ivxlc]+|\d+)\b`)})?`, "gu"), "annex"],
  [new RegExp(String.raw`\b(?:titulos?|capitulos?|seccion(?:es)?|parte|libros?)\s+${list(RANKED)}`, "gu"), "above"],
  [new RegExp(String.raw`\b(?:incisos?|incs?\.?|apartados?|puntos?|numeral(?:es)?|parrafos?|literal(?:es)?)\s+${list(LETTERED)}`, "gu"), "below"],
  [new RegExp(String.raw`\b(${RANK})\s+parrafos?\b`, "gu"), "below"],
];

/** Every part that words name, whichever of the two languages they are in. */
function partsSpoken(text: string): Set<Part> {
  const folded = foldKeepingPositions(text.replace(/[“”]/gu, '"').replace(/[ºª]/gu, "°").normalize("NFKC")),
    out = new Set<Part>();
  for (const [, numbers, unit, again, latin] of folded.matchAll(CHINESE))
    for (const one of numbers!.split(new RegExp(UP_TO, "u"))) {
      const kind = UNITS[unit!] ?? "below",
        more = again ? numberOf(again) : latin && AGAIN[latin];
      out.add(`${kind}:${numberOf(one, kind === "below")}${more ? `/${more}` : ""}`);
    }
  for (const [, letters, bracket] of folded.matchAll(ITEM))
    for (const one of (letters ?? bracket)!.split(new RegExp(UP_TO, "u"))) out.add(`below:${numberOf(one, true)}`);
  for (const [, number] of folded.matchAll(ANNEX)) out.add(`annex:${number ? numberOf(number) : ""}`);
  for (const [pattern, kind] of SPANISH)
    for (const [, numbers] of folded.matchAll(pattern)) {
      if (!numbers) {
        if (kind === "annex") out.add("annex:");
        continue;
      }
      for (const one of numbers.trim().length > 1 ? numbers.split(new RegExp(AND, "u")) : [numbers]) {
        const [, value, again] = one.match(new RegExp(String.raw`^\W*([\wñ.]+?)\W*(?:\b(${Object.keys(AGAIN).join("|")}))?\W*$`, "u")) ?? [];
        if (value) out.add(`${kind}:${numberOf(value.replace(/\.$/u, ""), kind === "below")}${again ? `/${AGAIN[again]}` : ""}`);
      }
    }
  return out;
}

const AGAINST = `(?:${Object.keys(AGAIN).join("|")})`,
  /** One part after another, and nothing between them but what joins them: “第八条、第十条第二款”, “los artículos 5°, 8° y 10 bis del Anexo I”. */
  ZH_RUN = new RegExp(
    String.raw`^\s*(?:[(][^()]{1,20}[)])?\s*(?:中的?|的)?\s*((?:(?:第\s*(?:${ONE}(?:${UP_TO}${ONE})*|[a-z])\s*(?:编|篇|章|节|部分|标题|条|款|项|点|段|目)(?:\s*之\s*${ONE})?|[(]\s*${ONE}\s*[)]\s*项?|(?:附件|附表|附录)\s*(?:${ONE})?)\s*(?:[、,和及与或至到]|以及|[-—–~])?\s*)+)`,
    "u",
  ),
  ES_PART = String.raw`(?:articulos?|arts?\b\.?|incisos?|incs?\b\.?|apartados?|puntos?|numeral(?:es)?|parrafos?|literal(?:es)?|(?:sub)?anexos?|titulos?|capitulos?|seccion(?:es)?)\b`,
  ES_VALUE = String.raw`(?:\d+(?:\.\d+)*\b\s*[°º]?(?:\s*${AGAINST}\b)?|n[°º]|[ivxlc]+\b(?!\s*[)])|["“(]*(?:[a-zñ]|[ivx]+)["”]*\s*[)]|${RANK}\b|unic[oa]\b)`,
  ES_RUN = String.raw`(?:(?:${ES_PART}|${ES_VALUE}|(?:el|la|los|las|del?|sus?|en|al?|hasta|y|e|o)\b|[,;–-])\s*)+`,
  /** “la Ley N° 24.585, artículo 5°”, “… en su artículo 5°”; and not “…, el artículo 1° se aplicará”, which begins a sentence on another. */
  ES_BEHIND = new RegExp(String.raw`^(?:\s*[,(]?\s*(?:en\s+)?sus?\s+|\s*[,(]\s*)(?=${ES_PART})(${ES_RUN})`, "u"),
  WHOLE_RUN = new RegExp(`^${ES_RUN}$`, "u"),
  /** “artículos 5° y 6° de la”: the last of the parts is tied to the name itself; and not “artículo 1° y en la”, “artículo 1° y de la”. */
  TIED = /^(?<parts>.*?)[\s,]*\b(?:del|de(?:\s+(?:el|l[ao]s?))?)\s*$/su,
  ENDS_OPEN = /\b(?:y|e|o|en|al?|hasta|del?|el|l[ao]s?|sus?)\s*$/u,
  /** “artículo 2° del Anexo aprobado por la Resolución …” */
  APPROVED = /,?\s*aprobad[oa]s?\s+(?:por|mediante)\s+(?:el|la)\s*$/u;
/** The words, directly behind the name of a document or in Spanish before it, that say which of its parts are meant; empty where none stand there. */
export function partsBeside(before: string, behind: string, chinese: boolean): string {
  const fold = (text: string) => foldKeepingPositions(text.replace(/[ª]/gu, "°"), "NFKD").replace(/n\s?o\b/gu, "n°");
  if (chinese) return foldKeepingPositions(behind, "NFKD").match(ZH_RUN)?.[1] ?? "";
  const words = fold(before).slice(-200).replace(APPROVED, " de ");
  for (const { index } of words.matchAll(new RegExp(String.raw`\b${ES_PART}`, "gu"))) {
    const run = words.slice(index),
      parts = run.match(TIED)?.groups?.parts;
    if (parts && WHOLE_RUN.test(parts) && !ENDS_OPEN.test(parts)) return run;
  }
  // What goes on with “del presente decreto” is a part of that one.
  const own = fold(behind.slice(0, 120)).match(ES_BEHIND)?.[1] ?? "";
  return /\b(?:del?|de\s+la)\s*$/u.test(own) ? "" : own;
}

/** Whether words name every part that a clause of ours does; one that names none by a number or a letter proves nothing. */
export function holdsParts(text: string, clause: string): boolean {
  const ours = [...partsSpoken(clause)],
    there = partsSpoken(text);
  return ours.length > 0 && ours.every((part) => there.has(part) || (part === "annex:" && [...there].some((one) => one.startsWith("annex:"))));
}
