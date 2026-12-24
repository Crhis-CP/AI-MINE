/** Argentine instruments as texts cite them: “el Decreto N° 300 del 5 de junio de 2024”, “RESOL-2021-17-APN-MDP”. Pure. */
import { foldText } from "./instrument-gate.ts";
import { foldKeepingPositions } from "./written-dates.ts";

export type ArCitedKind = "ley" | "decreto" | "dnu" | "resolucion" | "resolucion_conjunta" | "disposicion" | "decision_administrativa";
/** `general`: numbered apart from the resolutions of a ministry, as those of the tax agency are. */
export type ArCited = { kind: ArCitedKind; number: string; year: string | null; general?: true };

const KIND: Record<string, ArCitedKind> = {
  ley: "ley",
  decreto: "decreto",
  "decreto de necesidad y urgencia": "dnu",
  resolucion: "resolucion",
  "resolucion conjunta": "resolucion_conjunta",
  disposicion: "disposicion",
  "decision administrativa": "decision_administrativa",
};
const LABEL: Record<ArCitedKind, string> = {
  ley: "Ley",
  decreto: "Decreto",
  dnu: "Decreto de Necesidad y Urgencia",
  resolucion: "Resolución",
  resolucion_conjunta: "Resolución Conjunta",
  disposicion: "Disposición",
  decision_administrativa: "Decisión Administrativa",
};
/** A two-digit year as Argentine numbering writes it (“719/26”, “456/97”). */
const fullYear = (year: string | undefined) => (!year ? null : year.length === 4 ? year : Number(year) < 50 ? `20${year}` : `19${year}`);
const singular = (words: string) =>
  words
    .replace(/\s+/g, " ")
    .replace(/^leyes\b/, "ley")
    .replace(/^(resolucion|disposicion|decision)es/, "$1")
    .replace(/generales/, "general")
    .replace(/(decreto|conjunta|administrativa)s\b/g, "$1")
    .replace(/ (?:reglamentarios?|(?:nacional|provincial)(?:es)?)$/, "");

/** Whose it is or what it is about, between the kind and “N°”: “la Resolución de la Secretaría de Minería N° 5/2020”, “Resolución (SM) N° …”. */
const WHOSE = String.raw`(?:\s*[(][^()\d]{1,40}[)]|\s+(?:de\s+la|del|de)(?:\s+(?!(?:ley(?:es)?|decretos?|resolucion(?:es)?|disposicion(?:es)?|decision(?:es)?|que|por|n|nro|articulos?|anexos?)\b)[a-z]+){1,10}|\s+(?!(?:de|del|que|por|en|y|e|o|u|la|el|los|las|con|sin|al|a|n|nro|nros|nos|no)\b)[a-z]{1,8}(?:\.\s?[a-z]{1,8}){0,4}\.?)`;
/** The kind and, right behind it, the number: “la Ley Nacional N° 24.196”. */
export const INSTRUMENTS =
  String.raw`(ley(?:es)?(?:\s+(?:nacional|provincial)(?:es)?)?|decretos?(?:\s+de\s+necesidad\s+y\s+urgencia|\s+reglamentarios?|\s+(?:nacional|provincial)(?:es)?)?|resolucion(?:es)?(?:\s+general(?:es)?)?(?:\s+conjuntas?)?|disposicion(?:es)?|decision(?:es)?\s+administrativas?)` +
  String.raw`(?:\s+(?:n(?:ros?|°|º|os?)?\.?\s*)?|(${WHOSE})\s*,?\s*n(?:ros?|°|º|os?)?\.?\s*[°º]?\s*)(?=\d)`;
const NUMBER = String.raw`(\d{1,3}(?:\.\d{3})+|\d{1,8})(?!\d)`,
  SLASH_YEAR = String.raw`(?:\s*/\s*(\d{4}|\d{2})\b)`,
  OF_DATE = String.raw`(?:\s*,?\s+(?:del?\s+fecha|del)\s+\d{1,2}\s*[°º]?\s+de\s+[a-z]+\s+(?:del?\s+)?(\d{4})\b)`,
  FILE_CODE = String.raw`(?:\s*\(\s*[a-z]{2,6}-(\d{4})-\d+-[^)]{1,40}\))`,
  /** “Decreto Nº 6501-G/2026”, “Nº 10594-ISPTYV-2023”, as the provinces number. */
  OFFICE_YEAR = String.raw`(?:\s*-\s*[a-z&.]{1,14}\s*[-/]\s*(\d{4}|\d{2})\b)`,
  YEAR = `${SLASH_YEAR}|${OF_DATE}|${FILE_CODE}|${OFFICE_YEAR}`;
/** “815 del 3 de mayo de 2024”, “211/2020”, “61 (RESOL-2022-61-APN-SM#MEC)”; in a list behind the first one only with its year. */
export const FIRST_NUMBER = new RegExp(`${NUMBER}(?:${YEAR})?`, "uy"),
  LISTED_NUMBER = new RegExp(String.raw`\s*(?:[,;]\s*(?:[ye]\s+)?|\b[ye]\s+)(?:n(?:ros?|°|º|os?)?\.?\s*)?${NUMBER}(?:${YEAR})`, "uy");
/** Of laws the number alone will do: “las Leyes Nros. 24.196, 24.224 y 25.243”. */
export const LISTED_LAW = /\s*(?:[,;]\s*(?:[ye]\s+)?|\b[ye]\s+)(?:n(?:ros?|°|º|os?)?\.?\s*)?(\d{1,3}\.\d{3}|\d{4,5})(?!\d|[./]\d)/uy;
const CITED = new RegExp(`${INSTRUMENTS}${NUMBER}(?:${YEAR})?`, "u"),
  /** The code of the electronic file, which gives the kind, the year and the number: “RESOL-2020-44-APN-SM#MDP”. */
  CODED = /\b(decto|dnu|resol|resog|resfc|disfc|di|decad)-(\d{4})-(\d+)-/u,
  CODES: Record<string, ArCitedKind> = {
    decto: "decreto",
    dnu: "dnu",
    resol: "resolucion",
    resog: "resolucion",
    resfc: "resolucion_conjunta",
    di: "disposicion",
    disfc: "disposicion",
    decad: "decision_administrativa",
  };
/** “la Resolución N° RESOL-2019-828-APN-MSG”, “la DI-2020-7-APN-DNIM#MDP”: named by that code alone. */
export const BY_CODE = new RegExp(
  String.raw`(?:(?:decreto|resolucion|disposicion|decision)(?:es|s)?(?:\s+(?:general|conjunta|administrativa|de\s+necesidad\s+y\s+urgencia)(?:es|s)?)*\s+(?:n(?:ros?|°|º|os?)?\.?\s*)?)?${CODED.source}[a-z\d#&-]*[a-z\d]`,
  "uy",
);

/** The instrument that the words of its kind and a match of one of the numbers above name, and whether the kind stands in the plural. */
export function instrumentOf(kindWords: string, number: RegExpMatchArray): { cited: ArCited; plural: boolean } {
  const words = singular(kindWords),
    kind = KIND[words.replace(" general", "")]!,
    year = fullYear(number[2] ?? number[5]) ?? number[3] ?? number[4] ?? null;
  return {
    cited: {
      kind,
      number: number[1]!.replace(/\./g, ""),
      year: kind === "ley" ? null : year,
      ...(words.includes(" general") ? { general: true } : {}),
    },
    plural: /^(?:leyes|decretos|(?:resolucion|disposicion|decision)es)/u.test(kindWords),
  };
}
export function citationLabel({ kind, number, year, general }: ArCited) {
  const written = kind === "ley" && number.length > 3 ? number.replace(/\B(?=(\d{3})+$)/g, ".") : number;
  return `${general ? LABEL[kind].replace("Resolución", "Resolución General") : LABEL[kind]} N° ${written}${year ? `/${year}` : ""}`;
}
/** Every instrument that a text names by its kind and number or by its code, in the text's order, and where it does so. */
export function instrumentsIn(text: string): { cited: ArCited; from: number; to: number }[] {
  const folded = foldKeepingPositions(text),
    found: { cited: ArCited; from: number; to: number }[] = [];
  const next = (pattern: RegExp, at: number) => {
    pattern.lastIndex = at;
    return pattern.exec(folded);
  };
  for (const kind of folded.matchAll(new RegExp(INSTRUMENTS, "gu"))) {
    const first = next(FIRST_NUMBER, kind.index + kind[0].length);
    if (!first) continue;
    const { cited, plural } = instrumentOf(kind[1]!, first);
    found.push({ cited, from: kind.index, to: first.index + first[0].length });
    for (let to = found.at(-1)!.to; plural; to = found.at(-1)!.to) {
      const more = next(cited.kind === "ley" ? LISTED_LAW : LISTED_NUMBER, to);
      if (!more) break;
      found.push({ cited: instrumentOf(kind[1]!, more).cited, from: more.index, to: more.index + more[0].length });
    }
  }
  for (const code of folded.matchAll(new RegExp(CODED, "gu")))
    if (!found.some(({ from, to }) => code.index >= from && code.index < to))
      found.push({ cited: ofCode(code), from: code.index, to: code.index + code[0].length });
  return found.sort((a, b) => a.from - b.from);
}
export const ofCode = ([, kind, year, number]: RegExpMatchArray): ArCited => ({
  kind: CODES[kind!]!,
  number: String(Number(number)),
  year: year!,
  ...(kind === "resog" ? { general: true } : {}),
});
/** The first instrument a text names, and whether it names it with nothing else beside. */
function citedIn(text: string): (ArCited & { alone: boolean }) | null {
  const folded = foldText(text).trim();
  const m = folded.match(CITED),
    code = m ? null : folded.match(CODED);
  if (m) return { ...instrumentOf(m[1]!, m.slice(2) as RegExpMatchArray).cited, alone: !m[2] && m[0].length === folded.length };
  return code && { ...ofCode(code), alone: !/\s/u.test(folded) };
}
/** Comparison key of a cited or catalogued instrument: kind, digits of the number, and the year when the numbering is per year. */
export function citationKey(text: string): Omit<ArCited, "general"> | null {
  const one = citedIn(text);
  return one && { kind: one.kind, number: one.number, year: one.year };
}
/** “ley 27.742”, “RESOL-2021-17-APN-MDP” as we write them; a citation that says more, such as whose it is, stays as it is. */
export function tidyCitation(text: string): string {
  const one = citedIn(text);
  return one?.alone ? citationLabel(one) : text;
}
