/**
 * What an Argentine document says of itself (TASK-1064). Pure. There are more ways to say that something ends, or on what
 * it depends, than anybody can list. So a sentence about the document that has any word of time, of an end or of a
 * condition is either understood to its last word (ar-force.ts), or known to tell the time of something else, or nobody
 * here has read it, and that is what readers are told.
 */
import { INSTRUMENTS } from "./ar-instruments.ts";
import { ACT, ALL_OF, ITSELF } from "./ar-sentences.ts";
import { writtenDates } from "./written-dates.ts";

/** Verbs that say of anything at all that it begins to be law. */
export const BEGINS = String.raw`(?:entr(?:(?:ar)?an?|en?)\s+(?:en\s+(?:plena\s+)?(?:vigencia|vigor)|a\s+regir)|(?:(?:comenz|empez|inici)aran?|comien[zc][ae]n?|empie[zc][ae]n?|inici[ae]n?)\s+(?:a\s+(?:regir|aplicarse|(?:tener|surtir|producir)\s+(?:sus\s+|plena\s+)?(?:vigencia|efectos?))|su\s+(?:vigencia|aplicacion))|(?:cobrar|adquirir|tomar)an?\s+(?:plena\s+)?(?:vigencia|vigor|eficacia))\b`,
  /** “se mantendrá vigente”, “permanecerá en vigencia”, “conservará su vigencia”, “manteniéndose vigente” */
  STAYS = String.raw`(?:(?:se\s+)?(?:(?:manten|permanec|continu|segu|conserv)[a-z]*ran?|mantienen?)|(?:manteniendo|permaneciendo|continuando|conservando)(?:se)?)\s+(?:(?:en|su|con)\s+)?(?:plena(?:mente)?\s+)?(?:vigentes?|vigencia|vigor|validez)`,
  RULES = String.raw`(?:regiran?|rigen?|rijan?|(?:tendran?|tienen?|tengan?)\s+(?:plena\s+|una\s+)?(?:vigencia|vigor|validez|duracion)(?:\s+(?:retroactiv[oa]|inicial))?|estaran?\s+(?:vigentes?|en\s+(?:plena\s+)?(?:vigencia|vigor))|${STAYS})\b`,
  /** What is said as well of one rule, of a tax or a form: from when on it is applied. */
  WORKS = String.raw`(?:(?:tendran?|tienen?|tengan?|surtiran?|surt[ae]n?|produciran?|produ(?:c|zc)[ae]n?)\s+(?:sus\s+)?(?:plenos?\s+)?efectos?(?:\s+(?:retroactivos?|juridicos?|legales))*|(?:seran?|sean?|son|es|resultaran?|resultan?)\s+(?:de\s+(?:aplicacion|cumplimiento\s+obligatorio)|aplicables?|obligatori[oa]s?|exigibles?|operativ[oa]s?|efectiv[oa]s?)|se\s+(?:aplicaran?|apli(?:c|qu)[ae]n?|haran?\s+efectiv[oa]s?))\b`,
  /** “vencerá el 31 de diciembre de 2027”, “caducará a los DOS (2) años” */
  EXPIRES = String.raw`(?:venc(?:e|a)|caduca|expira|finaliza|termina|conclu(?:ye|i))(?:n|ran?)?\b(?:\s+(?:automaticamente|indefectiblemente|de\s+pleno\s+derecho|su\s+vigencia))*`;

/** “…, que es de orden público, …”, “…, junto con sus anexos, …”: nothing that makes it only part of the document. */
export const ASIDE = String.raw`(?:\s*,\s*(?:que\s+(?:es|reviste|tiene)\s+(?:de\s+|el\s+)?(?:caracter\s+(?:de\s+)?)?orden\s+publico|(?:incluid[oa]s?|(?:junto\s+)?con)\s+(?:todos\s+)?sus\s+(?:respectivos\s+)?anexos)\s*,)?`,
  /** A number, the name of the clause, the exception before the rule, “Establécese que”. */
  LEAD = String.raw`(?:(?:[a-z]|\d{1,2})\s*[).°º-]+\s*)?(?:(?:de\s+la\s+)?(?:entrada\s+en\s+vig(?:encia|or)|vigencia(?:\s+(?:y\s+aplicacion|de\s+la\s+ley))?|aplicacion|plazo(?:\s+de\s+vigencia)?|(?:disposicion(?:es)?|clausulas?)\s+(?:final|transitoria|general|complementaria)(?:es|s)?)\s*[:–—-]+\s*)?(?:(?:con\s+(?:la\s+)?(?:sola\s+)?excepcion|a\s+excepcion|salvo|excepto|sin\s+perjuicio|no\s+obstante)\b[^.;]{0,300}?,\s*|(?:asimismo|ademas|en\s+consecuencia|por\s+ello)\s*,?\s*)?(?:(?:(?:establece|dispone|determina|fija|aclara|resuelve|decreta|senala)(?:se|r)?|hagase\s+saber|dejase\s+(?:establecido|aclarado|constancia(?:\s+de)?))\s+que\s+)?`,
  WITH_ANNEXES = String.raw`(?:\s+y\s+(?:sus?|el|los)\s+(?:respectivos\s+)?anexos?(?:\s+(?:[ivxl]+|\d+)\b)?)?`,
  /** “La resolución”, “la medida” alone may be one that the sentence before speaks of, and is nobody's here. */
  SUBJECT = `(?:${ALL_OF})?${ITSELF}${WITH_ANNEXES}`,
  /** “la fecha de entrada en vigencia de la presente” */
  ITS_START = String.raw`(?:(?:la|el)\s+)?(?:(?:fecha|plazo|termino|periodo|lapso)\s+de\s+(?:la\s+)?)?(?:(?:entrada|puesta)\s+en\s+|(?:inicio|comienzo)\s+de\s+(?:la\s+)?)?(?:vigencia|vigor|aplicacion)\s+(?:del|de)\s+(?:${ALL_OF})?${ITSELF}`,
  ITS_EFFECTS = String.raw`los\s+efectos\s+(?:del|de)\s+${ITSELF}`;

const NO_VERB = String.raw`(?:para|otra|cualquiera|primera|tercera|fuera|obra|minera|manera|hora|compra|cantera|cartera|carretera|frontera|madera|ladera|[a-z]*tura)\b`;
/** A verb as these texts have it: “será”, “tendrán”, “rige”, “se dicta”, “no implica”. */
export const VERB = String.raw`(?:(?:solo|solamente|unicamente|recien|asimismo|tambien|igualmente)\s+)*(?:(?:no|se)\s+[a-z]+|(?!${NO_VERB})[a-z]+ran?\b|(?:rigen?|surten?|tienen?|es|son|quedan?|entran?|comienzan?|empiezan?|caducan?|vencen?|expiran?|finalizan?|mantienen?|continuan?|pierden?|cesan?|dependen?|requieren?|subsisten?|perduran?|dejan?|agotan?)\b)`;

/** What has days of its own without being law: a certificate, a contract, the term for a filing. */
const THINGS =
  "(?:certificad|constanci|permis|autorizacion|licenci|inscripcion|contrat|conveni|acuerd|actas?\\b|poliza|segur|garanti|concesion|habilitacion|designacion|credencial|matricul|registro|mandat|plazo|termino|oferta|solicitud)";

const FIRST = `(?:${SUBJECT}(?:(?<!\\bpresentes?)|(?=\\s*,|\\s+${VERB}))|${ITS_START}|${ITS_EFFECTS})`,
  TIMES = "(?:vigencia|vigor|validez|eficacia|duracion|efectos|aplicacion|exigibilidad|operatividad|obligatoriedad)",
  /** Between a verb and the document that it is said of: no other subject, and nothing that only happens to name the document. */
  STRAIGHT = String.raw`(?:\s+(?!(?:el|la|los|las|una?|al?|del?|que|durante|desde|hasta|en|con|por|para|bajo|segun|conforme|mediante|sobre|tras)\b)[a-z]+){0,4}`,
  /** Each up to where that begins which is said of the document. */
  ABOUT = [
    // “La presente resolución …”, “La vigencia de la presente …”
    String.raw`^${LEAD}${FIRST}(?=[\s,]|$)`,
    // “La efectiva aplicación de la presente …”, “La implementación de la presente quedará supeditada a …”
    String.raw`^${LEAD}(?=(?:(?:la|el|los|plena|efectiva|total|plazo|termino|periodo|fecha|inicio|comienzo|entrada|puesta|en|de)\s+){0,6}(?:${TIMES}\s+(?:del|de)\s+(?:${ALL_OF})?${ITSELF}|(?:implementacion|ejecucion)\s+(?:del|de)\s+${ITSELF}\s+(?:qued|est|se\s+encuentr)[a-z]*\s))`,
    // “Su vigencia …”
    String.raw`^(?:(?:asimismo|ademas)\s*,?\s*)?(?:su|dicha|la\s+referida)\s+(?:plazo\s+de\s+)?(?:vigencia|validez|duracion)\b`,
    // “Quedará sin efecto la presente …”, “Derógase la presente …”
    String.raw`^${LEAD}(?=(?:${VERB}|(?:derog|abrog|revoc|suspend|dej)[a-z]*se)${STRAIGHT}\s+${FIRST})`,
    // “Fíjase en SEIS (6) meses el plazo de vigencia de la presente”, “Limítase la aplicación de la presente …”
    String.raw`^${LEAD}(?=(?:fij|establec|determin|dispon|estipul|senal|limit|acot|restring|suspend|interrump|prorrog|extiend|ampli|renuev|posterg|difier|condicion|supedit|sujet|subordin)[a-z]*se\s[^.;]{0,160}?\b(?:${TIMES}\s+(?:del|de)|(?:vigencia|validez|duracion|caducidad|vencimiento)\b[^.;]{0,80}?\s(?:para|al?))\s+(?:${ALL_OF})?${ITSELF})`,
    // “Facúltase a la Secretaría a prorrogar la vigencia de la presente …”
    String.raw`^${LEAD}(?=(?:autori[cz]|facult|deleg|encom)[a-z]*se\s[^.;]{0,160}?\b(?:prorrogar|extender|ampliar|suspender|limitar|renovar|dejar\s+sin\s+efecto|derogar)\s+(?:(?:la|el|los)\s+)?(?:(?:plazo|termino)\s+de\s+(?:la\s+)?)?(?:${TIMES}\s+(?:del|de)\s+)?(?:${ALL_OF})?${ITSELF})`,
  ].map((form) => new RegExp(form, "u")),
  /** “Hasta tanto …, la presente no regirá”, “A partir del … quedará sin efecto la presente”: what stands before counts as well. */
  BEHIND_OTHER_WORDS = new RegExp(
    String.raw`^[^.;]{0,400}?(?:(?:,|\bque)\s+(?:${SUBJECT}|${ITS_START})${ASIDE}\s+${VERB}|\b(?:${RULES}|${EXPIRES}|quedan?(?:ran?)?|cesan?(?:ran?)?|perderan?|pierden?|dejan?(?:ran?)?\s+de)${STRAIGHT}\s+${FIRST})`,
    "u",
  ),
  /** “La vigencia será de …”, with nobody named whose. */
  THE_TERM = String.raw`(?:la|el)\s+(?:(?:plazo|termino|periodo|lapso)\s+de\s+(?:la\s+)?)?(?:vigencia|validez|duracion)(?=\s+${VERB})`,
  /** Behind a sentence that says when the document begins: “Regirá hasta el …”, “La misma caducará …”, “La medida …”. */
  GOES_ON = new RegExp(
    String.raw`^(?:(?:asimismo|ademas)\s*,?\s*)?(?:(?:la\s+misma|el\s+mismo|est[ae]|dich[oa]\s+[a-z]+|(?:la|el)\s+${ACT})\s+(?=${VERB})|${THE_TERM}|(?=${VERB}))`,
    "u",
  ),
  /** At the head of an article, with nobody named: “Tendrá vigencia hasta el …”. */
  OF_NOBODY = new RegExp(
    String.raw`^(?=${LEAD}${THE_TERM}|(?:no\s+)?(?:${RULES}|${EXPIRES}|quedaran?\s+sin\s+efecto)\s+(?!(?:el|la|los|las|una?|tod[oa]s?|dich[oa]s?|cualquier)\b))(?!.*\b(?:el|la|los|las|cada)\s+${THINGS})`,
    "u",
  );
const ENUMERATED = new RegExp(String.raw`^\s*,.*?\s(?=${VERB})`, "u");
/** What a sentence says of the document itself, from the first word on that says something; null where it is not about it. */
export function saidOfItself(words: string, { follows, opens }: { follows: boolean; opens: boolean }): string | null {
  for (const form of [...ABOUT, ...(follows ? [GOES_ON] : []), ...(opens ? [OF_NOBODY] : [])]) {
    const found = words.match(form);
    // “La presente resolución, el Anexo I y los formularios regirán …”: up to its verb it is all one subject.
    if (found) return words.slice(found[0].length).replace(ENUMERATED, "").trim();
  }
  return BEHIND_OTHER_WORDS.test(words) ? words : null;
}

/** A number as these texts write it: “TREINTA (30)”, “30 (treinta)”, “dos”. */
const DIGIT_WORD =
    "(?:una?|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieci[a-z]+|veint[a-z]+|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien(?:to)?|[a-z]+cientos)",
  SO_MANY = String.raw`(?:\d{1,4}(?:\s*\([a-z ]{2,40}\))?|${DIGIT_WORD}(?:\s+(?:y\s+)?${DIGIT_WORD}){0,3}(?:\s*\(\s*\d{1,4}\s*\))?)`,
  UNIT = "(?:horas?|dias?|semanas?|mes(?:es)?|bimestres?|trimestres?|semestres?|anos?|ejercicios?|campanas?|temporadas?)",
  NAMED_ACT = String.raw`(?:(?:la|el|los|las|tod[oa]s?|cualquier|dich[oa]s?)\s+)+(?!(?:present|mism)[a-z]*\b)[a-z]`;
/** “… y otórgase un plazo de …”: the words behind it are about something else. */
const ANOTHER_ORDER = /(?:,|\by|\be)\s+[a-z]+[aei]n?se\b/u,
  /** “… y el plazo para la inscripción vencerá el …”: so is what something else is said to do. */
  ANOTHER_THING = /(?:,|\by|\be)\s+(?:el|la|los|las)\s+(?!(?:present|mism)[oae]s?\b|(?:vigencia|efectos?|aplicacion|medida)\b)[a-z]+\s[^,]*/gu,
  AND = String.raw`\s*,?\s*\b(?:y|e|pero|aunque)\s+(?=${VERB}|(?:sus?|dich[oa])\s|la\s+misma\b|el\s+mismo\b)`,
  NOT_ITS_OWN = [
    // “… crea el Certificado de Proveedor Minero, que será emitido por … y tendrá una vigencia de UN (1) año”
    String.raw`\b(?:el|la|los|las|una?|dich[oa]s?|cada)\s+(?!plazo|termino)${THINGS}(?:.*?\bque\s+(?:se\s+)?[a-z]+ran?\b.*$|.*?(?=${AND}|$))`,
    // “… quedando sin efecto la Resolución …”, “… y caducarán los permisos …”
    String.raw`\b(?:quedan?(?:do|ran?)?|seran?|deja(?:ndo|ran?)?)\s+(?:sin\s+efecto|derogad[oa]s?|abrogad[oa]s?)\s*,?\s*(?:a\s+partir[^,]{0,80},?\s+)?${NAMED_ACT}.*?(?=${AND}|$)`,
    // “…, con excepción del artículo 3°, que regirá …”, “…, conforme lo previsto en el artículo 5° del …”
    String.raw`\b(?:(?:con\s+(?:la\s+)?(?:sola\s+|unica\s+)?(?:excepcion|salvedad)|a\s+excepcion|salvo|excepto|exceptuand[a-z]+|sin\s+perjuicio)(?!\s+que\b)|(?:conforme|segun|de\s+(?:conformidad|acuerdo)|en\s+(?:los\s+terminos|virtud)))\b.*?(?=${AND}|$)`,
    // “… a los procedimientos iniciados durante el año 2026”, “… a los titulares sujetos a la Ley …”
    String.raw`\b[a-z]+[ai]d[oa]s\s+(?:con\s+(?:anterioridad|posterioridad)|antes|despues|hasta|durante|desde|a\s+partir|entre|en|por|dentro)\b[^,]*?(?=${AND}|,|$)`,
    String.raw`(?<!\b(?:qued|est|encuentr|hall|result|permanec|ser|son)[a-z]*\s+(?:[a-z]+mente\s+)?)\bsujet[oa]s\s+(?:al?|del?)\b`,
    // The day of another act: “la Resolución N° 5/2020 del 3 de marzo de 2020”.
    String.raw`\b(?:${INSTRUMENTS}[^,;]{0,40}?|de\s+)(?:de\s+)?fecha\s+(?:\d{1,2}\s*[°º]?\s+de\s+[a-z]+\s+del?\s+\d{4}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})`,
  ].map((form) => new RegExp(form, "gu")),
  PARTS = new RegExp(String.raw`${AND}|\s*,\s*(?=${VERB})`, "u");
const AT_FIRST = String.raw`^(?:(?:asimismo|tambien|igualmente|ademas)\s+)*`,
  FOR_A_TIME = "(?:transitori|temporari|temporal|provisori|provisional|experimental)[a-z]*",
  /** What is done with a document, or against it, and what it is said not to do: whatever time that has is not its own. */
  HARMLESS = [
    String.raw`(?:(?:deben?|pueden?|deberan?|podran?|habran?\s+de|seran?|es|son|se)\s+)*(?:ser\s+)?(?:reglament|comuni[cq]|notifi[cq]|publi[cq]|registr|refrend|exhib|difund|remit|gir|protocoli[cz]|incorpor|agreg|archiv|transcri|inscri|insert|anex|adjunt|recurr|impugn|apel|at(?:i?)end|imput|afront|financi|solvent|inform)[a-z]*\b`,
    String.raw`no\s+(?:se\s+)?(?:implic|gener|represent|irrog|import|ocasion|constitu|alter|modific|cre[ae]|afect|enerv|exim|autoriz|obst|exclu|dar?a?\s+lugar|compromet|signific|supon|rehabilit|reabr|habilit|otorg|conf[ie]|reconoc|exting|suspend|interrump|prorrog|renuev|reempla|sustitu|derog|abrog|anul|revoc|perjudic|limit)[a-z]*\b`,
    // “… deroga la Resolución …”, “… prorroga hasta el … el plazo para …”; not “… modifica transitoriamente, hasta el …, la Resolución …”
    String.raw`(?:derog|abrog|reempla[cz]|sustitu|modific|complement|rectific|prorrog|extiend|amplia|revo[cq]|anul)(?:a|e|ye|u|ue|i)?(?:n|ran?)?\s(?!\s*,?\s*(?:(?:en|de)\s+(?:forma|manera|modo)\s+)?${FOR_A_TIME})`,
    String.raw`(?:(?:agota|finaliza|concluye|cierra)\s+(?:la|las|el)\s+(?:via|instancia|actuaciones|tramite|procedimiento)|pone\s+fin|pondra\s+fin|causa\s+estado)\b`,
  ].map((form) => new RegExp(AT_FIRST + form, "u")),
  /** “… será remitida a la Legislatura para su ratificación” */
  FOR_A_YES = /\bpara\s+su\s+(?:posterior\s+|debida\s+|correspondiente\s+)?(?:aprobacion|ratificacion|homologacion|convalidacion|autorizacion|tratamiento)\b/u,
  /** What it is about, and for whom it is: only a plain limit in time counts there. */
  TELLS_WHAT = new RegExp(
    String.raw`${AT_FIRST}(?:no\s+)?(?:(?:tiene|tendra|persigue|lleva)\s+(?:como\s+|por\s+|el\s+)*(?:objeto|objetivo|finalidad|fin|proposito|alcance)\b|(?:regula|establece|aprueba|crea|fija|dispone|determina|reglamenta|comprende(?:ra)?|alcanza(?:ra)?|abarca(?:ra)?|contiene|incluye|busca|procura|promueve|se\s+(?:dicta|emite|funda|fundamenta|sustenta|encuadra|enmarca|ajusta|refiere))\b|(?:${RULES}|${WORKS})\s+(?:(?:solo|solamente|unicamente|exclusivamente)\s+)?(?:(?:al?|en)(?!\s+(?:(?:el|un|los?|la)\s+)?(?:tanto|plazo|termino|periodo|lapso|${UNIT}|${SO_MANY}\s*${UNIT})\b)|para|sobre|respecto)\b)`,
    "u",
  ),
  /** “… tendrá efectos retroactivos al 1° de octubre de 2026”: from when on, which has its own note. */
  STARTS = new RegExp(
    String.raw`${AT_FIRST}(?<not>no\s+)?(?:(?:recien|solo|solamente|unicamente)\s+)*(?:${BEGINS}|(?<!\bno\s+)(?:${RULES}|${WORKS})(?=.*\b(?:a\s+partir|desde)\b)|(?=.*\bretro(?:activ|tra)[a-z]*\b))`,
    "u",
  ),
  /** Not “hasta cien hectáreas”. */
  UP_TO = String.raw`hasta\s+(?!(?:un\s+|el\s+)?(?:maximo|monto|importe|limite|extremo|vertice|punto|cota|(?:[a-z]+\s+){0,4}\(?\d[\d.,]*\)?\s*(?:%|por\s+ciento|hectareas?|has?\b|metros?|km|kilometros?|toneladas?|pesos|dolares|horas|veces|cuotas)))`,
  /** A limit in time, wherever it stands. */
  LIMITED = new RegExp(
    String.raw`\b(?:${UP_TO}|mientras\s+(?:dur|subsist|perdur|se\s+manten|no\s+se|est)[a-z]*|(?:por|durante)\s+(?:(?:el|la|los|las|una?|unica)\s+)*(?:plazo|termino|periodo|lapso|vez\b|emergencia|${UNIT}\b|${SO_MANY}\s*${UNIT}\b)|(?:campana|temporada|ejercicio|periodo|ano)s?\s+(?:fiscal(?:es)?\s+)?\d{4}|${FOR_A_TIME}|referendum|entre\s+el\s+\d|(?<!\bretro[a-z]+\s+)al\s+\d{1,2}[°º]?\s+de\s+[a-z]+)`,
    "u",
  ),
  /** On what its force depends. */
  DEPENDS = String.raw`cuando|una\s+vez|siempre\s+(?:que|y\s+cuando)|salvo\s+que|excepto\s+que|a\s+menos\s+que|en\s+caso\s+de|si|previ[oa]s?(?:mente)?|referendum|(?:sujet|supedit|condicionad|subordin|depend|pendient|suspend|suspens|requ(?:er|ier)|aprobacion|ratific|homolog|convalid)[a-z]*|(?:debe(?:ra)?n?|habran?\s+de|seran?)\s+(?:previamente\s+)?(?:ser\s+)?(?:previamente\s+)?(?:aprobad|autorizad)[oa]s?`,
  /** Every word of time, of an end or of a condition. */
  TIMED = new RegExp(
    String.raw`\b(?:hasta|durante|mientras|en\s+tanto|antes|despues|luego|tras|transcurrid[oa]s?|cumplid[oa]s?|plazo|termino|periodo|lapso|duracion|unica\s+vez|${UNIT}|pleno\s+derecho|sin\s+efecto|deja(?:ra)?n?\s+de|(?:ven[cz]|cadu[cq]|expir|fenec|finali[cz]|termin(?!os\b)|conclu|exting|extinc|derog|abrog|revo[cq]|anul|interrump|prorrog|renov|renuev|transitori|temporal|temporari|provisori|provisional|experimental|precari|automatic|perder|pierd|reempla[cz]|sustitu|revisi|revisad)[a-z]*|ces(?:a|e|aran?|an|en|ando)|${DEPENDS})\b`,
    "u",
  ),
  MAY_BEGIN = new RegExp(
    String.raw`\bno\s+(?:se\s+)?(?:reg|rig|ser|es|ten|tien|apli|surt|produ|podr|est)|\b(?:durante|desde|a\s+partir|en\s+(?:el|un)\s+(?:plazo|termino)|a\s+los|ejercicios?|(?:entrada|puesta)\s+en|inicio|comienzo|(?:retro(?:activ|tra)|posterg|difer|difier|demor)[a-z]*|${DEPENDS})\b`,
    "u",
  );

/** Whether words said of the document have a time, an end or a condition that is, as far as anybody can tell, its own. */
export function hasTimeOfItsOwn(said: string): boolean {
  const own = NOT_ITS_OWN.reduce((words, form) => words.replace(form, " "), said.split(ANOTHER_ORDER)[0]!.replace(ANOTHER_THING, " "));
  return own.split(PARTS).some((part) => {
    if (HARMLESS.some((form) => form.test(part))) return FOR_A_YES.test(part);
    const starts = part.match(STARTS);
    if (starts) return !starts.groups!.not && LIMITED.test(part);
    return TELLS_WHAT.test(part) ? LIMITED.test(part) : TIMED.test(part) || writtenDates(part).length > 0;
  });
}
/** Whether such words may be about when the document begins, too: “no regirá hasta tanto …”, “queda supeditada a …”. */
export const mayBegin = (said: string) => MAY_BEGIN.test(said);

/** Whether a sentence is about such a thing. */
export const OTHER_THINGS = new RegExp(
    String.raw`^${LEAD}(?:(?:el|la|los|las|cada|tod[oa]s?|dich[oa]s?|cualquier|una?|est[aeo]s?|presentes?|referid[oa]s?|citad[oa]s?|respectiv[oa]s?)\s+)*${THINGS}`,
    "u",
  ),
  SOMETHING_RULES = new RegExp(
    String.raw`^${LEAD}(?:(?<thing>(?:el|la|los|las|tod[oa]s?|est[aeo]s?|dich[oa]s?|cada)\s[^.;]{0,200}?)\s+(?:${RULES}|se\s+(?:extendera|prolongara|mantendra)n?\b)|(?:${RULES})\s+(?=(?:el|la|los|las)\s))(?<rest>.*)$`,
    "su",
  ),
  AN_ACT = new RegExp(String.raw`\b${INSTRUMENTS}\s*\d`, "u"),
  /** Not an hour's lesson. */
  FOR_SO_LONG = new RegExp(String.raw`^\s*(?:(?:maxima|minima|inicial)\s+)?de\s+${SO_MANY}\s*(?!horas?\b)${UNIT}\b`, "u"),
  ORDERS = new RegExp(String.raw`^${LEAD}[a-z]+[aei]n?se\b`, "u");
const SAID_THERE = String.raw`(?:(?:[a-z]+[ai]d|dispuest|impuest|resuelt)[oa]s?|que\s+(?:se\s+)?[a-z]+)\s+(?:aqui|precedentemente|anteriormente|(?:en|por|mediante)\s+(?:${ITSELF}|(?:el|los)\s+(?:presentes?\s+)?articulos?\s+(?:\d|primero|segundo|tercero|cuarto|anterior|precedente|que\s+antecede)))`,
  /** What a document orders that has an end: an authority's evaluation or an owner's duty has one of its own. */
  A_MEASURE =
    "(?:medidas?|suspension(?:es)?|prohibicion(?:es)?|restriccion(?:es)?|excepcion(?:es)?|exencion(?:es)?|emergencia|regimen|programa|veda|moratoria|prorroga|intervencion|beneficios?|disposiciones)",
  /** “La suspensión dispuesta en el artículo 1°”, “Lo dispuesto precedentemente”, “La presente emergencia”. */
  LAID_DOWN = new RegExp(
    String.raw`^(?:(?:tod[oa]s?\s+)?lo\s+(?:(?:aqui|precedentemente)\s+)?(?:dispuest|establecid|resuelt|ordenad|normad|determinad)o\b|(?:el|la|los|las)\s+presentes?\s+[a-z]+\s*$|(?:el|la|los|las)\s+(?!obligaci|responsab|deber)[^,]*?\b${SAID_THERE})`,
    "u",
  ),
  /** “La medida”: behind “La Autoridad podrá disponer la suspensión” it is that one. */
  THE_MEASURE = new RegExp(String.raw`^(?:el|la|los|las)\s+${A_MEASURE}\s*$`, "u"),
  LASTS = new RegExp(
    String.raw`^${LEAD}(?<thing>(?:el|la|los|las|(?:tod[oa]s?\s+)?lo|est[aeo]s?|dich[oa]s?)\s[^.;]{0,200}?)\s+(?:(?<over>${EXPIRES}|ces(?:a|ara)n?\b|quedaran?\s+sin\s+efecto\b)|(?:${RULES}|se\s+(?:extendera|prolongara|mantendra)n?\b|(?:seran?|es|son)\b(?=\s+(?:por|de|hasta)\b)))(?<rest>.*)$`,
    "su",
  ),
  /** “El plazo de la presente medida será de …”, “El plazo de vigencia de la suspensión dispuesta en … será de …” */
  ITS_TERM = new RegExp(
    String.raw`^${LEAD}(?:el|la)\s+(?:plazo|termino|periodo|lapso|duracion|vigencia)\s+(?:maxim[oa]\s+)?(?:de\s+(?:vigencia|duracion|validez)\s+)?(?:de\s+(?:la|las|los)|del)\s+(?:presentes?\s+)?${A_MEASURE}\b[^.;]{0,120}?\s(?:sera|es)\s+(?<rest>.*)$`,
    "su",
  );
/**
 * “El régimen establecido por la presente regirá hasta el …”: what the document lays down ends, whatever that is called.
 * `known`: that the words are about something it lays down, and not about what an authority may order one day.
 */
export function whatItSaysEnds(words: string, known: boolean): boolean {
  const limited = (rest: string) => FOR_SO_LONG.test(rest) || LIMITED.test(NOT_ITS_OWN.reduce((left, form) => left.replace(form, " "), rest));
  const term = words.match(ITS_TERM)?.groups?.rest;
  if (term) return limited(term);
  if (OTHER_THINGS.test(words)) return false;
  const lasts = words.match(LASTS)?.groups;
  if (lasts && !AN_ACT.test(lasts.thing!) && (LAID_DOWN.test(lasts.thing!) || (known && THE_MEASURE.test(lasts.thing!))))
    return !!lasts.over || limited(lasts.rest!);
  const rules = known ? words.match(SOMETHING_RULES)?.groups : undefined;
  return !!rules && !AN_ACT.test(rules.thing ?? "") && limited(rules.rest!);
}
/** “Suspéndese la recepción de …”: an order; what the sentence behind it says is of what was ordered. */
export const isOrder = (words: string) => ORDERS.test(words);
