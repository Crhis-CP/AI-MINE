/**
 * 西语文件里的文号是哪个机关的（TASK-1073）。各机关的决议、处置令各排各的号，“Resolución N° 5/2020”光有号认不准，
 * 要看话里写着谁。认不出就说没认出来，不猜。纯函数，不连数据库。
 */
import { bodyNamedFirst } from "@amp/industry/policy-issuers";
import { citationKey, citationLabel, instrumentsIn } from "../core/ar-instruments.ts";
import { sameDocument } from "../core/citations.ts";
import { AS_WRITTEN } from "../core/lifecycle.ts";
import { foldKeepingPositions } from "../core/written-dates.ts";
import type { LawCited } from "./shape.ts";

const HAN = /\p{Script=Han}/u;
const BODY_WORD = String.raw`(?:ministerios?|(?:sub)?secretarias?|direccion|administracion|agencia|ente|comision|consejo|instituto|superintendencia|servicio|autoridad|jefatura|poder|banco|departamento|gobierno|tribunal|unidad|registro|gendarmeria|prefectura|policia|fabricaciones|sindicatura|auditoria|oficina|junta|camara|legislatura|universidad|municipalidad)\b`,
  BODIES = new RegExp(String.raw`\b${BODY_WORD}`, "gu"),
  /** “ex”“entonces”：改了名的机关。 */
  FORMER = String.raw`(?:(?:ex|entonces|actual|citad[ao]|referid[ao]|mencionad[ao])[\s-]+)*`,
  /** 两个机关中间写着 y、逗号的，是一起发的；写着 del 的，后面那个管着前面的。 */
  TOGETHER = new RegExp(String.raw`(?:[,;./–-]|\b[ye])\s*(?:(?:por|del?|el|l[ao]s?)\s+)*${FORMER}$`, "u"),
  UNDER = new RegExp(String.raw`(?:[(]|\bdel?\s+(?:l[ao]s?\s+)?${FORMER})$`, "u");
/**
 * 一段西语里写着的机关，只给表里有的，不给管着它们的：“Secretaría de Minería y Ministerio de …”是两个，
 * “Secretaría de Minería del Ministerio de Economía”只有前面那个。names 表示这段话只有机关名，公报的抬头先印上级，中间什么也不写。
 */
function bodiesIn(text: string, names = false): string[] {
  const folded = foldKeepingPositions(text),
    starts = [...folded.matchAll(BODIES)].map(({ index }) => index),
    pieces = starts.map((from, i) => folded.slice(from, starts[i + 1])),
    isUnder = (piece: string | undefined) => piece !== undefined && UNDER.test(piece) && !TOGETHER.test(piece);
  return pieces.flatMap((piece, i) => {
    const runsOver = names && i + 1 < pieces.length && !TOGETHER.test(piece) && !UNDER.test(piece);
    return runsOver || isUnder(pieces[i - 1]) ? [] : (bodyNamedFirst(piece) ?? []);
  });
}
/** 哪几个机关的，不带国名、省名和上级的部。写的是登它的公报、法规网站，或者只写了政府的，看不出是谁发的。 */
export function bodiesOf(authority: string): ReadonlySet<string> {
  if (/公报|信息系统|政府$/u.test(authority)) return new Set();
  const listed = authority.replace(/（[^）]*）/gu, "").split("、");
  // 有一个不在表里，整串就还是西语：认得出的几个也算，可是对不全，不会认成“准”。
  return new Set([...listed, ...(HAN.test(authority) ? [] : bodiesIn(authority, true))].map((one) => one.replace(/^.*(?:阿根廷|省|部(?!长))(?=.)/u, "")));
}
/** 一段话里的文号，写全了是什么：年份隔着别的字的也读出来（“290-E-JUJ-SMH#MM/2024”“001/JEMAP/2026”），号前面的 0 不算。 */
export const numbersIn = (text: string) =>
  instrumentsIn(text).map(({ cited, from, to }) => {
    const [behind = ""] = text.slice(to).match(text[to - 1] === "-" ? /^[^\s,;()]+/u : /^[-/][^\s,;()]+/u) ?? [];
    const year = cited.kind === "ley" ? null : (cited.year ?? behind.match(/(?<!\d)((?:19|20)\d{2})\D*$/u)?.[1] ?? null);
    return { cited: { ...cited, number: cited.number.replace(/^0+(?=\d)/u, ""), year }, from, to: to + behind.length };
  });

const CODE = String.raw`[(]?\b[a-z]{2,6}-\d{4}-\d+-[^\s()]*[)]?`,
  BY_CODE = /^[a-z]{2,6}-\d{4}-/u;
/** 号的后面、机关的前面还会写的：日期、电子文号、公报、同一串里别的号。 */
const BETWEEN = new RegExp(
    String.raw`^(?:[\s,;)]+|[ye]\s+(?=\d|n)|n(?:ros?|°|º|os?)?\.?\s*(?=\d)|${CODE}|[(]b\.?\s?o\.?[^()]*[)]|\d[\d.]*(?:\s*/\s*\d{2,4})?|(?:del?|de\s+fecha)\s+\d{1,2}\s*[°º]?\s+de\s+[a-z]+\s+(?:del?\s+)?\d{4})*`,
    "u",
  ),
  /** “…, ambas de la …”“…, todas ellas dictadas por la …” */
  ALIKE = /\b(?:(amb[ao]s)|tod[ao]s)\s+(?:ell[ao]s\s+)?/u,
  /** “de la ex …”“, dictada por el …”“del registro de la …”“（…”，后面就是机关。 */
  WHOSE = new RegExp(
    String.raw`^(?:(?:(?:dictad|emitid|emanad|suscript|aprobad|expedid|firmad)[ao]s?\s+)?(?:por\s+(?:l[ao]s?|el)|(?:del\s+registro\s+)?(?:de\s+l[ao]s?|del?))\s+|[(]\s*)${FORMER}`,
    "u",
  ),
  A_BODY = new RegExp(`^${BODY_WORD}`, "u"),
  /** 大写开头的是名字，“AFIP”“S.E.”“Sindicatura General …”；公报、修订后的全文、“Publicada en …”和“ESTA SECRETARÍA”不是别的机关。 */
  NOT_A_NAME = /^(?:b\.?\s?o|t\.?\s?o|est[ae]|boletin|texto|anexo|expediente|publicad[ao]s?|modificad[ao]s?|prorrog[a-z]*)\b/u,
  /** 没当文号读出来的号：“Nros. 5/2020 de la … y 6/2020 de la …”里的后一个；截短的引文，省略号后面第一个。 */
  LOOSE = /(?<=(…\s*,?\s*(?:[ye]\s+)?)?)(?<![\d./-])(\d[\d.]*)(?:\s*\/\s*(\d{4}|\d{2}))?(?![\d/])/gu,
  KIND_WORDS = /^(?:resolucion|disposicion)(?:es)?(?:\s+general(?:es)?)?(?:\s+conjuntas?)?\s*/u,
  /** 话里提到的机关，不管写在哪里；“esta Secretaría”是它自己，“Registro de …”多半是一项制度。 */
  MENTIONED = new RegExp(String.raw`(?<!\best[ae]\s+)\b(?!registro)${BODY_WORD}|${CODE}`, "u"),
  OURSELVES = new RegExp(String.raw`\best[ae]\s+${BODY_WORD}`, "u"),
  /** “la citada Resolución N° 5/2020”，是谁的写在前面，这句话里看不到。 */
  SAID_BEFORE = /\b(?:pre|ante)?(?:citad|mencionad|referid|aludid|dich)[ao]s?\s+(?:resolucion|disposicion)/u,
  /** “artículo 3° del Reglamento de la Comisión …, aprobado por la Resolución …”，规定的名字里也写着“委员会”。 */
  LAID_DOWN = /[^.;\d]*\b(?:aprobad|establecid|cread)[ao]s?\s+(?:por|mediante)\b/gu,
  IN_QUOTES = /[“"«][^“”"«»]*[”"»]/gu,
  /** 冒号、没写完的引号后面是新写的条文，“ARTÍCULO 2°.-”后面是下一条，说的都不是这个号。 */
  ANOTHER_PART = /[:“"«]|\barticulo\s+\d+\s*[°º]?\s*\.?\s*[-–—]/u;
/** 写着机关，没认出是哪个，或者看不出是不是说这一份的。 */
const UNREAD: ReadonlySet<string> = new Set();
const agree = (told: readonly (ReadonlySet<string> | null)[]) => new Set(told.map((bodies) => bodies && [...bodies].sort().join())).size === 1;
/**
 * 引文里的这个号是哪个机关的，联合决议是哪几个。整句话没提哪个机关，或者写的是“本机关”，是 null：说的是它自己发过的。
 * 认不出的是空的。isUnfinished 表示程序没读懂这句话后面写的是什么，引文停在了那里；others 是同一份文件说的别的话。
 */
export function issuersOf({ quote, citation, clause }: LawCited, isUnfinished: boolean, others: readonly LawCited[]): ReadonlySet<string> | null {
  const text = foldKeepingPositions(quote ?? "").replace(IN_QUOTES, (words) => " ".repeat(words.length)),
    key = citationKey(citation),
    read = numbersIn(text).map((one) => ({ ...one, isOurs: sameDocument(citationLabel(one.cited), citation), isCut: false }));
  if (!key) return UNREAD;
  const loose = [...text.matchAll(LOOSE)].flatMap(({ 0: words, index: from, 1: gap, 2: written, 3: year }) => {
    if (!(gap || year) || read.some((one) => one.from <= from && from < one.to)) return [];
    const number = String(Number(written!.replace(/\./gu, ""))),
      isOurs = number === String(Number(key.number)) && (!year || !key.year || key.year.endsWith(year));
    return [{ cited: { ...key, number, year: year ?? null }, from, to: from + words.length, isOurs, isCut: !!gap }];
  });
  const all = [...read, ...loose].sort((a, b) => a.from - b.from),
    cut = all.find(({ isOurs, isCut }) => isOurs && isCut),
    at = (cut ?? all.find(({ isOurs }) => isOurs))?.to;
  if (at === undefined) return UNREAD;
  const end = text.slice(at).search(ANOTHER_PART),
    said = end < 0 ? text : text.slice(0, at + end),
    numbers = all.filter(({ to }) => to <= said.length);

  const skip = (from: number) => from + said.slice(from).match(BETWEEN)![0].length;
  const bodyAt = (start: number): ReadonlySet<string> | null => {
    const whose = said.slice(start).match(WHOSE);
    if (!whose) return null;
    const from = start + whose[0].length,
      name = said.slice(from),
      first = bodyNamedFirst(name);
    if (!first) return A_BODY.test(name) || (/^\p{Lu}/u.test(quote!.slice(from)) && !NOT_A_NAME.test(name)) ? UNREAD : null;
    // “de la Secretaría de Energía y la Secretaría de Minería”，到下一份文件的号为止。
    const beside = key.kind === "resolucion_conjunta" ? bodiesIn(said.slice(from, numbers.find((next) => next.from > from)?.from)) : [];
    return new Set([first, ...beside].flatMap((one) => [...bodiesOf(one)]));
  };
  /**
   * 写在号后面的。“ambas de la …”管最近的两份，“todas de la …”管同一种类的；中间还有别的，看不出管到哪里。
   * “第5号和第6、7、8号，todas …”，最后那一串自己就够三份，管不管前面的也看不出。
   */
  const after = (from: number): ReadonlySet<string> | null => {
    const beside = bodyAt(skip(from)),
      alike = said.slice(from).match(ALIKE);
    if (beside || !alike) return beside;
    const between = numbers.filter((one) => one.from >= from && one.to <= from + alike.index! && !one.isOurs),
      last = between.slice(between.findLastIndex((one) => KIND_WORDS.test(said.slice(one.from, one.to)))),
      many = (some: typeof between) => new Set(some.map(({ cited }) => citationLabel(cited))).size,
      isClear = alike[1] ? many(between) < 2 : many(last) < 3 && between.every(({ cited }) => cited.kind === key.kind),
      bodies = bodyAt(skip(from + alike.index! + alike[0].length));
    return bodies && (isClear ? bodies : UNREAD);
  };
  /** 写在号前面的：“Resolución de la Secretaría de Energía N° 5/2020”“Resolución SE N° 5/2020”，一串号里后面几个也是。 */
  const before = (i: number): ReadonlySet<string> | null => {
    const { from, to } = numbers[i]!,
      words = said.slice(from, to),
      kind = words.match(KIND_WORDS)?.[0].length ?? 0;
    if (!kind) {
      const shared = i > 0 && skip(numbers[i - 1]!.to) >= from ? before(i - 1) : null,
        rest = said.slice(skip(to));
      // “Resoluciones de la A Nros. 4/2020 y 5/2020 de la B”，后面又写了一个，或者正好截在那里。
      const behind = rest.length < 60 && rest.endsWith("…") ? UNREAD : (bodyAt(skip(to)) ?? shared);
      return shared && !agree([shared, behind]) ? UNREAD : shared;
    }
    return words.slice(kind).replace(/(?:\bn(?:ros?|°|º|os?)?\.?\s*[°º]?\s*)?\d.*$/u, "") ? (bodyAt(from + kind) ?? UNREAD) : null;
  };

  const beside = numbers.map((one, i) => ({ ...one, isCode: BY_CODE.test(said.slice(one.from)), bodies: before(i) ?? after(one.to) })),
    ours = beside.filter(({ isOurs }) => isOurs),
    named = ours.filter(({ isCode }) => !isCode);
  // 号后面括号里的电子文号跟着号走；同一个号写了几处，几处都一样才算。
  const told = (named.length ? named : ours).map(({ bodies }) => bodies);
  if (told.some((bodies) => bodies !== null)) return agree(told) ? told[0]! : UNREAD;
  // 只动了几条的，条文多了号离得远，中间省掉的是条文；整份的，省掉的那一段里可能写着机关。
  const isWhole = clause === null || clause === AS_WRITTEN,
    rest = isWhole ? said : said.replace(LAID_DOWN, (words) => (bodiesIn(words).length ? words : " ")),
    isMentioned = MENTIONED.test(rest) || beside.some(({ bodies }) => bodies !== null);
  // 引文停在半句：“…；b)”。整句大写的，程序读不出号后面的机关名，整份废止的它自己会标“范围见原文”，只动几条的不会。
  const isCutShort =
    isUnfinished ||
    !!cut ||
    /…$|[;:,]\s*[a-z\d]{1,2}[)]$/u.test(said) ||
    (isWhole ? said.slice(0, at).includes("…") || /^[:“"«]/u.test(text.slice(said.length)) : !/\p{Ll}/u.test(quote!));
  if (isMentioned || isCutShort) return UNREAD;
  if (OURSELVES.test(rest)) return null;
  // 这句话没写，同一份文件的别处写了：同一个号，说的就是那一份。
  const elsewhere = others.flatMap((one) =>
    one.quote !== quote && one.citation.includes(key.number) && sameDocument(one.citation, citation) ? (issuersOf(one, false, []) ?? []) : [],
  );
  if (elsewhere.length) return agree(elsewhere) ? elsewhere[0]! : UNREAD;
  return SAID_BEFORE.test(rest) ? UNREAD : null;
}
