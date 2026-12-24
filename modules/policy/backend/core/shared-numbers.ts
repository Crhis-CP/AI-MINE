/**
 * Whether an Argentine text names two documents of one number, each of another body (TASK-1064). Pure. Every ministry and
 * every secretariat counts its resolutions from one: the name of the one, or whose it is, may be told of the other.
 */
import { citationKey } from "./ar-instruments.ts";
import { type Mention, mentionsIn, sameDocument } from "./citations.ts";

const HAN = /\p{Script=Han}/u;
/** The name of a body as official texts write it, in capitals or with a capital each: “SECRETARÍA DE ENERGÍA”, “Ministerio de Economía”, “AFIP”, “S.E.”. */
const CAPITALS = String.raw`(?:(?:\p{Lu}\.){2,}|\p{Lu}[\p{Lu}\p{Ll}&]+)`,
  BODY = String.raw`(?<body>${CAPITALS}(?:\s+(?:(?:del?|DEL?|l[ao]s?|L[AO]S?|el|EL|y|Y|e|E)\s+)*${CAPITALS})*)(?![\p{L}&]*-\d)`,
  OF_THE = String.raw`(?:(?:dictad|emitid|aprobad|expedid)[oa]s?\s+por\s+(?:l[ao]s?|el)|de\s+l[ao]s?|del?|DE\s+LA|DEL)`,
  THE_FORMER = String.raw`(?:(?:entonces|ex-?|citad[oa]|mencionad[oa]|referid[oa]|actual|otrora|antigu[oa])\s*)*`,
  ITS_KIND = /^\p{L}+(?:\s+(?:general(?:es)?|conjuntas?|delegadas?|administrativas?|nacional(?:es)?|provincial(?:es)?|reglamentarios?)\b)*/iu,
  /** Between the kind and the number: “Resolución SE N° 5/2020”, “Resolución de la Secretaría de Energía N° 5/2020”. */
  BEFORE = new RegExp(String.raw`^\s*[(]?\s*(?:${OF_THE}\s+)?${BODY}[)]?\s*,?\s*[Nn]`, "u"),
  /** Behind it and its date: “(SECRETARÍA DE ENERGÍA)”, “, dictada por la entonces SECRETARÍA DE ENERGÍA”, “de esta SECRETARÍA”. */
  BEHIND = new RegExp(
    String.raw`^(?:\s*,?\s*del?\s+(?:fecha\s+)?\d{1,2}\s*[°º]?\s+de\s+\p{L}+\s+(?:del?\s+)?\d{4})?(?:\s*[(]\s*|\s*,?\s*${OF_THE}\s+)(?:(?<own>est[ea])\s+)?${THE_FORMER}${BODY}`,
    "u",
  ),
  /** “RESOL-2020-5-APN-SE#MDP”, as the citation or in brackets behind it. */
  CODE = /(?:RES|DI|DEC|DNU)[A-Z]{0,3}-\d{4}-(?<number>\d+)-(?:E-)?(?:APN-)?(?<body>[A-Z&]{1,14})/u,
  CODE_BESIDE = new RegExp(String.raw`^\s*[(]\s*${CODE.source}[^)]{0,40}[)]`, "u"),
  /** “la Resolución N° 5/2020 y su modificatoria, ambas del MINISTERIO DE ENERGÍA”. */
  ALL_OF_IT = new RegExp(String.raw`^[^.;:\n]{0,160}?\b(?:amb|tod)[ao]s\s+${OF_THE}\s+${THE_FORMER}${BODY}`, "u"),
  /** In what an act lays down, one that says nothing of whose it is, is of the body that speaks. */
  LAYS_DOWN = /^\s*ART(?:[ÍI]CULO|\.)\s*1\s*[°º]?\s*[.:–—-]/imu,
  /** The name of no body, or of whichever has the task. */
  NOBODY = /^(?:autoridad (?:aplicacion|minera)|titulo|capitulo|anexo|articulo|registro|regimen|reglamento|programa|codigo|boletin)\b.*/u;

const wordsOf = (body: string) =>
  body
    .normalize("NFKD")
    .replace(/[^\p{L}\s]/gu, "")
    .toLowerCase()
    .replace(/(?<!\p{L})(?:del?|l[ao]s?|el|y|e)(?!\p{L})/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(NOBODY, "");
/**
 * “MEC” is the Ministerio de Economía, and “ENARGAS” the Ente Nacional Regulador del Gas: letters of each word from the
 * first one on, always with that word's first. A word left over is of the ministry above it, but not the second one.
 */
function standsFor(letters: string, words: readonly string[], used = 0): boolean {
  if (!letters) return used > 1 || !words.length;
  const [word, ...rest] = words;
  if (word?.[0] !== letters[0]) return false;
  let at = 0;
  for (const sign of word!) {
    if (sign !== letters[at]) continue;
    at++;
    if (standsFor(letters.slice(at), rest, used + 1)) return true;
  }
  return false;
}
/** “SM” is the Secretaría de Minería, and so is the “SECRETARÍA DE MINERÍA del MINISTERIO DE ECONOMÍA”; `joint`: it may be any one of several. */
function sameBody(a: string, b: string, joint: boolean): boolean {
  const [short, long] = a.length < b.length ? [a, b] : [b, a],
    words = long.split(" "),
    from = joint ? words.map((_, at) => words.slice(at)) : [words];
  if (from.some((some) => `${some.join(" ")} `.startsWith(`${short} `))) return true;
  if (short.includes(" ")) return false;
  if (words.length === 1) return long.startsWith(short);
  // “MTEYSS” has a letter of the “y” too.
  return [short, short.replaceAll("y", "")].some((letters) => from.some((some) => standsFor(letters, some)));
}

/** `authority`: the body that speaks, in the words of its country. */
export function sharedNumbers(text: string, authority: string | null): (citation: string) => boolean {
  const own = authority && !HAN.test(authority) ? wordsOf(authority) : "",
    laysDown = text.search(LAYS_DOWN);
  let mentions: Mention[] | null = null;
  return (citation) => {
    const key = citationKey(citation);
    if (!key || HAN.test(citation)) return false;
    // Laws and decrees are numbered once for a province or the nation, and the name alone may follow: “Ley N° 24.196 de Inversiones Mineras”.
    const byBody = key.kind === "resolucion" || key.kind === "resolucion_conjunta" || key.kind === "disposicion";
    const whose = ({ from, to }: Mention): string => {
      const rest = text.slice(to, to + 240),
        behind = rest.replace(CODE_BESIDE, "").match(BEHIND)?.groups,
        coded = text.slice(from, to + 60).match(CODE)?.groups;
      if (behind?.own) {
        const named = wordsOf(behind.body!);
        return named.includes(" ") ? named : own || `esta ${named}`;
      }
      const code = coded && Number(coded.number) === Number(key.number) ? coded.body : null,
        body = text.slice(from, to).replace(ITS_KIND, "").match(BEFORE)?.groups?.body ?? behind?.body ?? code ?? rest.match(ALL_OF_IT)?.groups?.body,
        words = wordsOf(body ?? "");
      if (words) return byBody || /^(?:provincia|nacional)/u.test(words) ? words : "";
      return byBody && laysDown >= 0 && from > laysDown ? own : "";
    };
    mentions ??= mentionsIn(text);
    const bodies = mentions.flatMap((one) => (sameDocument(one.citation, citation) ? whose(one) || [] : []));
    return bodies.some((one) => bodies.some((other) => !sameBody(one, other, key.kind === "resolucion_conjunta")));
  };
}
