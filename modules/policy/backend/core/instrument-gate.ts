/**
 * The policy line's instrument gate (TASK-0576, Owner 2026-11-07): an edition is public only when the program recognises
 * a legal instrument, at its final officially published stage, that concerns mining. Of the countries the vocabulary
 * lists, official drafts, consultation texts and bills themselves are taken in as “upcoming” (TASK-0664, Owner
 * 2026-11-13); hearings, “will publish” notices and other countries' drafts belong to the news lane's 政策监管 category,
 * not here. Deterministic: the same input always gives the same answer, nothing calls a model or the network. The
 * vocabulary is `industry/policy-instruments.json`.
 */
import { POLICY_INSTRUMENTS, type PolicyDraftShown, type PolicyInstrumentLanguage, type PolicyInstrumentNature } from "@amp/industry/policy-instruments";

export const INSTRUMENT_GATE_RECIPE = `instrument-gate-2/${POLICY_INSTRUMENTS.version}`;

export type InstrumentGateInput = {
  title: string;
  number: string | null;
  /** The issuing body as captured (for gazettes this is often the gazette itself, so the title and text are read too). */
  issuer: string | null;
  /** The official text (program-extracted), whole: recitals can go on for pages before the first article. Empty when nothing was extracted. */
  text: string;
  /** A document type the source registration states (`identity.documentType`); it wins over the title. */
  documentType?: string | null;
  language?: string | null;
  /** The country it is made in (“AR”): drafts are taken in for some countries only. */
  jurisdiction?: string | null;
};
export type InstrumentGateReason =
  | "instrument"
  | "upcoming"
  | "not_final"
  | "not_normative"
  | "personnel"
  | "individual_act"
  | "unknown_kind"
  | "missing_number"
  | "not_mining";
export type InstrumentGateResult = {
  /** A recognised kind of instrument (ley, decreto, resolucion, zh_law, …) or draft, or the class of what it is instead. */
  kind: string;
  nature: PolicyInstrumentNature | "draft" | null;
  final: boolean;
  mining: boolean;
  /** It decides about one company or its project and lays down nothing for anyone else. */
  particular?: true;
  /** What the operative text does to another instrument, when it says so. */
  change: "amendment" | "repeal" | null;
  publishable: boolean;
  reason: InstrumentGateReason;
  /** The matched words, for the dry run and the audit record. */
  detail: string;
  recipe: string;
};

/** Lower case without accents (Spanish, Portuguese, French marks), so “Resolución” and “RESOLUCION” match alike. */
export function foldText(value: string) {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[ \s]+/g, " ")
    .trim();
}
const CJK = /[㐀-鿿]/;
function languageOf(input: InstrumentGateInput): PolicyInstrumentLanguage {
  const declared = input.language?.slice(0, 2).toLowerCase();
  if (declared === "zh" || declared === "es" || declared === "en") return declared;
  if (CJK.test(input.title)) return "zh";
  return /\b(?:articulo|resolucion|decreto|ley|visto|considerando|boletin)\b/.test(foldText(`${input.title} ${input.text.slice(0, 400)}`)) ? "es" : "en";
}

const compiled = new Map<string, RegExp>();
function re(pattern: string, flags = "u") {
  const key = `${flags}:${pattern}`;
  let found = compiled.get(key);
  if (!found) {
    found = new RegExp(pattern, flags);
    compiled.set(key, found);
  }
  return found;
}
const firstHit = (patterns: readonly string[] | undefined, text: string) => (patterns ?? []).map((p) => text.match(re(p))?.[0]).find(Boolean) ?? null;
const hits = (patterns: readonly string[] | undefined, text: string) => (patterns ?? []).reduce((n, p) => n + [...text.matchAll(re(p, "gu"))].length, 0);

/** Chinese titles are read without book-title marks and quotes; “《中华人民共和国矿产资源法》” is a law title. */
const zhTitle = (title: string) => title.replace(/[《》“”"]/g, "").replace(/\s+/g, "");

const ZH_DOCUMENT_TYPES: Record<string, { kind: string; nature: PolicyInstrumentNature }> = {
  法律: { kind: "zh_law", nature: "law" },
  行政法规: { kind: "zh_regulation", nature: "regulation" },
  部门规章: { kind: "zh_regulation", nature: "regulation" },
  地方性法规: { kind: "zh_regulation", nature: "regulation" },
  地方政府规章: { kind: "zh_regulation", nature: "regulation" },
  规章: { kind: "zh_regulation", nature: "regulation" },
  规范性文件: { kind: "zh_normative_notice", nature: "notice" },
};

type Found = { kind: string; nature: PolicyInstrumentNature; index: number; order: number; requiresNumber?: string };
/** The instrument this text names first (a gazette title is “ISSUER Resolución 12/2026”, a promulgation decree names its law later). */
function kindIn(text: string, language: PolicyInstrumentLanguage, anchoredZh: boolean): Found | null {
  const candidates = POLICY_INSTRUMENTS.kinds
    .map((k, order) => ({ k, order }))
    .filter(({ k }) => k.language === language)
    .flatMap(({ k, order }) => {
      const match = (language === "zh" ? (anchoredZh ? zhTitle(text) : text) : foldText(text)).match(re(k.pattern));
      return match
        ? [{ kind: k.kind, nature: k.nature, index: match.index ?? 0, order, ...(k.requires_number ? { requiresNumber: k.requires_number } : {}) }]
        : [];
    });
  candidates.sort((a, b) => a.index - b.index || a.order - b.order);
  return candidates[0] ?? null;
}

/** The words that enact a Spanish instrument, also spaced out as some provinces print them (“D I S P O N E”). */
const ENACTS = ["resuelve", "dispone", "decreta", "decide"].map((word) => [...word].join(String.raw`\s?`)).join("|");
const FIRST = String.raw`\barticulo\s*(?:1(?!\d)|primero\b|unico\b)\s*[°ºo]?`;
const OPENS = new RegExp(
  String.raw`\b(?:(?:${ENACTS})(?:\s?n)?\s*:|sancionan?\s+con\s+fuerza\s+de\s*:?\s+(?:l\s?e\s?y|ordenanza)\b)(?=.{0,300}?${FIRST})`,
  "su",
);
/**
 * Where a Spanish text (lower case, no accents) begins to lay down what it lays down: “RESUELVE:”, “sancionan con fuerza
 * de Ley”, with its first article behind. The recitals before it can go on for pages. Below zero where it does not say.
 */
export const operativeAt = (folded: string): number => folded.search(OPENS);
const SECOND = String.raw`\barticulo\s*(?:2(?!\d)|segundo\b)\s*[°ºo]?\s*[-–—.:)]`;
/**
 * The first article of a Spanish instrument (“ARTÍCULO 1°.- Desígnase …”). The recitals cite articles as well (“el artículo
 * 169 de la Ley N° 27.742”): its own stands behind the words that enact it or, where a text comes without them, is at
 * least set off as a heading.
 */
function firstArticleOf(folded: string): string {
  const at = operativeAt(folded);
  const found =
    at < 0
      ? folded.match(re(String.raw`${FIRST}\s*\.?(?:\s*[-–—:)])+\s*(.{0,2000})`))
      : folded.slice(at).match(re(String.raw`${FIRST}(?:\s*[-–—.:)])*\s*(.{0,2000})`));
  return found?.[1]?.split(re(SECOND))[0] ?? "";
}

/** “EL SECRETARIO DE MINERÍA RESUELVE:” — the body that signs the operative part, read from the text itself. */
export function operativeIssuer(text: string) {
  const folded = foldText(text);
  const match = folded.match(
    re(
      String.raw`\b(?:el|la)\s+((?:sub)?secretari[oa]|ministr[oa]|director[a]?|presidente|gobernador[a]?|jefe|interventor[a]?|juez|administrador[a]?)\s+(?:de\s+estado\s+)?(?:de\s+|del\s+)?([^:]{3,120}?)\s+(?:${ENACTS})\b`,
    ),
  );
  if (!match) return null;
  // The signer's office names its body: el ministro de minería → ministerio de minería, el secretario → secretaría.
  const office = match[1]!
    .replace(/^(sub)?secretari[oa]$/, "$1secretaria")
    .replace(/^ministr[oa]$/, "ministerio")
    .replace(/^director[a]?$/, "direccion")
    .replace(/^juez$/, "juzgado");
  return `${office} de ${match[2]}`;
}

function result(partial: Omit<InstrumentGateResult, "recipe" | "publishable">): InstrumentGateResult {
  return { ...partial, publishable: partial.reason === "instrument" || partial.reason === "upcoming", recipe: INSTRUMENT_GATE_RECIPE };
}

/** The draft a document is or puts forward, where the country's drafts are taken in. */
function upcomingIn(operative: string, language: PolicyInstrumentLanguage, jurisdiction: string | null) {
  const { jurisdictions, kinds, not } = POLICY_INSTRUMENTS.upcoming;
  if (!jurisdictions.includes(jurisdiction ?? "") || firstHit(not[language], operative)) return null;
  for (const { kind, pattern } of kinds.filter((one) => one.language === language)) {
    const words = operative.match(re(pattern))?.[0];
    if (words) return { kind, words };
  }
  return null;
}

/** Whether the first article of an act shows a draft that exists, whatever its verb for that; else it only speaks of one. */
const showsDraft = (article: string, { draft, attached, shows, does_otherwise }: PolicyDraftShown) =>
  !re(does_otherwise).test(article) && (re(attached).test(article) || (re(shows).test(article) && re(draft).test(article)));

/** Whether the instrument concerns mining: a mining issuer, a mining word in the title, or enough of them in the text. */
export function miningRelevance(input: Pick<InstrumentGateInput, "title" | "issuer" | "text">, language: PolicyInstrumentLanguage) {
  const vocab = POLICY_INSTRUMENTS;
  const clean = (value: string) => {
    let text = language === "zh" ? value : foldText(value);
    for (const noise of vocab.mining_noise[language] ?? []) text = text.replace(re(noise, "gu"), " ");
    return text;
  };
  const issuers = [input.issuer ?? "", input.title, operativeIssuer(input.text) ?? ""].map(foldText).join(" | ");
  const issuer = vocab.mining_issuers.find((name) => issuers.includes(foldText(name)));
  if (issuer) return { mining: true, detail: `矿业机关：${issuer}` };
  const title = clean(input.title);
  const titleTerm = firstHit(vocab.mining_terms[language], title);
  if (titleTerm) return { mining: true, detail: `标题矿业词：${titleTerm}` };
  const body = clean(input.text.slice(0, 6000));
  const strong = firstHit(vocab.strong_mining_terms[language], body);
  if (strong) return { mining: true, detail: `正文矿业词：${strong}` };
  const count = hits(vocab.mining_terms[language], body);
  if (count >= 2) return { mining: true, detail: `正文矿业词 ${count} 处` };
  return { mining: false, detail: count ? "正文只有 1 处矿业词，标题与机关无矿业依据" : "标题、机关与正文都没有矿业依据" };
}

/**
 * classify(title, number, issuer, text, country) → kind, final, mining, reason. Publish only when `publishable`.
 * Order: drafts that are taken in, other not-final markers, non-normative notices, recognised kind (registered type,
 * title, number, text head), personnel and individual acts, then mining relevance.
 */
export function classifyInstrument(input: InstrumentGateInput): InstrumentGateResult {
  const vocab = POLICY_INSTRUMENTS;
  const language = languageOf(input);
  const head = input.text.slice(0, 600);
  const fold = (value: string) => (language === "zh" ? value : foldText(value));
  const titleText = fold(input.title);
  const headText = fold(head);
  const base = { nature: null, mining: false, change: null } as const;

  // The operative part: a VISTO clause that cites a bill, a consultation or a designation does not make a promulgation
  // decree or a mining resolution one of those; and a first article is about a draft only where it puts one forward, not
  // where it vetoes one or has somebody write one.
  const article = language === "es" ? firstArticleOf(foldText(input.text)) : "",
    firstArticle = article.slice(0, 400);
  const { puts_forward, spoken_of } = vocab.upcoming,
    acts = puts_forward[language] && !showsDraft(article.slice(0, 1000), puts_forward[language]!);
  const operative =
    language === "zh"
      ? zhTitle(input.title)
      : `${titleText} | ${acts ? (spoken_of[language] ?? []).reduce((text, pattern) => text.replace(re(pattern, "gu"), " "), firstArticle) : firstArticle}`;
  const relevant = () => miningRelevance({ title: input.title, issuer: input.issuer, text: input.text }, language);
  const upcoming = upcomingIn(operative, language, input.jurisdiction ?? null);
  if (upcoming) {
    const { mining, detail } = relevant();
    return result({
      kind: upcoming.kind,
      nature: "draft",
      final: false,
      mining,
      change: null,
      reason: mining ? "upcoming" : "not_mining",
      detail: `草案或征求意见稿：${upcoming.words}；${detail}`,
    });
  }
  const draft = firstHit(vocab.not_final[language], operative);
  if (draft) return result({ ...base, kind: "draft", final: false, reason: "not_final", detail: `未定稿、征求意见或预告：${draft}` });
  const notice = firstHit(vocab.not_normative[language], language === "zh" ? zhTitle(input.title) : `${titleText} | ${headText.slice(0, 120)}`);
  if (notice) return result({ ...base, kind: "notice", final: true, reason: "not_normative", detail: `非规范性公告：${notice}` });

  const registered = input.documentType?.trim() ?? "";
  const zhRegistered = ZH_DOCUMENT_TYPES[registered];
  // The text head names the instrument only when it reads like one (VISTO / CONSIDERANDO / RESUELVE / sancionan con fuerza de ley).
  const headIsInstrument = /\b(?:visto|considerando|resuelve|decreta|dispone|sancionan con fuerza de|articulo 1)\b/u.test(headText);
  const found: Found | null = zhRegistered
    ? { ...zhRegistered, index: 0, order: -1 }
    : ((registered ? kindIn(registered, language, false) : null) ??
      kindIn(input.title, language, true) ??
      (input.number ? kindIn(input.number, language, false) : null) ??
      (language !== "zh" && headIsInstrument ? kindIn(head.slice(0, 300), language, false) : null));
  if (!found) return result({ ...base, kind: "unknown", final: false, reason: "unknown_kind", detail: "标题、文号与原文开头都认不出法律文书种类" });
  if (found.requiresNumber && !re(found.requiresNumber).test(input.number ?? "") && !re(found.requiresNumber).test(input.title))
    return result({
      ...base,
      kind: found.kind,
      nature: found.nature,
      final: true,
      reason: "missing_number",
      detail: "通知、意见、公告须有正式文号才算规范性文件",
    });

  const personnel = firstHit(vocab.personnel[language], operative);
  if (personnel)
    return result({ ...base, kind: "personnel", nature: found.nature, final: true, reason: "personnel", detail: `人事、表彰或许可：${personnel}` });
  // A decision on one company's case. Those on mining go to the 初筛: a few weigh as much as a rule (core/triage-answer.ts).
  const individual = firstHit(vocab.individual_act[language], firstArticle),
    // A regime approves its projects one by one, and names the company far into the sentence.
    particular = individual || (vocab.addressee[language] && re(vocab.addressee[language]!).test(article)) ? { particular: true as const } : {};
  if (individual)
    return result({
      ...base,
      ...particular,
      kind: found.kind,
      nature: found.nature,
      final: true,
      mining: relevant().mining,
      reason: "individual_act",
      detail: `个案行政行为：${individual.slice(0, 60)}`,
    });

  const changeText = language === "zh" ? zhTitle(input.title) : `${titleText} ${foldText(input.text.slice(0, 4000))}`;
  const change =
    vocab.repeal[language] && re(vocab.repeal[language]!).test(language === "zh" ? changeText : firstArticle || changeText)
      ? "repeal"
      : vocab.amendment[language] && re(vocab.amendment[language]!).test(language === "zh" ? changeText : firstArticle || changeText)
        ? "amendment"
        : null;
  const relevance = relevant();
  return result({
    ...particular,
    kind: found.kind,
    nature: found.nature,
    final: true,
    mining: relevance.mining,
    change,
    reason: relevance.mining ? "instrument" : "not_mining",
    detail: relevance.detail,
  });
}

/** A stored document as its page prints it (core/metadata.ts), with its whole text: whoever asks the gate about one asks the same. */
export const gateDocument = (
  document: { originalTitle: string; documentNumber: string | null; issuer: string | null; instrumentType: string | null; jurisdiction: string | null },
  text: string,
  language: string | null,
): InstrumentGateResult =>
  classifyInstrument({
    title: document.originalTitle,
    number: document.documentNumber,
    issuer: document.issuer,
    documentType: document.instrumentType,
    jurisdiction: document.jurisdiction,
    text,
    language,
  });

/** Chinese reader wording for each reason (dry run, audit and the private record; readers never see excluded items). */
export const INSTRUMENT_GATE_REASON_ZH: Record<InstrumentGateReason, string> = {
  instrument: "正式公布的矿业相关法律文书",
  upcoming: "即将出台：官方发布的矿业相关草案或征求意见稿",
  not_final: "草案、征求意见或预告，归资讯“政策监管”",
  not_normative: "公告、启事等非规范性文件",
  personnel: "人事任免、表彰、活动冠名或行政许可",
  individual_act: "针对具体企业的个案行政行为",
  unknown_kind: "认不出法律文书种类",
  missing_number: "缺少正式文号的通知或公告",
  not_mining: "与矿业无关",
};
