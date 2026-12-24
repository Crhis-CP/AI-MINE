/**
 * Until when anyone may comment, and where to, as an Argentine text says it (TASK-1064). Pure. A draft is put up for
 * comments, and so is the report on a project; the “observaciones” a final act asks of its licensees are something else.
 * A day counts only where opinions are handed in or received by it, and not where somebody registers to speak or a file
 * can be read; of two different days nobody here can say which is meant, and none is told.
 */
import { COUNT, type Counted, countOf, original, readingOf } from "./ar-sentences.ts";
import { clip, type Lifecycle, type ReadDate, spoken } from "./lifecycle.ts";
import { addDays, writtenDates } from "./written-dates.ts";

const COMMENTS = "(?:opiniones|propuestas|observaciones|comentarios|consultas|aportes|sugerencias)",
  HANDED_IN = String.raw`(?:(?:podran?|deberan?)\s+(?:ser\s+)?(?:present|remit|envi|formul|ingres|canaliz|efectu|realiz|dirig|expres)[a-z]*|se\s+(?:reciben|recibiran?|recepcionaran?|presentaran?)|seran?\s+(?:recibid|recepcionad|admitid)[ao]s)`,
  LEAD = String.raw`^(?:(?:[a-z]|\d{1,2})\s*[).°º-]+\s*)?`,
  EVERYBODY = String.raw`(?:la\s+(?:ciudadania|comunidad|poblacion)|el\s+publico|los\s+interesados|(?:las|toda|cualquier)\s+personas?|todos\s+los\s+(?:interesados|habitantes))`,
  /** What opens the consultation itself: “Habilítese la recepción de …”, “Sométese a consulta pública …”, “Convócase a la ciudadanía …”, “Invítase a presentar opiniones …”. */
  OPENS = new RegExp(
    String.raw`${LEAD}(?:(?:habilit|abr|dispon|convoc|inici|orden|declar|fij|establec|recib)[a-z]*se\s+(?:abiert[oa]\s+)?(?:en\s+${COUNT}\s*dias\s+(?:(?:habiles|corridos)\s+)?)?(?:(?:a|por)\s+)?(?:(?:el|la|un|una)\s+)?(?:plazo\s+(?:de|para)\s+(?:la\s+)?)?(?:apertura|inicio|instancia|recep|consulta|participacion|procedimiento\s+de\s+(?:consulta|participacion|elaboracion)|${COMMENTS})` +
      String.raw`|(?:somet|pon|pong)[a-z]*se\s+(?:a|en)\s+(?:la\s+)?(?:consulta|participacion|elaboracion|consideracion|disposicion)\b|(?:convoc|invit|llam)[a-z]*se\s+a\s+(?:${EVERYBODY}|(?:present|remit|envi|formul|realiz)ar\s+(?:(?:sus?|las|los)\s+)?${COMMENTS})\b)`,
    "u",
  ),
  /** How a sentence begins that calls for them where a draft is put up; not “La Secretaría evaluará las opiniones recibidas dentro de los …”. */
  CALLS = [
    String.raw`(?:habilit|convoc|invit|abr|llam|fij|establec|dispon|recib)[a-z]*se\b`,
    String.raw`(?:${EVERYBODY}|quienes)\b[^.;]{0,120}?\bpodran?\b`,
    String.raw`(?:(?:las|los|dich[oa]s|tales)\s+)?${COMMENTS}\b[^.;]{0,160}?\b${HANDED_IN}`,
    String.raw`el\s+(?:plazo|periodo|termino)\s+(?:para|de)\s+(?:la\s+)?(?:presenta|recep|remi|formula|recibir|consulta)[a-z]*\b`,
    String.raw`la\s+(?:consulta\s+publica|recepcion\s+de)\b`,
  ].map((form) => new RegExp(LEAD + form, "u")),
  ABOUT_THEM = new RegExp(String.raw`\b(?:${COMMENTS}|consulta\s+publica|participacion\s+(?:ciudadana|publica))\b`, "u"),
  /** One draft, or the report on one project, that exists: what the public is asked about; not “un proyecto”, nor each one to come. */
  THE = String.raw`\b(?:el|los|del|al|dich[oa]s?|citad[oa]s?|mencionad[oa]s?|referid[oa]s?|present[ea]s?)\s+`,
  ANNEXED = String.raw`(?:de\s[^.;]{0,160}?\b)?que\s+(?:se\s+[a-z]+\s+)?como\s+(?:sub)?anexos?`,
  THE_DRAFT = new RegExp(
    String.raw`${THE}(?:ante)?(?:proyecto\s+(?:normativo|de\s+(?:ley|decreto|resolucion|disposicion|ordenanza|modificacion|reglament\w+|norma\w*)|${ANNEXED})|proyectos\s+${ANNEXED})\b`,
    "u",
  ),
  THE_REPORT = new RegExp(String.raw`${THE}(?:informe|estudio)s?\s+de\s+impacto\s+ambiental\b`, "u"),
  /** Which one, by the name of the project or of its company: “del Proyecto Minero “Río Claro””, “presentado por Minera Ejemplo S.A.”. */
  BY_NAME =
    /\b(?:proyectos?|minas?|plantas?|yacimientos?|canteras?|obras?|empresas?|firmas?|sociedad|denominad[oa]s?|presentad[oa]s?\s+por)\s+(?:(?:miner|lit[ií]fer|aur[ií]fer|cupr[ií]fer|metal[ií]fer|ejecutiv)[a-z]*\s+|denominad[oa]s?\s+|de\s+(?:litio|cobre|oro|plata|explotaci[oó]n|exploraci[oó]n)\s+){0,3}/giu,
  A_NAME = /^["“”«'‘(]*[\p{Lu}\d]/u,
  NO_NAME =
    /^["“”«'‘(]*(?:proyectos?|el|la|los|las|en|de|del|por|para|con|que|y|o|a|al|ante|se|su|sus|sera|seran|dentro|durante|hasta|desde|titular|interesad|concesionari|administrad|solicitante|proponente|responsable|minero|minera|categoria|tipo|clase|secretaria|subsecretaria|direccion|ministerio|provincia|autoridad|etapa|una?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|quince|veinte|treinta)\b/iu,
  /** “que se elabore”, “que presenten los titulares”: a rule for all that are still to come. */
  STILL_TO_COME =
    /(?<!\bpara\s)\bque\s+(?:se\s+|en\s+(?:lo|el)\s+\S+\s+)?(?:elabor|dict|prepar|impuls|emit|present|somet|propong|promuev|tramit)(?:e|en|a|an)\b|\bde\s+que\s+se\s+trate\b|\b(?:cada|tod[oa]s?)\s+(?:informe|estudio|proyecto|anteproyecto)/u,
  THE_SAME = /\b(?:dich[oa]|mencionad[oa]|citad[oa]|referid[oa])\s+(?:informe|estudio|proyecto|anteproyecto|documento)\b/u,
  /** Whom a final act asks as part of their duties. */
  NOT_EVERYBODY =
    /\b(?:las\s+(?:empresas|provincias|firmas|jurisdicciones)|los\s+(?:municipios|titulares|concesionarios|permisionarios|operadores|productores|proveedores|prestadores|organismos))\b/u,
  BIDDING =
    /\b(?:pliegos?|licitacion|concursos?|ofertas?|oferentes?)\b|\bpropuestas?\s+(?:de\s+(?:proyectos?|inversion|obras?|trabajo|servicios?|financiamiento)|tecnic|economic)/u,
  UNTIL = /\bhasta\s+(?:las?\s+[\d:.]+\s*(?:horas?|hs?\.?)?\s+del?\s+)?(?:el\s+)?(?:dia\s+)?(?=\d)/gu,
  /** “entre el 10 de noviembre de 2026 y el 10 de diciembre de 2026” */
  BETWEEN = /\bentre\s+(?:el\s+)?(?:dia\s+)?(?=\d)/gu,
  /** What else has a day in such a sentence, and what is done with an opinion. */
  SOMETHING_ELSE =
    /\b(?:inscri|registr|anot|acredit|empadron|disponib|consultars|consultad|descarg|acced|exhib|publicad|publicars|retir|asist|orador|expon|elev|evalu|analiz|dictam|resolv|respond|contest)[a-z]*/gu,
  HANDING_IN = /\b(?:present|remit|envi|formul|canaliz|expres|recib|recep|admit|admis)[a-z]*/gu,
  /** Where the clause begins in which the day stands. */
  CLAUSE = /(?:[,:]|\s(?:y|e|que|cuy[oa])\s)(?!.*(?:[,:]|\s(?:y|e|que|cuy[oa])\s))/u,
  WITHIN = new RegExp(String.raw`${COUNT}\s*dias\b(?<working>\s+(?:habiles|laborables))?(?<behind>[^.;]{0,120})`, "gu"),
  /** “… para la inscripción”, “… de recibidas”: what an authority does with them in so many days. */
  FOR_SOMETHING_ELSE =
    /^(?:[^,.;]{0,40}?\bpara\s+(?:(?:la|el|su)\s+)?(?:inscri|registr|evalu|analiz|elev|dictam|resol|contest|respond)|(?:\s+(?:corridos|administrativos))*\s*,?\s*(?:(?:contad|computad)[oa]s?\s+)?(?:de|desde|posteriores\s+al?|a\s+partir\s+de)\s+(?:(?:su|la|el)\s+)?(?:recib|recep|finaliz|conclu|cerrad|cierre|vencimiento|presentad))/u,
  /** An invitation to them is none to the public. */
  AUTHORITIES = /\ba\s+(?:las|los)\s+(?:provincias|municipios|municipalidades|jurisdicciones|organismos|ministerios|autoridades)\b/u,
  FROM_PUBLICATION =
    /^(?:\s+(?:corridos|administrativos))?\s*,?\s*(?:(?:contad|computad)[oa]s?\s+)?(?:siguientes\s+(?:a|al)|posteriores\s+(?:a|al)|desde|a\s+partir\s+de|de)\s+(?:de\s+)?(?:(?:la\s+fecha|el\s+dia|dia|el)\s+)*(?:(?:siguiente|posterior)\s+(?:a|al\s+de)\s+)?(?:de\s+)?(?:su\s+publicacion|la\s+publicacion(?!\s+(?:del|de)\s+(?!la\s+presente|presente|est[ae]\s)))\b/u,
  ADDRESSES = /https?:\/\/[^\s<>"”'),;]+|www\.[^\s<>"”'),;]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu;

/** The report on one project, told by its name behind it. `bare`: the same words without accents, capitals and quotations. */
function namesReport(bare: string, words: string): boolean {
  const report = bare.search(THE_REPORT),
    behind = report < 0 ? "" : words.slice(report);
  return [...behind.matchAll(BY_NAME)].some(({ 0: lead, index }) => {
    const name = behind.slice(index + lead.length, index + lead.length + 40);
    return A_NAME.test(name) && !NO_NAME.test(name.normalize("NFD").replace(/\p{M}/gu, ""));
  });
}

/** Whether it is opinions that the time in a sentence is for, by the words that lead up to it. */
function isForThem(before: string): boolean {
  const clause = before.slice(before.search(CLAUSE) + 1),
    last = (form: RegExp) => [...clause.matchAll(form)].at(-1)?.index ?? -1;
  return last(HANDING_IN) >= last(SOMETHING_ELSE);
}

type Period = NonNullable<Lifecycle["comment"]>;
export function commentPeriod(text: string, publication: ReadDate | null, draft: boolean): Lifecycle["comment"] {
  const { bare, from, sentences } = readingOf(text),
    found: Period[] = [];
  if (!from) return null;
  for (const { at, text: words, of } of sentences) {
    if (of !== "itself" || BIDDING.test(words) || !ABOUT_THEM.test(words) || STILL_TO_COME.test(words)) continue;
    const before = bare.slice(from, at),
      draftAt = THE_DRAFT.test(words) || (draft && THE_DRAFT.test(before)),
      named =
        draftAt ||
        namesReport(words, text.slice(at, at + words.length)) ||
        (THE_SAME.test(words) && (THE_DRAFT.test(before) || namesReport(before, text.slice(from, at))));
    const opens = OPENS.test(words) && !NOT_EVERYBODY.test(words) && named;
    if (!opens && !(draft && draftAt && !AUTHORITIES.test(words) && CALLS.some((form) => form.test(words)))) continue;
    const whole = original(text, at, words.length),
      clause = { raw: clip(whole, 300), at, where: [...new Set((whole.match(ADDRESSES) ?? []).map((one) => one.replace(/[.,]+$/u, "")))].slice(0, 5) };
    /** Each time that is named behind such words and is one for opinions. */
    const behind = (lead: RegExp) =>
      [...words.matchAll(lead)].flatMap(({ 0: said, index }) => (isForThem(words.slice(0, index)) ? [words.slice(index + said.length)] : []));
    for (const rest of behind(UNTIL)) {
      const [last] = writtenDates(rest);
      if (last?.from === 0) found.push({ ...clause, zh: `意见收到 ${spoken(last.date)}`, from: null, until: last.date, how: null });
    }
    for (const rest of behind(BETWEEN)) {
      const [first, second] = writtenDates(rest);
      if (first?.from === 0 && second && /^\s+y\s+(?:el\s+)?(?:dia\s+)?$/u.test(rest.slice(first.to, second.from)))
        found.push({ ...clause, zh: `意见收到 ${spoken(second.date)}`, from: first.date, until: second.date, how: null });
    }
    if (found.some((one) => one.at === at)) continue;
    const spans = [...words.matchAll(WITHIN)].map(({ 0: said, groups, index }) => ({
      n: countOf(groups as Counted),
      working: !!groups!.working,
      behind: groups!.behind!,
      ours: isForThem(words.slice(0, index + said.indexOf("dias"))) && !FOR_SOMETHING_ELSE.test(groups!.behind!),
    }));
    // Of two spans of time in one sentence nobody here can say which is meant.
    const [only, ...more] = spans;
    if (!only?.n || more.length || !only.ours) continue;
    const { n, working } = only,
      published = FROM_PUBLICATION.test(only.behind),
      counted = published && publication && !working ? addDays(publication.date, n) : null;
    found.push({
      ...clause,
      zh: `${published ? "公布后 " : ""}${n} ${working ? "个工作日" : "天"}内可以提意见`,
      from: published ? (publication?.date ?? null) : null,
      until: counted,
      how: counted && `推算：原文只写 ${n} 天，从公布那天算起`,
    });
  }
  const [first] = found;
  return first && found.every(({ zh, until }) => (until && first.until ? until === first.until : zh === first.zh)) ? first : null;
}
