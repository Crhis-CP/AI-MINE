/**
 * From when on and how long an Argentine text applies, as its operative part says it (TASK-0576, TASK-1064). Pure.
 *
 * A day is told only of a sentence whose every word is understood, from its first one to where the time ends: that it is
 * about the document itself and all of it, and whose publication or signature is meant. Any other sentence that speaks of
 * when something begins to apply gives the clause without a day, so that the rule for silent texts never contradicts it;
 * and one that speaks of an end nobody here can read is told as such, so that nothing is said to be in force that is over.
 */
import { INSTRUMENTS } from "./ar-instruments.ts";
import {
  ASIDE,
  BEGINS,
  EXPIRES,
  hasTimeOfItsOwn,
  isOrder,
  ITS_EFFECTS,
  ITS_START,
  LEAD,
  mayBegin,
  OTHER_THINGS,
  RULES,
  saidOfItself,
  SUBJECT,
  WORKS,
  whatItSaysEnds,
} from "./ar-itself.ts";
import { ALL_OF, COUNT, type Counted, countOf, ITSELF, original, readingOf, type Sentence, within } from "./ar-sentences.ts";
import { type Clause, clip, type ReadDate, spoken } from "./lifecycle.ts";
import { addDays, addMonths, writtenDates } from "./written-dates.ts";

export type Days = Record<"publication" | "signature" | "promulgation" | "sanction", ReadDate | null>;
/** A day, with how it was worked out; or the words in Chinese, with a day by which it has begun whatever the holidays. */
export type Beginning = { date: string | null; how: string | null; zh: string | null; by: string | null };
/** `before`: where the words are “the day following” one, that one. */
type Time = { time: Beginning; before: string | null; rest: string };
/** `since`: from when on it is counted, where the clause says so. */
type Span = { n: number; unit: "天" | "个工作日" | "个月" | "年"; since: Beginning | null };
export type Force = {
  begins: (Clause & Beginning) | null;
  lasts: (Clause & Span) | null;
  until: (Clause & { date: string }) | null;
  /** Speaks of its end, or of what it depends on, in words that are not understood. */
  open: Clause | null;
  /** Nothing in the text speaks of when it begins. */
  silent: boolean;
  /** Something in it has another time than the document as a whole. */
  apart: boolean;
  /** The last day from which on something is to be done or paid: “a partir del 1° de julio de 2027 el valor será de …”. */
  latest: string | null;
};
const UNREAD: Beginning = { date: null, how: null, zh: null, by: null };

/** Between “from … on” and the day or the event it names stand none but these. */
const LINKS = String.raw`(?:(?:a\s+partir|desde|contad[oa]s?|computad[oa]s?|en|con|el|la|los|las|del?|al?|mismo|propio|dia|momento|fecha|inmediat[oa]|siguientes?|posterior(?:es)?|efectiva)\s+)*`,
  NEXT = String.raw`(?=(?:inmediato\s+)?(?:siguiente|posterior))`,
  HOUR = String.raw`(?:(?:las?\s+)?(?:hora\s+)?(?:cero|0{1,2}(?:[:.]0{2})?)(?:\s*\(\s*0{1,2}(?:[:.]0{2})?\s*\))?\s*(?:horas?|hs?\.?)?\s+)?`,
  BEFORE_A_DATE = new RegExp(
    String.raw`^(?:(?:a\s+partir|desde|contad[oa]s?|computad[oa]s?|en|el|la|del?|al?|mismo|proximo|dia|fecha)\s+)*${HOUR}(?:(?:del?|el|dia)\s+)*(?:(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)\s+)?$`,
    "u",
  ),
  /** “a los treinta (30) días hábiles administrativos de su publicación”, “el primer día del mes siguiente al de su firma”, “el día hábil siguiente al …” */
  FROM_AN_EVENT = new RegExp(
    String.raw`^${LINKS}(?:(?!primer|dia\b)${COUNT}\s*(?<unit>dias|mes(?:es)?|anos?)\b(?:\s+(?<kind>habiles|laborables|corridos))?(?:\s+administrativos)?\s*,?\s*${LINKS})?` +
      String.raw`(?:(?:(?<first>primer(?:o|\s+dia)?(?:\s+habil)?|1\s*[°º]?|dia\s+primero)\s+(?:dia\s+)?del\s+mes|(?<working>(?:primer\s+)?dia\s+habil(?:\s+administrativo)?))\s+${NEXT}${LINKS})?` +
      String.raw`(?:(?:(?:su|la|el)\s+)?(?<event>publicacion|dictado|firma|suscripcion|emision|presente|promulgacion|sancion)(?:\s+oficial)?\b|fecha(?=\s*(?:$|[,y])|\s+del?\s+(?:la\s+)?(?:mism|present)))`,
    "u",
  );
const PROVINCE = String.raw`(?:salta|jujuy|catamarca|san\s+juan|la\s+rioja|mendoza|santa\s+cruz|chubut|neuquen|rio\s+negro|san\s+luis|cordoba|tucuman|santiago\s+del\s+estero|misiones|corrientes|entre\s+rios|santa\s+fe|buenos\s+aires|la\s+pampa|chaco|formosa|tierra\s+del\s+fuego)`,
  GAZETTE = String.raw`\s*,?\s*en\s+(?:el|su)\s+boletin(?:\s+oficial)?(?:\s+(?:provincial|municipal|electronico|nacional))?(?:\s+de\s+(?:la\s+)?(?:republica|nacion|provincia|ciudad)\b)?(?:\s+(?:argentina|autonoma))?(?:\s+del?\s+(?:el\s+)?${PROVINCE}\b)?`,
  OF_ITSELF = String.raw`(?:\s+(?:del|de)\s+(?:${ITSELF}|(?:la\s+|el\s+)?mism[oa]\b))?`,
  /** “su publicación en el Boletín Oficial de la República Argentina”, “la publicación de la presente medida en el …” */
  ITS_OWN = new RegExp(`^${OF_ITSELF}(?:${GAZETTE})?${OF_ITSELF}`, "u"),
  OF_ANOTHER = /^\s*,?\s*(?:del|de(?:\s+(?:la|los|las|sus?|dich[oa]s?|una?))?)\s+(?!(?:conformidad|acuerdo)\b)(?<what>[a-z]+(?:\s+[a-z]+)?)/u,
  ITS_RULES = /^(?:reglament|(?:decreto|normas?|normativa|resolucion|disposicion(?:es)?)\s+reglamentari)/u;
const EVENTS: Record<string, [keyof Days, string]> = {
  publicacion: ["publication", "公布"],
  promulgacion: ["promulgation", "颁布"],
  sancion: ["sanction", "通过"],
};

/** The time a phrase begins with, and what follows it; null where these are not the words for one. */
function timeAt(words: string, days: Days): Time | null {
  const [written] = writtenDates(words);
  if (written && BEFORE_A_DATE.test(words.slice(0, written.from)))
    return { time: { ...UNREAD, date: written.date }, before: null, rest: words.slice(written.to) };
  const m = words.match(FROM_AN_EVENT);
  if (!m) return null;
  const { unit, kind, first, working, event = "", ...count } = m.groups as Counted & Partial<Record<"unit" | "kind" | "first" | "working" | "event", string>>;
  const n = unit ? countOf(count) : 0;
  if (n === null) return null;
  const behind = words.slice(m[0].length),
    rest = behind.slice(behind.match(ITS_OWN)![0].length),
    span = unitOf(unit, kind),
    next = /\b(?:siguientes?|posterior(?:es)?)\b/u.test(m[0]),
    workdays = n && span === "个工作日" ? n : Number(!!working || !!first?.endsWith("habil")),
    from = n ? `后满 ${n} ${span}` : first ? `后下一个月的${workdays ? "第一个工作日" : " 1 日"}` : workdays ? "后的下一个工作日" : next ? "次日" : "当天";
  // Nobody knows yet when the rules for it will come out.
  const another = rest.match(OF_ANOTHER)?.groups?.what;
  if (another)
    return event === "publicacion" && ITS_RULES.test(another) ? { time: { ...UNREAD, zh: `实施细则公布${from}起施行` }, before: null, rest: "" } : null;
  const [which, name] = EVENTS[event] ?? (["signature", "签发"] as const),
    zh = `${name}${from}起施行`,
    day = days[which]?.date ?? null,
    since = day && first ? `${addMonths(day, 1).slice(0, 8)}01` : day;
  // Every fifth to seventh day is none, and so are the holidays: no more than three weeks of them in any such time.
  if (workdays) return { time: { ...UNREAD, zh, by: since && addDays(since, Math.ceil((workdays * 7) / 5) + 21) }, before: null, rest };
  const date = since && (n ? after(since, n, span) : addDays(since, next && !first ? 1 : 0)),
    // The day of publication and the one behind it are as good as written; any other is worked out.
    asWritten = which === "publication" && !n && !first;
  return {
    time: { ...UNREAD, date, zh, how: asWritten ? null : `推算：原文只写${zh}，按${name}那天${day ? `（${spoken(day)}）` : ""}算` },
    before: next && !n && !first ? since : null,
    rest,
  };
}
const unitOf = (unit = "", kind = ""): Span["unit"] =>
  unit.startsWith("mes") ? "个月" : unit.startsWith("ano") ? "年" : /^(?:habil|laborabl)/u.test(kind) ? "个工作日" : "天";
/** The day on which so much time is over; null for working days, which no calendar here knows. */
export const after = (day: string, n: number, unit: Span["unit"]) =>
  unit === "个工作日" ? null : unit === "天" ? addDays(day, n) : addMonths(day, unit === "年" ? n * 12 : n);

const SPAN = new RegExp(
    String.raw`^(?:de|en|por|durante)\s+(?:(?:el|un)\s+)?(?:(?:plazo|termino|periodo|lapso|tiempo)\s+de\s+)?${COUNT}\s*(?<unit>dias|mes(?:es)?|anos?)\b(?<half>\s+y\s+medio\b)?(?:\s+(?<kind>habiles|corridos))?(?:\s+administrativos)?` +
      // “… contados a partir de su entrada en vigencia” adds nothing.
      String.raw`(?:\s*,?\s*(?:(?:contad|computad)[oa]s?\s+)?(?:a\s+partir\s+(?:del?\s+)?|desde\s+|del?\s+)(?:la\s+)?(?:fecha\s+de\s+)?(?:su\s+|la\s+)?(?:entrada\s+en\s+)?(?:vigencia|vigor)\b(?:\s+(?:del|de)\s+${ITSELF})?)?`,
    "u",
  ),
  UNTIL = /^hasta\s+(?:el\s+)?(?:dia\s+)?(?=\d)/u,
  /** “su vigencia”, “el plazo de vigencia de la presente” */
  ITS_TERM = String.raw`(?:su\s+(?:plazo\s+de\s+)?(?:vigencia|validez|duracion)|(?:(?:la|el)\s+)?(?:(?:plazo|termino|periodo|lapso)\s+de\s+(?:la\s+)?)?(?:vigencia|validez|duracion)\s+(?:del|de)\s+(?:${ALL_OF})?${ITSELF})`,
  /** “desde el 1° de enero de 2027 al 31 de diciembre de 2028” */
  UP_TO = /^\s*(?:y\s+)?al\s+(?:dia\s+)?(?=\d)/u,
  /** “…, y tendrá una vigencia de …”, “… y hasta el …”, “…, con vigencia hasta el …” */
  AND_ENDS = new RegExp(
    String.raw`^\s*,?\s*(?:(?:y|e)\s+)?(?:(?:con\s+(?:una\s+)?(?:vigencia|duracion|validez)|${ITS_TERM}\s+(?:sera|es|se\s+extendera)|${RULES}|${WORKS})\s+)?(?=(?:hasta|por|durante|de)\s)`,
    "u",
  ),
  AND_EXPIRES = new RegExp(String.raw`^\s*,?\s*(?:y|e)\s+${EXPIRES}\s+`, "u"),
  /** What stands behind such a verb: the last day, or when it comes. */
  ON_THE = /^(?:el\s+)?(?:dia\s+)?(?=\d)/u,
  AFTER_SO_LONG = /^(?:a\s+los|al\s+cabo\s+de|transcurrid[oa]s|cumplid[oa]s|pasad[oa]s|luego\s+de)\s+(?:los\s+)?/u,
  /** “tendrá una vigencia de diez años y comenzará a regir a partir de …” */
  AND_BEGINS = new RegExp(String.raw`^\s*,?\s*(?:y|e)\s+(?:${BEGINS}|${RULES})\s+`, "u"),
  /** “… el 1° de enero, y regirá para las demás a partir del 1° de julio”: not one day for all of it. */
  AGAIN = new RegExp(String.raw`^\s*,?\s*(?:y|e)\s(?:.*\s)?(?:${BEGINS}|${RULES})`, "u");
/**
 * What may follow a time without taking anything of it back: nothing, the law it rests on, an exception, another verb. Not
 * “para las empresas …”, not “y el 1° de julio para las demás”, not “(para las grandes)”, and no word that nobody has thought of.
 */
const VERB = String.raw`(?!(?:para|otra|cualquiera|primera|tercera|fuera)\b)[a-z]+ran?\b|(?:rige|surte|tiene|es|se|no)\b|[a-z]+[aei]n?se\b`,
  GOES_ON = new RegExp(
    String.raw`^(?:\s*,?\s*[(]?inclusive[)]?)?\s*(?:$|,?\s*(?:y|e)\s+(?:(?:sus?|la|los)\s+(?:efectos?|vigencia|aplicacion)\b|(?:el|los)\s+articulos?\b|(?:hasta|por|durante|con)\b|${VERB})` +
      String.raw`|,?\s*(?:con\s+(?:la\s+)?(?:sola\s+|unica\s+)?(?:excepcion|salvedad)|a\s+excepcion|salvo|excepto|exceptuand\w+|sin\s+perjuicio|prorrogables?|renovables?)\b` +
      String.raw`|,?\s*(?:conforme|segun|de\s+(?:conformidad|acuerdo)|en\s+(?:los\s+terminos|virtud))\b[^.;]{0,60}?\b(?:articulos?|ley|decreto|codigo|constitucion)\b(?!.*\b(?:reglament|aprob|cronograma|calendario|etapa|condicion)[a-z]*)` +
      String.raw`|,\s*(?:fecha|momento|oportunidad|facultando|autorizando|pudiendo)\b|,\s*quedando\s+(?:derogad|abrogad|sin\s+efecto)|,\s*[a-z]+[aei]n?se\b)`,
    "u",
  );

/** “…, con excepción de lo dispuesto en el artículo 3°”, and before the rule as well. */
const EXCEPTS =
    /\b(?:con\s+(?:la\s+)?(?:sola\s+|unica\s+)?(?:excepcion|salvedad)|a\s+excepcion|salvo|excepto|exceptuand\w+)\b|\bsin\s+perjuicio\s+de\s+(?:lo|el\s+(?:articulo|plazo)|los\s+(?:articulos|plazos)|las\s+disposiciones)\b/u,
  /** “… y los artículos 3° y 4° a partir del …”, “… y tendrá efectos retroactivos al …” */
  APPLIES_TOO = new RegExp(String.raw`^\s*,?\s*(?:y|e)\s+(?:el|los)\s+articulos?\b|${BEGINS}|\b${RULES}|\b${WORKS}|\bretroactiv|\bretrotra`, "u");

/** Part of the document: “el artículo 3°”, “lo dispuesto en los artículos 3° y 4° de la presente”, “los restantes”; not an article of another act. */
const PIECE = "(?:articulos?|anexos?|capitulos?|titulos?|seccion(?:es)?|incisos?)",
  WHICH = String.raw`(?:\d{1,3}|[ivxl]{1,6}|primero|segundo|tercero|unico)\b\s*[°º]?(?:\s*(?:bis|ter)\b)?`,
  A_PART =
    String.raw`(?:(?:lo\s+(?:dispuesto|establecido|previsto|normado)\s+(?:en|por)|las\s+disposiciones\s+(?:de|contenidas\s+en)|la\s+(?:vigencia|validez|duracion)(?:\s+de)?)\s+)?` +
    String.raw`(?:(?:el|la|los|las|del)\s+${PIECE}\s+${WHICH}(?:\s*(?:,|y|e|al?)\s*${WHICH})*(?:\s+(?:del|de)\s+${ITSELF})?|l[oa]s\s+(?:restantes|demas)(?:\s+(?:articulos|disposiciones|anexos))?)`,
  /** That it ends some day, or never: behind a verb that says from when on it is law nothing of the kind is told. */
  ITS_END =
    String.raw`(?:hasta|durante|por\s+(?:(?:el|un)\s+)?(?:plazo|termino|periodo|lapso|${COUNT}\s*(?:dias|mes(?:es)?|anos?))|de\s+${COUNT}\s*(?:dias|mes(?:es)?|anos?)|permanente(?:mente)?|indefinid[ao](?:mente)?)\b`.replace(
      /\?<\w+>/gu,
      "?:",
    ),
  /** “El artículo 3° regirá hasta el …”, “La vigencia del artículo 3° será de TRES (3) años” */
  PART_LASTS = new RegExp(
    String.raw`^${LEAD}${A_PART}\s*,?\s+(?:${EXPIRES}|(?:${RULES}|${WORKS}|sera|se\s+extendera)\s*,?\s+(?:(?:una|la)\s+(?:vigencia|duracion|validez)\s+)?${ITS_END})`,
    "u",
  ),
  /** Behind the end of the whole: “…, excepto el artículo 3°”, “… y los restantes hasta el …”. */
  BUT_A_PART = new RegExp(
    String.raw`\b(?:con\s+(?:la\s+)?(?:sola\s+|unica\s+)?(?:excepcion|salvedad)|a\s+excepcion|salvo|excepto|exceptuand[a-z]+)\s+(?:(?:del?|l[oa]s?|el|dispuesto|establecido|previsto|normado|en|por|respecto|disposiciones)\s+)*${PIECE}\b|^\s*,?\s*(?:y|e|pero|mientras\s+que)\s+${A_PART}\s*,?\s+[^.;]{0,80}?\b${ITS_END}`,
    "u",
  );

/** Of a beginning, “en el plazo de” and “de treinta días” tell within which time it comes; “en” tells how long only behind “fíjase la vigencia”. */
const isWithin = (tail: string, verb: string) =>
  (/^(?:en|de)\b/u.test(tail) && (ANY_BEGINS.test(verb) || /\b(?:entrada|puesta|inicio|comienzo)\b/u.test(verb))) ||
  (/^en\b/u.test(tail) && !/\bvigencia\s+del?\b/u.test(verb));

/** `limits`: what follows speaks of an end or a condition that was not understood; `parted`: the end told is not that of every part. */
type Told = { begins: Beginning | null; lasts: Span | null; until: string | null; apart: boolean; limits: boolean; parted: boolean };
/**
 * All that stands behind the verb: how long, from when on, until when, in any order these texts use; null where some of it
 * is not understood. What “entrará en vigencia en el plazo de treinta días” does not last for thirty days.
 */
function toldBy(tail: string, days: Days, verb: string): Told | null {
  const told: Told = { begins: null, lasts: null, until: null, apart: false, limits: false, parted: false };
  const last = (words: string, lead: RegExp): string | null => {
    const upTo = words.match(lead)?.[0].length,
      [day] = upTo === undefined || told.until ? [] : writtenDates(words.slice(upTo));
    if (day?.from !== 0) return null;
    told.until = day.date;
    return words.slice(upTo! + day.to);
  };
  /** Each takes what it understands from the beginning of the words and gives back the rest; null where they are about something else. */
  const ends = (words: string): string | null => {
    const behind = last(words, UNTIL);
    if (behind !== null) return behind;
    const span = told.lasts ? null : words.match(SPAN),
      { unit, kind, half, ...count } = (span?.groups ?? {}) as Counted & Partial<Record<"unit" | "kind" | "half", string>>,
      n = span && countOf(count);
    if (!n || (half && !unit!.startsWith("ano")) || (words === tail && isWithin(tail, verb))) return null;
    told.lasts = half ? { n: n * 12 + 6, unit: "个月", since: null } : { n, unit: unitOf(unit, kind), since: null };
    return words.slice(span[0].length);
  };
  let since: Beginning | null = null;
  const begins = (words: string): string | null => {
    const time = told.begins ? null : timeAt(words.replace(/^\s*,?\s*/u, ""), days);
    if (!time) return null;
    told.begins = time.time;
    // “noventa días contados a partir del día siguiente al de su publicación”: that day is the first of the ninety.
    if (told.lasts && time.before) since = { ...time.time, date: time.before };
    return time.rest;
  };
  /** “vencerá el 31 de diciembre de 2027”, “caducará a los DOS (2) años” */
  const expires = (words: string): string | null => {
    const day = last(words, ON_THE);
    if (day !== null || !AFTER_SO_LONG.test(words)) return day;
    const behind = ends(words.replace(AFTER_SO_LONG, "por ")),
      from = behind ? timeAt(behind.replace(/^\s*,?\s*/u, ""), days) : null;
    // “… a los dos años de su publicación”: that is where the count begins, and not the document.
    if (from) since = from.before ? { ...from.time, date: from.before } : from.time;
    return from?.rest ?? behind;
  };
  let rest = DOES_EXPIRE.test(verb) ? expires(tail) : ends(tail);
  if (!DOES_EXPIRE.test(verb)) rest = begins(rest ?? tail) ?? rest;
  if (rest === null) return null;
  for (let more: string | null = rest; more !== null; rest = more ?? rest) {
    const [end, start, over]: (RegExpMatchArray | null)[] = [rest.match(AND_ENDS), rest.match(AND_BEGINS), rest.match(AND_EXPIRES)];
    more =
      (end && ends(rest.slice(end[0].length))) ??
      (over && expires(rest.slice(over[0].length))) ??
      (start && begins(rest.slice(start[0].length))) ??
      (told.begins ? last(rest, UP_TO) : null);
  }
  if (told.lasts) told.lasts.since = since ?? told.begins;
  const ended = !!told.until || !!told.lasts;
  told.limits = !ended && hasTimeOfItsOwn(rest);
  told.parted = ended && BUT_A_PART.test(rest);
  told.apart = !told.limits && APPLIES_TOO.test(rest) && hasTime(rest);
  return GOES_ON.test(rest) && !(AGAIN.test(rest) && hasTime(rest) && (!told.limits || STARTS.test(rest))) ? told : null;
}

/** “La presente ley es de orden público y …”, “… no implica erogación presupuestaria y …” */
const HARMLESS = String.raw`(?:(?:no\s+(?:implica|genera|representa|irroga|importa)(?:ra)?\s+[a-z ]{3,90}?|sera\s+refrendad[oa]\s+[a-z ,]{3,160}?|(?:es|sera|reviste|tiene|posee)\s+(?:de\s+|el\s+)?(?:caracter\s+(?:de\s+)?)?(?:orden\s+publico|interes\s+[a-z]+|general|obligatori[oa]|cumplimiento\s+obligatorio))\s*,?\s*y\s+)?`,
  /** “… entrará en vigencia y será de aplicación a partir de …” */
  SAID = String.raw`(?<verb>(?:${BEGINS}|${RULES}|${WORKS})(?:\s+(?:y|e)\s+(?:${BEGINS}|${RULES}|${WORKS}))?|${EXPIRES})`,
  FIXES = String.raw`(?:establece|fija|dispone|determina|estipula|senala)se\s+`;
/** The ways in which a document says it of itself, each from the first word of the sentence to its last; the time is in `tail`. */
const FORMS = [
  String.raw`${LEAD}${SUBJECT}${ASIDE}\s+${HARMLESS}${SAID}\s*,?\s+(?<tail>.+)`,
  // “Entrará en vigencia la presente resolución a partir de …”
  String.raw`${LEAD}${SAID}\s+${SUBJECT}${ASIDE}\s*,?\s+(?<tail>.+)`,
  // “La vigencia de la presente será de DOS (2) años.”, “Los efectos de la presente se producirán a partir de …”
  String.raw`${LEAD}(?<verb>(?:${ITS_START}|${ITS_EFFECTS})\s*,?\s+(?:seran?|es|son|operaran?|comenzaran?|se\s+(?:iniciara|producira|extendera|prolongara)n?|regiran?|tendra\s+lugar|queda(?:ra)?\s+(?:fijad|establecid)[oa]|${EXPIRES}))\s+(?<tail>.+)`,
  // “Fíjase la vigencia de la presente a partir del …”, “Establécese como fecha de entrada en vigencia de la presente el …”
  String.raw`${LEAD}${FIXES}(?:como\s+)?(?<verb>${ITS_START})\s*,?\s+(?:para\s+)?(?<tail>.+)`,
  // “Establécese el 1° de enero de 2027 como fecha de entrada en vigencia de la presente.”
  String.raw`${LEAD}${FIXES}(?<tail>.{5,160}?)\s*,?\s+como\s+(?<verb>${ITS_START})(?<rest>.*)`,
  // “Fíjase en SEIS (6) meses el plazo de vigencia de la presente.”
  String.raw`${LEAD}${FIXES}(?<tail>en\s.{3,80}?)\s*,?\s+(?<verb>${ITS_START})(?<rest>.*)`,
  // “A partir del 1° de enero de 2027 regirá la presente resolución.”
  String.raw`${LEAD}(?<tail>(?:a\s+partir|desde|el|al|a\s+los)\s.{3,200}?)\s*,?\s+${SAID}\s+${SUBJECT}(?<rest>.*)`,
].map((form) => new RegExp(`^${form}$`, "su"));
/** “ARTÍCULO 5°.- Entrará en vigencia a partir de su publicación.” */
const UNNAMED = new RegExp(String.raw`^(?<verb>${BEGINS}|regiran?)\s*,?\s+(?<tail>.+)$`, "su"),
  /** Behind a sentence that says when the document begins: “Su vigencia se extenderá hasta el …”, “Regirá hasta el …”. */
  GOING_ON = [
    String.raw`(?:${ITS_TERM}|(?:la|el)\s+(?:(?:plazo|termino|periodo|lapso)\s+de\s+(?:la\s+)?)?(?:vigencia|validez|duracion)|la\s+misma|el\s+mismo|est[ae])\s+(?<verb>seran?|es|se\s+(?:extendera|prolongara)n?|${RULES}|${EXPIRES})\s+(?<tail>.+)`,
    String.raw`(?<verb>${BEGINS}|${RULES}|${WORKS}|${EXPIRES})\s*,?\s+(?<tail>.+)`,
  ].map((form) => new RegExp(String.raw`^(?:(?:asimismo|ademas)\s*,?\s*)?${form}$`, "su")),
  DOES_EXPIRE = new RegExp(String.raw`(?:^|\s)${EXPIRES}$`, "u"),
  STRONG = /\b(?:vig|reg|rig|rij)/u,
  STARTS = /\b(?:a\s+partir|desde)\b/u;

const OF_WHAT = String.raw`\s+(?:del|de(?:\s+(?:la|los|las|cada|dich[oa]s?|sus?|una?))?)\s+`;
/** What says nothing of from when on anything is law, though it has the words for it. */
const IDLE = [
  // Counting from the beginning: “dentro de los TREINTA (30) días de la entrada en vigencia de la presente”.
  String.raw`\b(?:desde|(?<!\b(?:fecha|plazo|termino|periodo|lapso)\s+)de|a|al|durante|bajo|hasta|tras|en(?=\s+(?:la\s+fecha|el\s+momento)))\s+(?:la\s+|su\s+|dicha\s+|(?:el\s+)?momento\s+de\s+)*(?:fecha\s+de\s+)?(?:la\s+|su\s+)?(?:entrada\s+en\s+)?(?:vigencia|vigor)\b(?:\s+(?:del|de)\s+${ITSELF})?`,
  // “la Autoridad de Aplicación”, “a los efectos de”, “la normativa vigente”.
  String.raw`\b(?:autoridad|ambito|organo|organismo|procedimiento|criterio)(?:e?s)?\s+de\s+aplicacion\b`,
  String.raw`\ba\s+efectos?\s+del?\b`,
  String.raw`\b(?:a|para)\s+(?:l[oa]s?|tal|tales|sus?|dich[oa]s?|est[ae]s?|estos|cuy[oa]s?|todos\s+los)\s+(?:sol[oa]s?\s+|unicos\s+)?(?:efectos?|aplicacion)\b`,
  String.raw`\b(?:sin|al|en|con|dicho|tal)\s+(?:(?:mas|solo|unico)\s+)?efecto\b`,
  // How long another act, a permit or a contract lasts.
  String.raw`\b(?:vigencia|vigor)${OF_WHAT}(?:${INSTRUMENTS}\d|(?:certificad|permis|contrat|conveni|acuerdo?s?\b(?!\s+(?:con|al?)\b)|autorizaci|licencia|inscripci|concesi|garantia|poliza|seguro|oferta|habilitaci|declaraci|emergencia|prorroga|estado|plazo|termino)[a-z]*)`,
].map((idle) => new RegExp(idle, "gu"));
/** Being law … */
const LAW = String.raw`(?:vigencia|vigor|vigentes?(?=\s+(?:a\s+partir|desde|hasta|por|durante|para)\b)|regir[a-z]*|rigen?|retroactiv[a-z]*|retrotra[a-z]*)`,
  /** … or being applied, of which much is said that has nothing to do with it … */
  APPLIED = `(?:efectividad|efectos?|efectiv[oa]s?|aplicacion|aplicar[a-z]*|aplican?|aplicables?|obligatori[a-z]*|exigibles?|operativ[oa]s?)`,
  /** … from when on, or until when. */
  WHEN =
    /\b(?:a\s+partir|desde\s+(?:el|la|su|las)|retroactiv[a-z]*|retrotra[a-z]*|(?:ejercicios?|ano|periodo)\s+(?:fiscal\s+)?\d{4}|ejercicios?\s+fiscal(?:es)?|(?:con|de|tras)\s+(?:su|la)\s+(?:publicacion|promulgacion)|dia\s+(?:habil\s+)?(?:siguiente|posterior)|transcurrid[oa]s?|inmediat[oa]s?|hasta\s+(?:el|tanto|que)|una\s+vez|cuando|primer\s+dia)\b/gu;
const OF_LAW = new RegExp(String.raw`\b${LAW}\b`, "u"),
  OF_USE = new RegExp(String.raw`\b${APPLIED}\b`, "gu"),
  ANY_BEGINS = new RegExp(String.raw`\b${BEGINS}`, "u"),
  OF_THIS = new RegExp(String.raw`\b(?:vigencia|vigor|efectos)\s+(?:del|de)\s+(?:${ALL_OF})?${ITSELF}|${ITSELF}\s+[a-z ]{0,40}\bvig(?:encia|or|ente)\b`, "u"),
  /** “VIGENCIA.”, and the clause in the sentence behind it. */
  TITLE = /^(?:(?:entrada\s+en\s+)?vig(?:encia|or)|vigencia\s+de\s+la\s+ley)$/u;
const timesIn = (words: string) => [
  ...[...words.matchAll(WHEN)].map((m) => ({ from: m.index, to: m.index + m[0].length })),
  ...writtenDates(words).map(({ from, to }) => ({ from, to })),
];
const hasTime = (words: string) => timesIn(words).length > 0;
const withoutIdle = (words: string) => IDLE.reduce((all, idle) => all.replace(idle, (phrase) => " ".repeat(phrase.length)), words);
/** “La presente resolución se implementará a partir del …”, with whatever verb; not “… comprende los permisos otorgados a partir del …”. */
const FROM_WHEN_IT_IS = new RegExp(
  String.raw`^${LEAD}${SUBJECT}${ASIDE}\s+(?:se\s+)?[a-z]+(?:\s+(?!(?:el|l[ao]s?|al?|un[ao]?s?|tod[oa]s?)\b)[a-z]+){0,3}?\s*,?\s+(?:a\s+partir|desde)\b`,
  "u",
);
/** Whether a sentence speaks of from when on something is law or is applied, whatever it is: such a text is not a silent one. */
function speaksOfWhen(words: string): boolean {
  if (FROM_WHEN_IT_IS.test(words)) return true;
  if (OTHER_THINGS.test(words) && !OF_THIS.test(words)) return false;
  const said = withoutIdle(words);
  if (ANY_BEGINS.test(said)) return true;
  const times = timesIn(said);
  if (times.length && OF_LAW.test(said)) return true;
  return [...said.matchAll(OF_USE)].some(({ 0: use, index }) => times.some(({ from, to }) => from - (index + use.length) < 60 && index - to < 100));
}

/** “a partir del”, “retroactivamente al” in front of a day, “a los sesenta días de su publicación”. */
const FROM_THEN = /\b(?:a\s+partir|desde|retroactiv\w+|retrotra\w+)\s+(?:(?:al?|del?|el|la|dia|fecha)\s+)*$/u,
  FROM_ITS_ISSUE =
    /\b(?:a\s+partir|desde|dias?|mes(?:es)?|anos?)\s+(?:(?:al?|del?|el|la|su|dia|fecha|contad[oa]s?|siguientes?|posterior(?:es)?|corridos|habiles|administrativos)\s+)*(?:publicacion|promulgacion|publicad[oa]|promulgad[oa])\b|\bejercicios?\s+fiscal/u,
  /** “la vigencia comenzará el …”, “serán exigibles transcurridos SEIS (6) meses de la entrada en vigencia” */
  THEN_BEGINS =
    /\b(?:vigencia|aplicacion|efectos?)\s+(?:se\s+)?(?:comenzara|empezara|iniciara|operara|producira)n?\b|\b(?:exigibles?|aplicables?|obligatori[oa]s?|efectiv[oa]s?)\b[^.;]{0,20}\b(?:transcurrid|cumplid|vencid)[oa]s?\b/u;
/** “Prorrógase la vigencia del régimen … hasta el 31 de diciembre de 2027”: how long something else goes on, or that it ends. */
const GOES_ON_LONGER = new RegExp(String.raw`^${LEAD}(?:prorrog|extiend|amplia|renuev|mantien|ratific)[a-z]*se\b`, "u"),
  OF_OTHERS = new RegExp(String.raw`^${LEAD}(?:prorrog|extiend|amplia|renuev|mantien|ratific|suspend|derog|dej)[a-z]*se\b`, "u");
/** “A partir del 1° de mayo de 2027, las empresas deberán …”: the days from which on something in it holds. */
const laterDays = (words: string) =>
  /\ba\s+partir\b/u.test(words) && !OF_OTHERS.test(words)
    ? writtenDates(words).flatMap(({ from, date }) =>
        /(?<!\b(?:contad|computad)[oa]s?\s+)\ba\s+partir\s+del?\s+(?:(?:el\s+)?dia\s+)?$/u.test(words.slice(0, from)) ? [date] : [],
      )
    : [];
/** Whether it names that time: what tells readers of the document that something in it begins on another day. */
function namesWhen(words: string): boolean {
  if (GOES_ON_LONGER.test(words)) return false;
  const said = withoutIdle(words);
  return (
    ANY_BEGINS.test(said) || THEN_BEGINS.test(said) || FROM_ITS_ISSUE.test(said) || writtenDates(said).some(({ from }) => FROM_THEN.test(said.slice(0, from)))
  );
}

/** What of a sentence is the verb and what the time, where it has one of the forms from its first word to its last. */
function formOf({ text, opens }: Sentence, follows: boolean): Partial<Record<string, string>> | undefined {
  const forms = [...FORMS, ...(opens ? [UNNAMED] : []), ...(follows ? GOING_ON : [])];
  return forms.map((form) => text.match(form)?.groups).find((m) => m && GOES_ON.test(m.rest ?? ""));
}
/** Of what is not about the document no other sentence need be looked at twice. */
const SPEAKS_OF_IT = /vig|reg|rige|rija|efect|aplic|oblig|exig|operativ|retro/u;
/** What a text says of the days on which it, as a whole, begins and ceases to apply. */
export function forceOf(text: string, days: Days): Force {
  const { folded, quotations, from, sentences } = readingOf(text),
    signed = days.signature ?? days.promulgation ?? days.publication;
  const own: (Clause & { told: Told | null; strong: boolean })[] = [];
  let other: Clause | null = null,
    open: Clause | null = null,
    /** A part of it has an end of its own, or is left out of the one told: no day is then the last one of all of it. */
    parted: Clause | null = null,
    silent = true,
    apart = false,
    latest: string | null = null,
    titled = false;
  /** The sentence before told when the document begins or ends; or gave an order. */
  let before = false,
    ordered = false;
  const clauseAt = ({ at, text: words }: Sentence, inside = 0): Clause => ({
    raw: clip(original(text, at + inside, words.length - inside).trim(), 300),
    at: at + inside,
  });
  for (const sentence of sentences) {
    const { text: words, of } = sentence,
      underTitle = titled,
      follows = before && !sentence.opens,
      known = sentence.opens || ordered;
    before = false;
    ordered = isOrder(words);
    titled = of === "itself" && TITLE.test(words);
    if (of === "itself" && !within(quotations.open, sentence.at)) {
      for (const day of laterDays(words)) if (!latest || day > latest) latest = day;
      if (PART_LASTS.test(words)) parted ??= clauseAt(sentence);
    }
    const said = saidOfItself(words, { follows, opens: sentence.opens });
    if (titled || (!underTitle && said === null && !SPEAKS_OF_IT.test(words) && !FROM_WHEN_IT_IS.test(words))) {
      // “La suspensión dispuesta en el artículo 1° se extenderá hasta el …”
      if (!titled && of === "itself" && !open && !within(quotations.open, sentence.at) && whatItSaysEnds(words, known)) {
        open = clauseAt(sentence);
        silent = false;
      }
      continue;
    }
    const found = formOf(sentence, follows);
    if (of !== "itself" || within(quotations.open, sentence.at)) {
      // Not its own words, or nobody knows whose: a text that has such a clause is taken for silent by nobody.
      if (found && of !== "changed") other ??= clauseAt(sentence);
      else if (ANY_BEGINS.test(words) || (of === "changed" && speaksOfWhen(words))) silent = false;
      continue;
    }
    const { verb = "", tail = "" } = found ?? {},
      told = found ? toldBy(tail, days, verb) : null;
    if (!told) {
      const unread = said !== null ? hasTimeOfItsOwn(said) : whatItSaysEnds(words, known);
      if (unread) {
        open ??= clauseAt(sentence);
        // Whether that has to do with its beginning nobody here knows either: no day is worked out for it.
        silent = false;
        if (said !== null && mayBegin(said)) other ??= clauseAt(sentence);
        else if (said !== null && !ANY_BEGINS.test(words)) continue;
      }
      if (OF_OTHERS.test(words) && !OF_THIS.test(words)) {
        // It says how long something else goes on, or from when on that is over: of its own beginning, nothing.
        apart ||= !GOES_ON_LONGER.test(words) && namesWhen(words);
        continue;
      }
      // It may say to whom it applies, and nothing of when.
      if (!speaksOfWhen(words) && !(underTitle && hasTime(words))) {
        apart ||= OF_LAW.test(withoutIdle(words)) && namesWhen(words);
        continue;
      }
      if (found && STRONG.test(verb)) own.push({ ...clauseAt(sentence), told, strong: true });
      else other ??= clauseAt(sentence);
      apart ||= namesWhen(words);
      continue;
    }
    apart ||= told.apart || EXCEPTS.test(words);
    // Printed here, but of another time: a day years before the signature is an older text's.
    const old = !!told.begins?.date && !!signed && told.begins.date < addMonths(signed.date, -24),
      start = words.indexOf(verb),
      clause = clauseAt(sentence, start < words.indexOf(tail) ? start : 0);
    own.push({ ...clause, told: old ? null : told, strong: STRONG.test(verb) });
    if (told.limits && !old) open ??= clause;
    // “Con excepción del artículo 3°, la presente regirá hasta el …”
    if (!old && (told.parted || (!told.begins && (told.until || told.lasts) && BUT_A_PART.test(words.slice(0, start))))) parted ??= clause;
    before = !old;
  }
  // Quoted: one sign misread, and the clause is its own.
  if (quotations.closed.some(([start, end]) => start >= from && ANY_BEGINS.test(folded.slice(start, end)))) silent = false;

  // That it is law from some day on goes before from when on it is applied; two different days are none.
  const starts = own.filter(({ told }) => !told || told.begins),
    main = starts.find(({ strong }) => strong) ?? starts[0],
    alike = starts.filter(({ strong }) => strong === main?.strong).every(({ told }) => told?.begins?.date === main?.told?.begins?.date),
    first = main ? { raw: main.raw, at: main.at, ...((alike && main.told?.begins) || UNREAD) } : other && { ...other, ...UNREAD };
  const lasting = own.find(({ told }) => told?.lasts),
    ending = own.find(({ told }) => told?.until);
  return {
    begins: first,
    lasts: lasting && !parted ? { raw: lasting.raw, at: lasting.at, ...lasting.told!.lasts! } : null,
    until: ending && !parted ? { raw: ending.raw, at: ending.at, date: ending.told!.until! } : null,
    open: parted ?? (lasting || ending ? null : open),
    silent: silent && !first,
    apart: apart || starts.some(({ told }) => told?.begins?.date !== main?.told?.begins?.date),
    latest,
  };
}
