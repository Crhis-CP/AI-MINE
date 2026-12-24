/**
 * Argentine instruments' procedure, read from the official gazette text by rules (TASK-0576, TASK-1064; no model, no
 * network): sanción by the legislature, promulgación by the executive, publication in the Boletín Oficial, and entry into
 * force — stated in the text (ar-force.ts), or else computed by the Código Civil y Comercial art. 5 default and labelled
 * as computed. Targets of “Modifícase / Sustitúyese / Derógase … Ley N° X” (ar-targets.ts) become relations.
 */
import { commentPeriod } from "./ar-comments.ts";
import { after, forceOf } from "./ar-force.ts";
import { original } from "./ar-sentences.ts";
import { argentineTargets } from "./ar-targets.ts";
import { clip, lasting, type Lifecycle, type ReadDate, spoken } from "./lifecycle.ts";
import { addDays, foldKeepingPositions, writtenDates } from "./written-dates.ts";

/** The capital cities that head an instrument signed there. */
const PLACE =
  /\b(?:ciudad\s+(?:autonoma\s+)?de\s+buenos\s+aires|buenos\s+aires|salta|(?:san\s+salvador\s+de\s+)?jujuy|rio\s+gallegos|(?:san\s+fernando\s+del\s+valle\s+de\s+)?catamarca|san\s+juan|mendoza|la\s+rioja)\s*,\s*/u;

/**
 * Procedure dates from the text. `publicationDate` is the gazette edition's date (the source's own date for the item).
 * Entry into force: an explicit clause wins; otherwise art. 5 CCyC — “las leyes rigen después del octavo día de su
 * publicación oficial” — with art. 6 counting (the publication day is excluded), so the first day in force is
 * publication + 9 days. That default is returned with basis `legal_default`, never as stated by the text; a clause that
 * cannot be read as a date gives none, nor does one that only `whole` has: there `text` is what is confirmed of it. The
 * rule is for laws and the like: a decision about one company, `particular`, takes effect when it is notified.
 * What a certificate or a contract is said to last says nothing of the act that speaks of it.
 */
export function argentineLifecycle(input: {
  text: string;
  publicationDate: string | null;
  whole?: string;
  particular?: boolean;
  /** Of a draft every deadline for “propuestas” is one for comments; an act that is final has many others. */
  draft?: boolean;
}): Lifecycle {
  const text = input.text.slice(0, 200_000);
  const folded = foldKeepingPositions(text);
  /** The date that stands right behind some words, at most `gap` characters on. */
  const dateBehind = (from: number, gap: number, within = 60) => {
    const [date] = writtenDates(text.slice(from, from + within));
    return date && date.from < gap ? date : null;
  };
  let sanction: ReadDate | null = null;
  const sancionada = folded.match(/\bsancionad[ao]\s*(?:el\s+dia\s+|el\s+|en\s+fecha\s+)?[:.]?\s*/u);
  if (sancionada) {
    const date = dateBehind(sancionada.index! + sancionada[0].length, 5);
    if (date) sanction = { date: date.date, raw: clip(original(text, sancionada.index!, sancionada[0].length + date.to)) };
  }
  if (!sanction) {
    const sala = folded.match(/\bdada\s+en\s+la\s+sala\s+de\s+sesiones[\s\S]{0,300}/u);
    const date = sala && writtenDates(text.slice(sala.index!, sala.index! + sala[0].length)).find(({ from }) => /^a\s+los\s/iu.test(sala[0].slice(from)));
    if (sala && date)
      sanction = {
        date: date.date,
        raw: clip(`${original(text, sala.index!, 40).trim()} … ${original(text, sala.index! + date.from, date.to - date.from)}`, 300),
      };
  }
  let promulgation: Lifecycle["promulgation"] = null;
  const promulgada = folded.match(/\bpromulgad[ao]\s*(de\s+hecho)?\s*(?:el\s+dia\s+|el\s+|en\s+fecha\s+)?[:.]?\s*/u);
  if (promulgada) {
    const date = dateBehind(promulgada.index! + promulgada[0].length, 5);
    if (date) promulgation = { date: date.date, raw: clip(original(text, promulgada.index!, promulgada[0].length + date.to)), tacit: !!promulgada[1] };
  }
  if (!promulgation) {
    // A promulgation decree printed with the law: “Ciudad de Buenos Aires, 08/07/2024 … Promúlgase la Ley N° 27.743”.
    const promulgase = folded.search(/\bpromulgase\b/u);
    if (promulgase >= 0) {
      const from = Math.max(0, promulgase - 1500);
      const header = [...folded.slice(from, promulgase).matchAll(new RegExp(PLACE.source, "gu"))].at(-1);
      const date = header ? dateBehind(from + header.index! + header[0].length, 3, 40) : null;
      if (header && date)
        promulgation = {
          date: date.date,
          raw: clip(`${original(text, from + header.index!, header[0].length + date.to)} … ${original(text, promulgase, 10)}`),
          tacit: false,
        };
    }
  }
  const publication = input.publicationDate ? { date: input.publicationDate, raw: input.publicationDate } : null;
  let signature: ReadDate | null = null;
  const heading = folded.slice(0, 600).match(PLACE);
  if (heading) {
    const date = dateBehind(heading.index! + heading[0].length, 3, 40);
    if (date) signature = { date: date.date, raw: clip(original(text, heading.index!, heading[0].length + date.to)) };
  }

  const days = { publication, signature, promulgation, sanction },
    { begins: first, lasts, until, open, silent, apart, latest } = forceOf(text, days);
  let vigencia: Lifecycle["vigencia"] = null,
    begins: Lifecycle["begins"] = null,
    validity: Lifecycle["validity"] = null;
  if (first?.date) vigencia = { date: first.date, raw: first.raw, at: first.at, basis: first.how ? "counted" : "stated", how: first.how };
  else if (first) begins = { raw: first.raw, at: first.at, zh: first.zh, by: first.by };
  // The default holds where the text is silent, not where it says something these rules do not understand.
  else if (
    publication &&
    !input.particular &&
    silent &&
    (input.whole === undefined || input.whole === input.text || forceOf(input.whole.slice(0, 200_000), days).silent)
  )
    vigencia = { date: addDays(publication.date, 9), raw: publication.raw, at: 0, basis: "legal_default", how: null };
  if (until) validity = { raw: until.raw, at: until.at, zh: `有效到 ${spoken(until.date)}`, until: until.date, how: null };
  else if (lasts) {
    // Its last day is told where the first one is written, or counted from what is; not from the day a silent text begins.
    const since = lasts.since ? lasts.since.date : vigencia?.basis === "legal_default" ? null : (vigencia?.date ?? null);
    // CCyC art. 6: the day it is counted from is none of them, months and years go from date to date.
    validity = {
      raw: lasts.raw,
      at: lasts.at,
      ...lasting(lasts.n, lasts.unit, since && after(since, lasts.n, lasts.unit), "按阿根廷《民商法典》第6条的数法，起算那天不算，数满的那天是最后一天"),
    };
  } else if (open) validity = { ...open, zh: null, until: null, how: null };

  const comment = commentPeriod(text, publication, input.draft ?? false),
    others = !!vigencia && (apart || (latest !== null && latest > vigencia.date));
  return { sanction, promulgation, signature, publication, vigencia, begins, apart: others, validity, comment, targets: argentineTargets(text) };
}
