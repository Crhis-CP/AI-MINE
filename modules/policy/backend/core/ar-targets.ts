/**
 * Which instruments an Argentine text amends and which it ends (TASK-0576, TASK-1064). Pure. Read from left to right like
 * a sentence of a small language: the command, the parts, the instrument, what else is said of it, and the end. What it
 * names besides, whom it rests on or what it only mentions, is none of its targets; “all of it is repealed” is told only
 * where every word up to the end is understood and nothing further on in the article takes any of it back.
 */
import { BY_CODE, citationLabel, FIRST_NUMBER, INSTRUMENTS, instrumentOf, instrumentsIn, LISTED_LAW, LISTED_NUMBER, ofCode } from "./ar-instruments.ts";
import { ITSELF, original, readingOf, type Sentence } from "./ar-sentences.ts";
import { AS_WRITTEN, type CitedTarget, clip, SOME_ARTICLES } from "./lifecycle.ts";
import { annexLabel, articleName } from "./places.ts";
import { writtenDates } from "./written-dates.ts";

const sticky = (pattern: string) => new RegExp(pattern, "uy");

/** “Suprímese el Título II de la Resolución …” leaves a changed resolution; only of what ends as such is it said that it is repealed. */
const CHANGES = `(?:modifi(?:ca|que)|rectifi(?:ca|que)|sustitu(?:ye|ya)|incorpor[ae]|agreg(?:a|ue)|reempla(?:za|ce)|suprim[ea]|elimin[ae]|intercal[ae])n?se`,
  ENDS = String.raw`(?:(?:derog(?:a|ue)|abrog(?:a|ue)|revo(?:ca|que)|anul[ae])n?se|dej[ae]n?se\s+sin\s+efecto|quedan?\s+(?:derogad[oa]s?|abrogad[oa]s?|sin\s+efecto))`,
  /** The tax agency writes “ARTÍCULO 1°.- Abrogar …”. */
  PLAIN_CHANGES = "(?:modificar|sustituir|reemplazar|incorporar|suprimir|eliminar)",
  PLAIN_ENDS = String.raw`(?:derogar|abrogar|revocar|dejar\s+sin\s+efecto)`;
/** Before the command: a number, a heading of its own, the reason. */
const LEAD = String.raw`(?:(?:[a-z]|\d{1,2}|[ivx]{1,4})\s*[).°º-]+\s*)?(?:(?:derogacion(?:es)?|abrogacion(?:es)?|modificacion(?:es)?|normas?\s+derogadas?|vigencia)\s*[:.–—-]+\s*)?(?:(?:asimismo|en\s+consecuencia|por\s+(?:los|las)\s+(?:motivos|razones|fundamentos)[^,;.]{0,80})\s*,?\s*)?`;
const COMMAND = sticky(String.raw`${LEAD}(?:(?<changes>${CHANGES})|(?<ends>${ENDS}))\b`),
  PLAIN_COMMAND = sticky(String.raw`${LEAD}(?:(?<changes>${PLAIN_CHANGES})|(?<ends>${PLAIN_ENDS}))\b`),
  /** “Apruébase … y derógase …”: only in a sentence that commands from its first word on. */
  COMMANDS = new RegExp(String.raw`^${LEAD}[a-z]+[aei]n?se\b`, "u"),
  FURTHER = new RegExp(String.raw`(?:\s(?:y|e)|,)\s+(?=${CHANGES}\b|${ENDS}\b)`, "gu");

/** Right behind the command: how far, from when on, on what it rests. A time of its own means that it is not done yet. */
const FULLY = sticky(String.raw`\s*,?\s*(?:totalmente|expresamente|en\s+(?:todos\s+sus\s+terminos|su\s+totalidad|todas\s+sus\s+partes))\b\s*,?`),
  PARTLY = sticky(String.raw`\s*,?\s*parcialmente\b\s*,?`),
  FROM_ITS_OWN = sticky(
    String.raw`\s*,?\s*(?:a\s+partir|desde)\s+(?:del?|la)\s+(?:la\s+)?(?:fecha\s+de\s+)?(?:(?:entrada\s+en\s+)?vig(?:encia|or)|publicacion|dictado)\s+(?:del?|de)\s+${ITSELF}\s*,?`,
  ),
  FROM_A_DAY = sticky(String.raw`\s*(?:a\s+partir\s+del?|desde\s+el|con\s+(?:efecto|vigencia)\s+(?:a\s+partir\s+del?|desde\s+el|al))\s+(?:dia\s+)?(?=\d)`),
  ASIDE = sticky(String.raw`\s*,(?:[^,;.]|[.](?=\S)){3,220},`),
  TIMED = /\b(?:a\s+partir|desde|hasta|cuando|una\s+vez|transcurrid|plazo|condicion|siempre)\b/u;

const THE = String.raw`(?:(?:el|la|los|las)\s+)?`,
  BLANK = sticky(String.raw`\s*`),
  /** One article, with “bis” behind it. */
  NUMBER = sticky(String.raw`(\d{1,4})(?:\s*[°ºo]\b|\s*[°º])?(?:\s*(bis|ter|quater|quinquies|sexies|septies|octies)\b)?`),
  UP_TO = sticky(String.raw`\s*,?\s*(?:al?|hasta(?:\s+el)?)\s+(?:el\s+)?(?=\d)`),
  AND_ONE = sticky(String.raw`\s*(?:,\s*(?:[ye]\s+)?|[ye]\s+)(?:(?:el|los)\s+)?(?=\d{1,4}\s*(?:[°ºo]|bis|ter|,|\s))`),
  INCLUSIVE = sticky(String.raw`\s*,?\s*(?:ambos\s+)?inclusive\b\s*,?`);
const ORDINAL = "(?:primer|segund|tercer|cuart|quint|sext|septim|octav|noven|decim|ultim|anteultim|unic)(?:o|a|os|as)?",
  LETTER = String.raw`(?:[(]\s*(?:[a-zñ]|\d{1,2}|[ivx]{1,5})\s*[)]|[a-zñ]\s*[)]|\d{1,2}(?:[.]\d{1,2}){0,3}\s*[°º)]?|[ivx]{1,5}\b[)]?|${ORDINAL}\b)`,
  LETTERS = String.raw`${LETTER}(?:\s*(?:,|\b[ye]\b|\bal?\b)\s*${LETTER})*`,
  A_PIECE = String.raw`${THE}(?:${ORDINAL}\s+(?:y\s+${ORDINAL}\s+)?)?(?:incisos?|incs?[.]?|apartados?|parrafos?|puntos?|numeral(?:es)?|acapites?|renglon(?:es)?|items?)\b`,
  /** “el inciso c) del”, “el inciso a) y los apartados (v) y (viii) del”, “el último párrafo del”: less than an article. */
  LESS = sticky(String.raw`${A_PIECE}\s*(?<which>${LETTERS})?(?<more>(?:\s*(?:,|\b[ye]\b)\s*${A_PIECE}\s*(?:${LETTERS})?){1,6})?\s*,?\s*(?:del?|de\s+los)\s+`),
  ARTICLES = sticky(String.raw`${THE}(?:articulos?|arts?[.]?)\s*(?:n[°º]\s*)?(?=\d)`),
  /** “…, y 4° de la Ley N° 25.429”: the word stands with the first law only. */
  ELIDED = sticky(String.raw`(?:(?:el|los)\s+)?(?=\d{1,4}\s*[°º]?\s*(?:,|[ye]\s|al?\s|del?\s))`),
  ITEM_BEHIND = sticky(String.raw`\s*,\s*inciso\s+([a-zñ])\s*[)]`),
  IN_ANNEX = sticky(String.raw`\s*,?\s*del?\s+(?:(?:capitulo|titulo|seccion)\s+(?:[ivxl]+|\d+)\s+del?\s+)?(?:l\s+)?anexo\b\s*(?:n[°º]\s*)?([ivxl]+\b|\d+)?`),
  ANNEXES = sticky(
    String.raw`${THE}(?:sub)?anexos?\b\s*(?:n[°º]\s*)?(?<which>(?:[ivxl]+\b|\d+)(?:\s*(?:,|\b[ye]\b)\s*(?:el\s+|anexo\s+)?(?:[ivxl]+\b|\d+))*)?`,
  ),
  /** “el anexo al artículo 1° de la Resolución …” */
  TO_ARTICLE = sticky(String.raw`\s*(?:al|del)\s+articulo\s+(\d{1,4})\s*[°º]?(?=\s)`),
  DIVISIONS = sticky(
    String.raw`${THE}(?:capitulos?|titulos?|seccion(?:es)?|libros?|disposicion(?:es)?\s+transitorias?)\b\s*(?:(?:[ivxl]+\b|\d+|${ORDINAL}\b)(?:\s*(?:,|\b[ye]\b)\s*(?:[ivxl]+\b|\d+))*)?`,
  ),
  /** What an instrument says somewhere: “el monto establecido en”, “la expresión “…” en”. */
  CONTENTS = sticky(
    String.raw`\s*${THE}(?:textos?|expresion(?:es)?|frases?|palabras?|terminos?|denominacion|definicion(?:es)?|cuadros?|tablas?|planillas?|formularios?|importes?|montos?|valor(?:es)?|alicuotas?|porcentajes?|plazos?|fechas?|cupos?|limites?|topes?)\b\s*(?:(?:establecid|fijad|contenid|consignad|indicad|previst|dispuest)[oa]s?\s+)?(?=(?:del?|en|por)\s)`,
  ),
  INTO = sticky(String.raw`\s*(?:en|al?|como|del?)\s+`);
/** What an instrument lays down under a name of its own: “el Reglamento “…” aprobado por la”, “… aprobada por el artículo 1° del”. */
const LAID_DOWN = String.raw`(?:reglamentacion|reglamento|regimen|texto\s+ordenado|procedimiento|metodologia|manual|estatuto|cuadro\s+tarifario)\b[^.;,\d]{0,240}?`,
  BY_THE = String.raw`\s*,?\s*(?:aprobad|establecid|cread|dispuest|ratificad)[oa]s?\s+(?:por|mediante)\s+(?:(?:el|la|los|las)\s+)?(?:articulo\s+\d+\s*[°º]?\s+del?\s+(?:la\s+)?)?(?:(?:citad|mencionad|referid)[oa]s?\s+)?`;
/** Between the parts and the instrument they are of: “de la”, “al”, “aprobado por el”, “de la Reglamentación aprobada por el”. */
const OF = sticky(String.raw`${BY_THE}|\s*,?\s*(?:del?|al?|en)\s+(?:(?:el|la|los|las)\s+)?(?:(?:citad|mencionad|referid)[oa]s?\s+)?(?:${LAID_DOWN}${BY_THE})?`),
  NAMED = sticky(`${THE}${LAID_DOWN}${BY_THE}`),
  ITS = sticky(String.raw`${THE}(?:(?:citad|mencionad|referid)[oa]s?\s+)?`),
  KIND = sticky(INSTRUMENTS),
  CODE = sticky(String.raw`codigo\s+(?:de\s+mineria|aduanero|civil\s+y\s+comercial\s+de\s+la\s+nacion|alimentario\s+argentino)\b`),
  CODES: Record<string, string> = {
    "de mineria": "Código de Minería",
    aduanero: "Código Aduanero",
    "civil y comercial de la nacion": "Código Civil y Comercial de la Nación",
    "alimentario argentino": "Código Alimentario Argentino",
  };

const ALONG = "(?:modificatori|complementari|reglamentari|aclaratori|concordante)[a-z]*",
  ITS_NUMBER = String.raw`(?:(?!\d{1,2}\s+de\s)n(?:ro)?[.°º\s]*)?\d[\d.]*(?:\s*\/\s*\d{2,4})?`,
  LATER = String.raw`\d[\d.]*(?:\s*\/\s*\d{2,4}|\s+del\s+\d{1,2}\s*[°º]?\s+de\s+[a-z]+\s+(?:del?\s+)?\d{4})?`,
  MENTIONED = String.raw`(?:(?:el|la|los|las)\s+)?(?:ley(?:es)?|decretos?|resolucion(?:es)?|disposicion(?:es)?|decision(?:es)?\s+administrativas?)\b[^.;,\d]{0,80}?${ITS_NUMBER}(?:-\d+(?:-[a-z\d#&]+)+)?(?:(?:\s*,\s*|\s+[ye]\s+)(?:n(?:ro)?[.°º\s]*)?\d[\d.]*\s*\/\s*\d{2,4})*`;
/** What else is said of the instrument: its date, its code, that others changed it. Any other bracket may take some of it back. */
const DESCRIBED = sticky(
    [
      String.raw`\s*[(]\s*(?:(?:resol|resfc|resog|decto|dnu|disfc|di|decad)-[^()]{4,60}|(?:b[.]?\s*o[.]?|t[.]?\s*o[.]?|texto\s+ordenado|ex\b|modificad|publicad)[^()]{0,80}|[a-z.]{1,12})\s*[)]`,
      String.raw`\s*,?\s*(?:de\s+fecha|del?(?:\s+dia)?)\s+\d{1,2}\s*[°º]?\s+de\s+[a-z]+\s+(?:del?\s+)?\d{4}\b`,
      String.raw`\s*,?\s*publicad[oa]s?\s+en\s+el\s+boletin\s+oficial(?:\s+de\s+la\s+republica\s+argentina)?(?:\s+(?:n(?:ro)?[.°º\s]*\d[\d.]*|(?:del?|el)\s+(?:dia\s+)?\d{1,2}\s*[°º]?\s+de\s+[a-z]+\s+(?:del?\s+)?\d{4}))?`,
      String.raw`\s*(?:,|\by\b|\be\b|\bcon\b)?\s*(?:tod[oa]s\s+)?\bsus?\s+(?:respectiv[oa]s\s+)?(?:normas?\s+)?${ALONG}(?:\s*(?:,|y|e|y\/o)\s*${ALONG})*(?:\s*,?\s*(?:${MENTIONED}|n(?:ros?)?[.°º\s]+${LATER}))?`,
      String.raw`\s*,?\s*(?:y\s+)?(?:modificad|reglamentad|complementad|prorrogad|ratificad|aprobad)[oa]s?\s+por\s+${MENTIONED}`,
      String.raw`\s*,?\s*${ALONG}\s+(?:del?|de\s+l[ao]s?)\s+${MENTIONED}`,
      String.raw`\s*,?\s*(?:respectivamente|en\s+(?:todos\s+sus\s+terminos|su\s+totalidad|todas\s+sus\s+partes))\b`,
      String.raw`\s*,?\s*(?:amb|tod)[oa]s\b(?=\s+del?\b)`,
    ].join("|"),
  ),
  /** Of a joint resolution, the number that the other body gave it: “Resolución Conjunta N° 1641 de la … y N° 11 de la …”. */
  ITS_OTHER_NUMBER = sticky(String.raw`\s+y\s+n(?:ro)?[.°º\s]*\d+(?:\s*\/\s*\d{2,4})?\b`);

/** Words that leave some of it in force, or may. */
const LIMITS =
    "parcial[a-z]*|unicamente|sol[oa]s?|solamente|exclusivamente|salvo|excepto|excepcion[a-z]*|exceptu[a-z]+|salvedad|exclusion|respecto|respecta|cuanto|tanto|medida\\s+que|manten[a-z]+|mantien[a-z]+|contin[a-z]+|subsist[a-z]+|conserv[a-z]+|vigentes?",
  LIMITED = new RegExp(String.raw`\b(?:${LIMITS})\b`, "u"),
  /** Another main verb: “y restablécese”, “apruébase”; not one that keeps something. */
  SAYS_MORE = "(?!(?:manten|mantien|conserv|exceptu|exclu)[a-z]*\\b)[a-z]+[aei]n?se";
const WHOSE = sticky(String.raw`\s*,?\s*(?:(?:dictad|emitid|emanad|suscript)[oa]s?\s+)?(?:del?|por)(?=\s)`),
  WORD = sticky(String.raw`([\s,-]+)([\p{L}.]+)`),
  BETWEEN_NAMES = /^(?:del?|la|las|los|el|y|e|en|para|entonces|ex|actual|citad[oa]|mencionad[oa]|referid[oa]|registro|dependientes?)$/u,
  NO_NAME = new RegExp(
    `^(?:${LIMITS}|${SAYS_MORE}|articulos?|anexos?|incisos?|ley(?:es)?|decretos?|resolucion(?:es)?|disposicion(?:es)?|decision(?:es)?|que|por|mediante|conforme|segun|con|sin|desde|hasta|partir|tod[oa]s?|cualquier|demas|asi|como|queda[a-z]*|n|nro|[a-z]+[aei]ndo)$`,
    "u",
  );
/** The sentence is over, or goes on to something else; or it gives the reason, or from when on, and takes nothing back. */
const OVER = sticky(
    String.raw`\s*(?:$|[.;](?=\s|-|$)|[,;:]?\s*(?:[ye]\s+)?(?:asimismo\s*,?\s*)?${SAYS_MORE}\b|,?\s*(?:y|e|o|asi\s+como)\s+(?:(?:a|de)\s+)?(?:tod[oa]|cualquier|las?\s+demas|demas)\b)`,
  ),
  REASONED = sticky(
    String.raw`\s*,?\s*(?:por|conforme|segun|de\s+(?:acuerdo|conformidad)|en\s+(?:virtud|razon|merito|funcion)|atento|dado|toda\s+vez|con\s+motivo|mediante\s+(?:la|el)\s+(?:cual|que)|que\s+(?:aprob|cre|estableci|dispuso|fij))[^.;]*(?=[.;]|$)`,
  );
const BY_A_COMMA = sticky(String.raw`\s*(?:,\s*(?:[ye]\s+)?|;\s*(?:[ye]\s+)?|[ye]\s+|asi\s+como\s+)(?:asimismo\s*,?\s*)?(?:(?:a|de)\s+)?`),
  ITEM_MARK = String.raw`(?:[a-zñ]|\d{1,2}|[ivx]{1,5})\s*[).°º-]+\s*`,
  /** “Deróganse las siguientes normas: / a) …; / b) …”, “Deróganse: a) …; b) …” */
  FOLLOWING = sticky(
    String.raw`\s*(?:(?:las|los)\s+siguientes\s+(?:normas?|leyes|decretos|resoluciones|disposiciones|decisiones|actos|instrumentos)(?:\s+(?!que\b)[a-z]+){0,10}\s*:|:(?=\s*${ITEM_MARK}))`,
  ),
  ONE_OF_THEM = sticky(String.raw`\s*(?:${ITEM_MARK}|[-•*·–—]\s*)?`),
  /** What was not understood of one item, up to the mark of the next. */
  REST_OF_ITEM = sticky(String.raw`[^;\n]{0,400}[;\n]\s*(?:[ye]\s+)?(?=${ITEM_MARK})`),
  NEXT_ONE = sticky(String.raw`\s*(?:[.;](?:\s*[ye]\s)?|,?\s*[ye](?=\s)|,(?=\s*(?:\n|(?:[a-zñ]|\d{1,2})\s*[)]))|(?=\n|$))\s*`);

type Part = string;
type Found = { citation: string; from: number };
type Named = Found & { parts: Part[] | null };
/** Reads one command from where it stands; `bare` is the folded text without its quotations, `text` as it is written. */
function reading(text: string, bare: string, start: number, end: number) {
  let at = start;
  const words = bare.slice(0, end);
  const take = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const found = pattern.exec(words);
    if (found) at = pattern.lastIndex;
    return found;
  };
  /** All of it or nothing. */
  const attempt = <T>(read: () => T | null): T | null => {
    const from = at,
      out = read();
    if (out === null) at = from;
    return out;
  };

  /** “3° a 7° y 12”: 第3条至第7条, 第12条. */
  const numbers = (): Part[] | null => {
    const out: Part[] = [];
    do {
      const first = take(NUMBER);
      if (!first) return null;
      const upTo = take(UP_TO) && take(NUMBER);
      out.push(upTo ? `${articleName(first[1]!, first[2])}至${articleName(upTo[1]!, upTo[2])}` : articleName(first[1]!, first[2]));
    } while (take(AND_ONE));
    take(INCLUSIVE);
    return out;
  };
  const annexes = (which: string | undefined): Part[] =>
    which ? [...which.matchAll(/[ivxl]+\b|\d+/gu)].map(([one]) => annexLabel(`anexo-${one}`)) : [annexLabel("anexo-")];
  /** Some parts of one instrument; `ends`: whether what is less than an article is told as such. */
  const part = (ends: boolean, elided: boolean): Part[] | null =>
    attempt(() => {
      let less = 0,
        letter: string | null = null;
      for (let one = take(LESS); one; one = take(LESS)) {
        less++;
        letter = less === 1 && !one.groups!.more ? (one.groups!.which?.match(/^([a-zñ])\s*[)]$/u)?.[1] ?? null) : null;
      }
      if (take(ARTICLES) || (elided && !less && take(ELIDED))) {
        const named = numbers();
        if (!named) return null;
        const behind = take(ITEM_BEHIND)?.[1] ?? null,
          annex = take(IN_ANNEX);
        const item = letter ?? behind,
          rest = item && named.length === 1 && less <= 1 ? `${item}项` : ends && less ? "的部分内容" : "";
        return named.map((one) => `${annex ? annexLabel(`anexo-${annex[1] ?? ""}`) : ""}${one}${rest}`);
      }
      const annex = take(ANNEXES);
      if (annex) {
        const article = take(TO_ARTICLE);
        return annexes(annex.groups!.which).map((one) => `${article ? `${articleName(article[1]!)}的` : ""}${one}${ends && less ? "的部分内容" : ""}`);
      }
      return take(DIVISIONS) ? [SOME_ARTICLES] : null;
    });
  const parts = (ends: boolean, elided: boolean): Part[] | null => {
    const out = part(ends, elided);
    if (!out) return null;
    for (let more: Part[] | null = out; more; ) {
      more = attempt(() => (take(BY_A_COMMA) ? part(ends, false) : null));
      if (more) out.push(...more);
    }
    return out;
  };

  /** Nothing is told by a capital letter where all of them are capitals. */
  const shouted = !/\p{Ll}/u.test(text.slice(start, Math.min(end, start + 200)));
  /** Whose it is: “de la ex Secretaría de Energía y Minería del entonces Ministerio de …”. The names of the bodies are written in capitals. */
  const issuer = (): boolean => {
    const from = at;
    if (shouted) return false;
    if (!take(WHOSE)) return false;
    let last = from;
    for (let next = take(WORD); next; next = take(WORD)) {
      const begins = next.index + next[1]!.length;
      if (BETWEEN_NAMES.test(next[2]!)) continue;
      if (!/^\p{Lu}/u.test(text.slice(begins)) || NO_NAME.test(next[2]!)) break;
      last = begins + next[2]!.replace(/\.$/u, "").length;
    }
    at = last;
    return at > from;
  };
  /** One instrument, or several of a kind, with what else is said of them. */
  const instruments = (): Found[] | null =>
    attempt(() => {
      take(ITS);
      const from = at,
        code = take(CODE);
      if (code) {
        while (take(DESCRIBED));
        return [{ citation: CODES[code[0].replace(/\s+/gu, " ").replace("codigo ", "")]!, from }];
      }
      const coded = take(BY_CODE);
      if (coded) {
        while (take(DESCRIBED) || issuer());
        return [{ citation: citationLabel(ofCode(coded)), from }];
      }
      const kind = take(KIND),
        first = kind && take(FIRST_NUMBER);
      if (!first) return null;
      const { cited, plural } = instrumentOf(kind[1]!, first),
        found: Found[] = [{ citation: citationLabel(cited), from }];
      for (;;) {
        const more = plural ? take(cited.kind === "ley" ? LISTED_LAW : LISTED_NUMBER) : null;
        if (more) found.push({ citation: citationLabel(instrumentOf(kind[1]!, more).cited), from: more.index });
        if (!more && !take(DESCRIBED) && !(cited.kind === "resolucion_conjunta" && take(ITS_OTHER_NUMBER)) && !issuer()) break;
      }
      return found;
    });
  /** “los artículos 3° y 4° de la Ley N° …”, or the instrument alone. */
  const object = (ends: boolean, elided: boolean): Named[] | null =>
    attempt(() => {
      take(BLANK);
      const named = parts(ends, elided);
      if (named && !take(OF)) return null;
      // Of what it approved under a name of its own something else of the instrument may remain.
      const regulation = !named && take(NAMED),
        found = instruments();
      if (!found) return null;
      // “los artículos 3° y 4° de las Resoluciones N° 5/2020 y N° 6/2020”: nobody can say which are whose.
      const theirs = named ? (found.length > 1 ? [AS_WRITTEN] : named) : regulation && ends ? [AS_WRITTEN] : null;
      return found.map((one) => ({ ...one, parts: theirs }));
    });
  /** Whether the sentence ends here, or goes on without taking anything back. */
  const over = () => {
    const from = at,
      reason = take(OVER) ? "" : take(REASONED)?.[0];
    at = from;
    return reason !== undefined && !LIMITED.test(reason);
  };

  /** What is commanded of which instruments; null where the words are not of that kind. */
  return (ends: boolean): { named: Named[]; whole: boolean; at: number } | null => {
    let limited = false;
    for (;;) {
      if (take(FULLY) || take(FROM_ITS_OWN)) continue;
      const partly = take(PARTLY),
        day = partly ? null : take(FROM_A_DAY),
        aside = partly || day ? null : take(ASIDE);
      if (!partly && !day && !aside) break;
      if (partly || (aside && TIMED.test(aside[0]) && !new RegExp(ITSELF, "u").test(aside[0]))) limited = true;
      if (!day) continue;
      const [date] = writtenDates(words.slice(at, at + 60));
      if (date?.from !== 0) return null;
      at += date.to;
      limited = true;
    }
    const contents = !!take(CONTENTS);
    if (contents || !ends) take(INTO);
    const named: Named[] = [];
    if (ends && take(FOLLOWING)) {
      for (let whole = true; whole; ) {
        take(ONE_OF_THEM);
        const one = object(true, false);
        if (!one) break;
        whole = !!take(NEXT_ONE);
        named.push(...one.map((each) => (whole || each.parts ? each : { ...each, parts: [AS_WRITTEN] })));
        whole ||= !!take(REST_OF_ITEM);
      }
      return named.length ? { named, whole: !limited, at } : null;
    }
    const first = object(ends, false);
    if (!first) return null;
    named.push(
      ...first.map((one) =>
        contents && ends ? { ...one, parts: one.parts?.map((part) => (part.includes("条") ? `${part}的部分内容` : part)) ?? [AS_WRITTEN] } : one,
      ),
    );
    for (let more: Named[] | null = first; more; ) {
      const elided: boolean = !!named.at(-1)!.parts;
      more = attempt(() => (take(BY_A_COMMA) ? object(ends, elided) : null));
      if (more) named.push(...more);
    }
    return { named, whole: !limited && over(), at };
  };
}

type Command = { ends: boolean; from: number; behind: number };
/** The commands a sentence of the document's own gives. */
function commandsIn({ at, text: words, opens }: Sentence, text: string, bare: string): Command[] {
  const read = (pattern: RegExp, from: number): Command[] => {
    pattern.lastIndex = from;
    const found = pattern.exec(bare);
    return found ? [{ ends: !!found.groups!.ends, from, behind: pattern.lastIndex }] : [];
  };
  const out = read(COMMAND, at);
  if (!out.length && opens) out.push(...read(PLAIN_COMMAND, at));
  if (!COMMANDS.test(words) && !out.length) return out;
  for (const { 0: and, index } of words.matchAll(FURTHER)) {
    const from = at + index + and.length,
      [command] = read(COMMAND, from);
    // “aunque se modificase o derogase” is spelled like it but for the accent.
    const written = command && text.slice(from, command.behind);
    if (written && (/[áéíóú]/iu.test(written.normalize("NFC")) || written === written.toUpperCase())) out.push(command);
  }
  return out;
}

const names = (words: string, citation: string) => instrumentsIn(words).some(({ cited }) => citationLabel(cited) === citation);

const MORE_PARTS =
  /^\s*(?:,?\s*(?:y|e|;|asi\s+como|como\s+tambien|junto\s+con|ademas\s+de)\s+(?:(?:de|a|en)\s+)?(?:(?:el|los|la|las|su|sus)\s+)?|,\s+(?:el|los|la|las)\s+)(?:articulos?|arts?\b|incisos?|anexos?|apartados?|apendices?|puntos?|parrafos?|capitulos?|titulos?)/u;
/** Instruments this text amends or repeals. What is changed of one, said in several articles, is told together. */
export function argentineTargets(text: string): CitedTarget[] {
  const { bare, sentences } = readingOf(text),
    out: CitedTarget[] = [],
    unread: { relation: CitedTarget["relation"]; words: string }[] = [];
  for (const sentence of sentences) {
    // Recitals tell what others did, and an article printed here in its new wording what the changed instrument does.
    if (sentence.of !== "itself") continue;
    for (const { ends, from, behind } of commandsIn(sentence, text, bare)) {
      const said = reading(text, bare, behind, sentence.until)(ends),
        relation = ends ? "repeals" : "updates";
      if (!said) {
        unread.push({ relation, words: bare.slice(behind, Math.min(sentence.until, behind + 600)) });
        continue;
      }
      // “Derógase la Resolución N° 5/2020. Mantiénese la vigencia de su artículo 3°.”
      const whole = said.whole && !LIMITED.test(bare.slice(said.at, sentence.until)),
        quote = original(text, from, said.at - from).trim();
      // “… el artículo 3° de la Resolución N° 5/2020 y los artículos 5° y 6° de su Anexo I”: more parts of the last one.
      const goesOn = MORE_PARTS.test(bare.slice(said.at, sentence.until));
      for (const [n, one] of said.named.entries()) {
        const parts = one.parts ? [...one.parts, ...(goesOn && n === said.named.length - 1 ? [SOME_ARTICLES] : [])] : ends && !whole ? [AS_WRITTEN] : null,
          same = out.find((other) => other.relation === relation && other.citation === one.citation);
        if (!same) {
          const far = one.from - from > 150;
          out.push({
            relation,
            citation: one.citation,
            clauses: parts,
            quote: far ? clip(`${original(text, from, 50).trim()} … ${original(text, one.from, 140).trim()}`) : clip(quote),
            at: from,
          });
        } else if (!parts) same.clauses = null;
        else same.clauses = same.clauses && [...new Set([...same.clauses, ...parts])];
      }
    }
  }
  // What a list of parts leaves out because the words were not understood, it says to leave out.
  for (const one of out)
    if (one.clauses && unread.some(({ relation, words }) => relation === one.relation && names(words, one.citation)))
      one.clauses = [...new Set([...one.clauses, SOME_ARTICLES])];
  return out;
}
