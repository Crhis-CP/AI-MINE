/**
 * From when a period of ours is counted (TASK-1064). Pure. “本办法施行后 30 日内” is told only where the original has the
 * thirty days beside its own beginning; there they may run from the day a contract was signed. And where ours run from the
 * day of a contract, a contract must be there.
 */
import { type Amount, amountsIn, unfounded } from "../../core/amounts.ts";
import { foldKeepingPositions } from "../../core/written-dates.ts";
import { ISSUED, ITSELF } from "../../core/zh-words.ts";
import { type Itself, isItself } from "./own-days.ts";
import { asOne } from "./numbered-rows.ts";

type Event = "begins" | "issued";
const TIME: readonly Amount["unit"][] = ["day", "workday", "week", "month", "year"],
  HAPPENS = `(?:正式|开始)*(?<once>一经?)?(?:正式|开始)*(?:(?<begins>施行|生效|实施|执行|试行|实行|落地|上路)|(?<issued>${ISSUED}|刊发|登载|登报|见报|出台|发文|下达)(?:在|于|到)?(?:《?(?:官方)?公报》?)?)`,
  THE_DAY = "(?:之日|当[天日]|的?那一?[天日]|的?次日|的?第二天|日)?",
  FROM_THEN = "(?:起点?|后|以后|之后|开始|以来|算起?|计算?|为)";
/** What may stand between the day and the number: “后的头 15 日”, “之日起满”. */
const ONLY = "(?:的|头|满|算|第|内|最[迟晚长多]|不超过|,|:)*",
  /** Ours before the number, “自本办法施行之日起满”. */
  BEFORE = new RegExp(`^(?<whose>.*?)${HAPPENS}${THE_DAY}(?<then>${FROM_THEN}*)${ONLY}$`, "u"),
  /** A clause that says from when and nothing else: “本办法施行后”, “时间从公布那天算起”, “办法一施行”. */
  ALONE = new RegExp(`^(?:时间|期限|日期|都|均|但|而|并)*(?<whose>.*?)${HAPPENS}${THE_DAY}(?<then>(?:${FROM_THEN}|时|的)*)$`, "u"),
  /** Before a number that its own clause counts from nothing: “采矿权人要在”, “期限是”, “公司有”. */
  FROM_NOTHING = /(?:^|[在于有给留限为是要须应当:]|头|期限|时间|最[迟晚长多]|不超过|不[晚少]于|至[多少])$/u,
  /** Behind a number: what it counts, and that it is a time within which, or after which. */
  WITHIN = /^(?:个?(?:工作日|自然日|[日天周月年]))?(?:(?:以|之)?[内后前]|的?(?:时间|期限))/u;
const GAZETTE = /^《?(?:官方)?公报》?(?:上|中)?$/u,
  /** Documents, and nothing that one of them makes others publish: “出让公告发布后”, “目录公布后”. */
  A_DOCUMENT =
    /^(?:(?:本|该|此|这份|这个|这部|新的?)+.+|《.+》|.*\d.*|办法|规定|条例|细则|决议|法令|法律|通知|决定|通告|规程|规范|命令|处置令|文件|新规|法规|规章|草案)$/u;
/** Whether the words before 施行 or 公布 are the document, or nobody: “中标的企业要在办法” is, “出让公告” is not. */
function ofItself(whose: string, event: Event, itself: Itself): boolean {
  const subject = whose.split(/[自从在于以要须应,:]|当(?!地)/u).at(-1)!;
  if (!subject || (event === "issued" && GAZETTE.test(subject))) return true;
  return isItself(subject, itself) && (event === "begins" || A_DOCUMENT.test(subject));
}

/** What a period of ours is counted from: the document's own beginning or issue, or in the words of ours something else. */
function countedFrom(text: string, { from, to }: Amount, itself: Itself): Event | { words: string } | null {
  const start = text.slice(0, from).search(/[^。;!?\n]*$/u),
    end = text.slice(to).search(/[。;!?\n]/u),
    plain = (words: string) => words.replace(/\s+/gu, "");
  const before = plain(text.slice(start, from)).split(/[,()]/u),
    behind = plain(text.slice(to, end < 0 ? undefined : to + end)).split(/[,()]/u);
  const lead = before.pop()!,
    rest = behind.shift()!;
  if (/每隔?$|有效期限?[为是:]*$/u.test(lead)) return null;
  const event = (found: Record<string, string> | undefined): Event | null => {
    if (!found) return null;
    const one = found.begins ? "begins" : "issued";
    return ofItself(found.whose!, one, itself) ? one : null;
  };
  const own = lead.match(BEFORE)?.groups;
  if (own && (own.then || WITHIN.test(rest))) return event(own) ?? { words: lead };
  if (!FROM_NOTHING.test(lead)) return { words: lead };
  // “办法施行后，采矿权人要在 15 日内缴清”, “期限是 15 日，从办法施行起算”
  if (!WITHIN.test(rest) && !/(?:期限|时间|最[迟晚长多]|有)[为是:]*$/u.test(lead)) return null;
  const clauses = [...before.reverse(), ...behind];
  for (const clause of clauses) {
    const groups = clause.match(ALONE)?.groups,
      found = groups?.then || groups?.once ? event(groups) : null;
    if (found) return found;
  }
  const when = clauses.find((clause) => WHEN.test(clause));
  return when ? { words: when } : null;
}
/** “收到通知后”, “从签合同那天算起” */
const WHEN = new RegExp(`^[^,]{2,24}?(?:${THE_DAY}${FROM_THEN}+|之日)$`, "u");

/** What else a time may run from, in our words and in the original's: a permit may be given, taken or entered in a register, but it is no notice. */
const OTHER_DAYS: readonly (readonly [RegExp, RegExp])[] = [
  [/通知|送达|告知|[收接]到/u, /通知|送达|告知|[收接]到|notific|comunic|recib|recep|intim|traslad/iu],
  [/签(?!发|署)|订立|合同|协议/u, /签|订立|合同|协议|firm|suscri|celebr|contrat|convenio|acuerd/iu],
  [
    /领[取到]|取得|拿到|获得|获批|发证|批准|核准|授予/u,
    /领|取得|获|证|批|准|授|许可|登记|otorg|conce[ds]|expid|emi[ts]|aprob|obten|obtuv|autoriz|habilit|inscri|registr|adjudic|permis|licenci/iu,
  ],
  [/到期|期满|届满/u, /到期|期满|届满|终止|失效|venc|expir|finaliz|extin|t[ée]rmin|caduc|conclu|cumpl/iu],
  [/发生|出事/u, /发生|出现|事故|险情|ocurr|produc|acaec|suced|accident|incident|siniestr|derrame|emergen|contingen|hecho|evento/iu],
  [/提交|申请|报送|递交/u, /提交|申请|报送|递交|受理|present|solicit|petici|ingres|interp/iu],
  [/缴[纳清费]|付[款清]|支付|交费/u, /缴|付|交|pag|abon|deposit|integr|cancel/iu],
];

/** In the original: the document's own beginning or issue, and not that of a contract or a permit. */
const ZH_OWN = `(?:[自从于在]\\s*(?:${ITSELF}\\s*)?|${ITSELF}\\s*|(?:^|[,.;:()\\s]))${HAPPENS}`,
  OF_ANOTHER = String.raw`(?!\s+(?:del?|de\s+l[ao]s?)\s+(?!(?:l[ao]s?\s+|el\s+)?(?:presente|est[aeo]|mism[ao]|citad|referid|resoluci|decreto|ley\b|disposici|norma|medida|reglament)))`,
  ES_OWN = String.raw`(?:\b(?<begins>vigencia|vigor|(?:comien[cz]|empie[cz])\p{L}+\s+a\s+(?:regir|aplicarse))\b|\b(?<issued>publicaci[oó]n|publicad[ao]|promulgaci[oó]n|dictado|sanci[oó]n)\b)${OF_ANOTHER}`,
  /** “dentro de los TREINTA (30) días de la presente” */
  OF_THIS = /^[^.;]{0,30}?\b(?:de|desde)\s+(?:la\s+fecha\s+de\s+)?(?:la|el)\s+presente\b/u;
/** Which of the document's own days stand near a number of the original. */
function daysNear(words: string, { from, to }: Amount, chinese: boolean): Set<Event> {
  const near = chinese ? words.slice(Math.max(0, from - 40), to + 30) : words.slice(Math.max(0, from - 120), to + 200),
    out = new Set<Event>();
  for (const { groups } of near.matchAll(new RegExp(chinese ? ZH_OWN : ES_OWN, "gu"))) out.add(groups!.begins ? "begins" : "issued");
  if (!chinese && OF_THIS.test(words.slice(to))) for (const one of ["begins", "issued"] as const) out.add(one);
  return out;
}

/** Whether a number of the original is counted from something at all, in its own sentence. */
const FROM_SOMETHING =
  /[自从]|之日|(?:后|起)|\b(?:contad|computad|desde|a\s+partir|siguientes?\s+al?|posteriores?\s+al?|de\s+(?:la\s+fecha|recib|notific|otorg|producid|vencid|efectuad|haber|su\s))/u;
/** One sentence of the original that is quoted, and the provision it stands in. */
export type Quoted = { sentence: string; provision: string };
/** `own`: whether a time is counted there from that day of the document; `around`: what is said where it stands. */
type Counts = { own: (amount: Amount, event: Event) => boolean; around: (amount: Amount) => string };
/** What stands of that behind a Chinese number: “15 日内（自收到通知之日起计算）”; the rest of the sentence is what is to be done by then. */
const BEHIND = /^[^，。；]{0,6}[（(，,]\s*[自从][^，。；）)]*/u;
/** The words that say from when, right before a number, or in a clause before it: “自收到通知之日起”, “在签订合同后”, “接到报告后，”. */
const FROM_A_DAY = /(?:自|从)(?:(?!自|从)[^，,])*(?:起|之日|后)[^，,]{0,8}$/u,
  AFTER_IT = /(?:后|起|之日|前|时)[^，,]{0,8}$/u,
  DAYS_BEFORE = /^\s*个?(?:工作日|[日天周月年])\s*(?:之|以)?前/u,
  SAYS_WHEN = /(?:自|从)[^，,]*(?:起|之日)|(?:后|时|之日|起)\s*$/u;
/** What a Chinese number is counted from, as far as its own sentence says so; else all that stands before it. */
function fromWhat(provision: string, { from, to }: Amount): string {
  const start = provision.slice(0, from).search(/[^。；;\n]*$/u),
    clauses = provision.slice(start, from).split(/[，,]/u),
    own = clauses.pop()!,
    day = own.search(FROM_A_DAY);
  const behind = provision.slice(from, to) + (provision.slice(to).match(BEHIND)?.[0] ?? "");
  if (day >= 0) return own.slice(day) + behind;
  if (AFTER_IT.test(own) || DAYS_BEFORE.test(provision.slice(to))) return own + behind;
  const said = clauses.findLastIndex((clause) => SAYS_WHEN.test(clause));
  return (said < 0 ? provision.slice(0, from) : [...clauses.slice(said), own].join("，")) + behind;
}
/** In the original: beside the number, or in the words that lead the list in which it stands. */
export const countedInOriginal = (quoted: readonly Quoted[], { spanish }: { spanish: boolean }): Counts => ({
  own: (amount, event) =>
    quoted.some(({ sentence, provision }) => {
      const words = foldKeepingPositions(sentence, "NFKD"),
        whole = foldKeepingPositions(provision, "NFKD");
      return amountsIn(sentence, { spanish }).some((one) => {
        if (unfounded([amount], [one])) return false;
        if (daysNear(words, one, !spanish).has(event)) return true;
        return (
          !FROM_SOMETHING.test(words.slice(Math.max(0, one.from - 40), one.to + 80)) &&
          daysNear(whole, { ...one, from: 0, to: whole.length }, !spanish).has(event)
        );
      });
    }),
  around: (amount) =>
    quoted
      .flatMap(({ provision }) => {
        if (spanish) return provision;
        const there = amountsIn(provision).filter((one) => !unfounded([amount], [one]));
        return there.length ? there.map((one) => fromWhat(provision, one)) : provision;
      })
      .join("\n"),
});
/** In what was told and checked before. */
export const countedInFacts = (facts: readonly string[], itself: Itself): Counts => {
  const having = (amount: Amount) =>
    facts.flatMap((fact) =>
      amountsIn(fact, { counted: true })
        .filter((one) => !unfounded([amount], [one]))
        .map((one) => ({ fact, one })),
    );
  return {
    own: (amount, event) => having(amount).some(({ fact, one }) => countedFrom(foldKeepingPositions(asOne(fact, true), "NFKD"), one, itself) === event),
    around: (amount) =>
      having(amount)
        .map(({ fact }) => fact)
        .join("\n"),
  };
};

/** The period of ours that is counted from a day from which it does not run where it is from. */
export function countedOtherwise(text: string, itself: Itself, counts: Counts): string | null {
  const folded = foldKeepingPositions(text, "NFKD");
  for (const amount of amountsIn(text, { counted: true })) {
    const from = TIME.includes(amount.unit) ? countedFrom(folded, amount, itself) : null;
    if (!from) continue;
    const days = typeof from === "string" ? [] : OTHER_DAYS.filter(([ours]) => ours.test(from.words.slice(-16)));
    const there = typeof from === "string" ? counts.own(amount, from) : !days.length || days.some(([, theirs]) => theirs.test(counts.around(amount)));
    if (!there) return text.slice(Math.max(0, amount.from - 12), amount.to).trim();
  }
  return null;
}
