/**
 * What a statement of ours says is done to other documents: that one is repealed, or changed (TASK-1064). Pure. The program
 * tells that where it has understood every word of the sentence; a statement may say it again, of all of a document or of
 * a part as the program has it, and nothing beyond. A document is known by its number, by its name with or without marks,
 * or as “老规矩”; and it is gone by whatever denies it in the words right beside it: “不再适用”, “到此为止”, “由本办法接续”.
 */
import { citationKey, citationLabel, instrumentsIn } from "../../core/ar-instruments.ts";
import { mentionsIn, sameDocument } from "../../core/citations.ts";
import { holdsParts } from "../../core/document-parts.ts";
import { type CitedTarget, clip, SOME_ARTICLES } from "../../core/lifecycle.ts";
import { foldKeepingPositions } from "../../core/written-dates.ts";

export type Target = Pick<CitedTarget, "relation" | "citation" | "clauses">;
const HAN = /\p{Script=Han}/u;

/** Stands in our sentence for the name of a document. */
const NAME = "\uE000",
  KINDS = "(?:决议|法令|法律|处置令|行政决定|决定|公告|通告|规定|通知|办法|条例|细则|规则|文件|令)",
  NUMBER = String.raw`(?<number>\d[\d.]*)(?:\s*/\s*(?<year>\d{2,4}))?\s*号`,
  /** An Argentine number in Chinese words: “第89/2019号决议”, “联合总决议第1641号”. */
  BY_NUMBER = new RegExp(
    String.raw`(?:第\s*)?${NUMBER}(?:[^,;。:()《》${NAME}\d]{0,8}?${KINDS})?|${KINDS}\s*第\s*${NUMBER.replace("number", "n").replace("year", "y")}`,
    "gu",
  ),
  /** Whose it is, beside its number: “能源秘书处的第5/2020号决议”, “第5/2020号能源部决议”, “第5/2020号决议（税务局）”. */
  A_BODY = "(?:秘书处|(?<!全)部(?!分)|[局署厅院省处]|政府|委员会|机构|机关|[a-z]{2,})[)]?",
  WAS_MADE = String.raw`(?:于|在)?(?:\d{4}年(?:\d{1,2}月)?(?:\d{1,2}日)?|去年|今年|此前|以前|先前)?(?:发布|公布|颁布|印发|制定|作出|出台|通过)?`,
  ITS_BODY = {
    before: new RegExp(`${A_BODY}${WAS_MADE}的?$`, "u"),
    within: new RegExp(`号[^\\d]*${A_BODY}`, "u"),
    behind: new RegExp(`^[(][^()]*${A_BODY}[^()]*[)]`, "u"),
  },
  /** A 方案 or a 目录 may be a company's own. */
  ALSO_THINGS = "(?:行动|工作|实施|管理|整治)方案|(?:指导|实施|管理|若干|暂行)意见|(?:管理|指导|准入|淘汰)目录",
  /** “旧办法”, “原来的联合规则”, “2018年的那份决议”, “老规矩”: one of those it ends, whichever. */
  OLD_ONE = new RegExp(
    String.raw`(?:旧的?|老的?|原来的?|原有的?|原|此前的?|以前的?|过去的?|\d{4}\s*年(?:的|旧))(?:那[份部个套])?[^,;。:的${NAME}]{0,12}?(?:办法|规定|决议|规则|通知|文件|法令|条例|细则|法律|处置令|公告|规矩|标准|规范|规程|${ALSO_THINGS})`,
    "gu",
  );

/** Behind the name of a document: that it is gone, or stands no more as it stood. */
const FOR_GOOD = "(?=了?(?:$|[,)、]|的|[之以]?[后前]|时))",
  APPLIED = "(?:执行|使用|施行|实施|适用|沿用)",
  /** Of these many a thing is the object: “《……》取消了三项审批”. */
  ENDS = `(?:废止|废除|取消|撤销|撤回|终止|中止|停止|暂停|结束)(?:${APPLIED}|${FOR_GOOD})`,
  NO_MORE = "不(?:再|复|得再|能再|用再|必再|可再)",
  GONE = `(?:作废|失效|无效|停用|过时|过期(?:作废|失效)?|淘汰|告终|作古|退出|[到至][^,的]{0,16}为?止|${NO_MORE}(?:${APPLIED}|有效|生效|算数?|作数|管用?|用|是|具?有(?:法律)?效力?)|不(?:用|算数?|作数|管用)了?|(?:失去|丧失|没有?了?)(?:法律)?效力|[废停]了|${ENDS})`,
  SUPERSEDED = "(?:取代|代替|替代|顶替|接替|接续|替换|承接)",
  CHANGED = "(?:修改|修订|修正|更正|订正)",
  ALTERED = "(?:调整|变更|改动|更新|补充|增补|改写)",
  TURNED_INTO = "(?:改为|改成|改由|换成)";
/** Before it: what is done to the document that is named next. */
const DOES_END = `(?:废止|废除|废掉|作废|取消|撤销|撤回|淘汰|停用|弃用|(?:停止|终止|中止|暂停|${NO_MORE})${APPLIED}|终止|(?:${NO_MORE}|不用|不必)(?:按照?|依[据照]?|参照|遵[守照])|${SUPERSEDED})`,
  FORMER = "(?:原来?的?|旧的?|老的?|以前的?|此前的?|一批|以下|下列|这份|:)*",
  ANY_EFFECT = `(?:${DOES_END}|${CHANGED}|${ALTERED})`,
  /** Signs that stand in the sentence around a name without marks and not in it. */
  NO_NAME_HAS = "的了不再改按依据由要可能须应是有为在对把将向从自与和及以用会没无这那该本其各",
  /** 办法, 方法, 做法, 执法, 违法 and 合法 are no laws. */
  A_LAW = "(?:法典|法律|条例|法令|(?<![办方做算用看想说执司违合依非手疗书技立守宪])法)",
  A_NAME = `[^,;。:()《》、${NO_NAME_HAS}${NAME}]`,
  /** A law by the short name it goes by, right behind such a word or at the head of a clause: “修改矿业投资法”. */
  BY_SHORT_NAME = new RegExp(
    `(?<=^|[,:、(]|${ANY_EFFECT}了?${FORMER})(?!${ANY_EFFECT})${A_NAME}{2,14}?${A_LAW}(?=$|[,:、()的第中]|不再|同时|自|从|被|由|已|将|废|失|作|无|停|终|到此)`,
    "gu",
  );

const WHEN = "(?:自|从|于|到|至|待|随|在)[^,的]{0,24}?(?:之日|当天|那天|起|后|时|施行|生效|实施|公布|发布|日|月|年底?)+",
  ANYHOW = String.raw`(?:同时|随即|即行|即日|相应|一并|随之|已经?|将|予以|依法|全部|整[体个]|全文|正式|现在|目前|今后|以后|此后|从此|就此|也|都|均|就|则|便|自动|即|${WHEN}|\d{4}年(?:\d{1,2}月)?(?:\d{1,2}日)?|起|:)*`,
  /** All that a document says; what else it speaks of (“《……》给的优惠”) is not the document. */
  WHAT_IT_SAYS = "(?:规定|内容|要求|标准|条款|条文|效力|执行|适用|施行|实施)",
  /** Without marks and without a number, where it is said to be gone: “采矿权登记管理暂行规定同时废止”. */
  UNMARKED = new RegExp(
    `(?<=^|[,:、(后起日])(?![新本该此这])${A_NAME}{2,24}?(?:规定|办法|细则|规则|决议|通知|公告|通告|规范|规程|条例|${ALSO_THINGS})(?=(?:的?(?:全部|所有|各[条章])?的?${WHAT_IT_SAYS})?${ANYHOW}(?:${GONE}|(?:由|被)[^,]{1,20}?${SUPERSEDED}))`,
    "gu",
  );
/** `by`: a body is named as the one whose it is. */
type Named = { is: (target: Target) => boolean; old: boolean; by: boolean };

/** Our words with a sign for every document, and what each stands for, in their order. */
function named(text: string): { words: string; documents: Named[] } {
  const found: (Named & { from: number; to: number })[] = [];
  const folded = foldKeepingPositions(text, "NFKD");
  const take = (from: number, to: number, is: Named["is"], old = false) => {
    if (found.some((one) => from < one.to && to > one.from)) return;
    const by = ITS_BODY.before.test(folded.slice(0, from)) || ITS_BODY.within.test(folded.slice(from, to)) || ITS_BODY.behind.test(folded.slice(to));
    found.push({ from, to, is, old, by });
  };
  for (const { cited, from, to } of instrumentsIn(text)) take(from, to, ({ citation }) => sameDocument(citation, citationLabel(cited)));
  for (const { citation, from, to } of mentionsIn(text)) take(from, to, (target) => sameDocument(target.citation, citation));
  for (const { 0: words, index, groups } of folded.matchAll(BY_NUMBER)) {
    const number = (groups!.number ?? groups!.n!).replace(/\D/gu, ""),
      year = groups!.year ?? groups!.y;
    take(index, index + words.length, ({ citation }) => {
      const key = citationKey(citation);
      return key?.number === number && (!year || !key.year || key.year.endsWith(year));
    });
  }
  // Nobody can say which one these are; only where nothing of the kind is done at all it is wrong for sure.
  for (const { 0: words, index } of folded.matchAll(OLD_ONE)) take(index, index + words.length, () => true, true);
  for (const { 0: words, index } of folded.matchAll(BY_SHORT_NAME)) take(index, index + words.length, () => true);
  for (const { 0: words, index } of folded.matchAll(UNMARKED)) take(index, index + words.length, () => true, true);
  found.sort((a, b) => a.from - b.from);
  let words = "",
    at = 0;
  for (const { from, to } of found) {
    words += folded.slice(at, from) + NAME;
    at = to;
  }
  return { words: (words + folded.slice(at)).replace(/\s+/gu, ""), documents: found };
}

const VERBS = /\b(?<repeals>abrog|der[oó]g|revoc|sin efecto)|\b(?:modific|modif[íi]|sustit|rectific|incorpor|prorrog|pr[óo]rrog)/giu;
/** What the title of an Argentine document says it does to others, by the verb before each: “Abrogación Resolución General Conjunta N° 1.641 de la … y N° 11 de la …”. */
export function targetsInTitle(title: string): Target[] {
  const verbs = [...title.matchAll(VERBS)];
  if (!verbs.length || HAN.test(title)) return [];
  const numbers = [...title.matchAll(/\bN(?:ros?\b\.?|[°º])\s*(\d[\d.]*)/giu)].map(({ 1: number, index }) => ({
    citation: `Resolución N° ${number}`,
    from: index,
  }));
  return [...mentionsIn(title), ...numbers].map(({ citation, from }) => {
    const at = Math.max(
        0,
        verbs.findLastIndex(({ index }) => index < from),
      ),
      does = title.slice(verbs[at]!.index, verbs[at + 1]?.index),
      clauses = /\bart(?:[íi]culos?\b|s?\.)|\banexos?\b|\bparcial/iu.test(does) ? [SOME_ARTICLES] : null;
    return { relation: verbs[at]!.groups!.repeals ? "repeals" : "updates", citation, clauses };
  });
}

/** What rests on a document does nothing to it: “按《……》第六条取消资格”, “与《……》不一致的规定废止”. */
const RESTS_ON = /(?:按照?|依照?|依据|根据|违反|参照|遵照|符合|适用|执行|见|与|比照?)$/u,
  /** What somebody still has to do, or did before: “省里要修订《……》”, “新修订的《……》”. */
  NOT_YET = /(?:(?<!主)要|(?<!相)应当?|必须|须|需要?|可以|负责|组织|抓紧|尽快|研究|建议|计划|拟|每(?:隔)?[^,]{0,4}[年月])[^,]{0,30}$|[新经]$/u,
  /** Before a name: the word, and who made it or what it is called: “废止矿业秘书处……”, “废止由矿业秘书处2018年发布的……”, “修改了矿业投资法（……”. */
  DOES = new RegExp(
    `(?<some>部分)?(?:(?<ends>${DOES_END})|(?<changes>${CHANGED}|${ALTERED}))(?:了|过|掉)?${FORMER}(?:由?(?:[^,的]{0,16}${A_BODY})?${WAS_MADE}的)?(?:(?!依|按|根据|在|对|由|向|与|违反|经|因|从|自)[^,的]){0,20}$`,
    "u",
  ),
  AT_THE_END = "(?=了?(?:$|[,)]))";
/** Behind a name, and behind a part of it. */
const DONE = new RegExp(
    `^[)]?(?<part>[^,]{0,30}?),?${ANYHOW}(?:(?<ends>(?:被)?${GONE}|(?:由|被)[^,]{1,20}?(?:${SUPERSEDED}|废止|废除|取消|撤销|终止)|被${SUPERSEDED})|(?<changes>(?:(?:由|被)[^,]{1,20}?|被)?(?:(?:作了|作出了?|进行了?|做了).{0,4})?(?:${CHANGED}(?=为|成|如下|了?(?:$|[,)]))|${ALTERED}${AT_THE_END})|${TURNED_INTO}|不再|(?:有了?(?:所|些|新的?|较?大的?)*(?:${CHANGED}|${ALTERED}|变[化动])|[改换变]了)${AT_THE_END}))(?<rest>.*)$`,
    "u",
  ),
  /** “本办法是对《……》的修订” */
  IS_ONE_TO = /(?:是|作为|属于)对$/u,
  OF_IT = new RegExp(`^[)]?的?(?:全面|部分|局部|整体|重新|一次)*(?<does>${SUPERSEDED}|${CHANGED}|${ALTERED})${AT_THE_END}`, "u"),
  BY_IT = new RegExp(`^[)]?(?:同时|所|已经?|全部)*(?:${SUPERSEDED}|废止|废除|取消|撤销|终止)`, "u"),
  JOINS = /^[)]?(?:、|和|及|以及|与|或|并|(?=[(]))/u,
  /** What the words behind a name mean of it: some part, or all that it says. */
  PART = new RegExp(`^(?:中|里|的|内|其中)*[^,]*?(?:第[^,]{1,14}[条款项编章节]|附件[一二三四五六七八九十\\d]*|部分|${WHAT_IT_SAYS}|不一致的?|抵触的?)$`, "u"),
  /** “第3条”, “附件二”, and “有关规定”, “与本办法不一致的”; “的规定” and “全部条款” are all of it. */
  NUMBERED = /第[^条款项编章节]*[条款项编章节]|附件/u,
  SOME = /部分|有关|相关|不一致|抵触|冲突|不符/u,
  /** “关于废止……的决定”: the last words name the one that does it. */
  OF_THE_TITLE = new RegExp(`^的${KINDS}$`, "u");
type Effect = { does: "repeals" | "updates"; part: string | null };
const effect = (does: Effect["does"], words: string, some = false): Effect => ({
  does,
  part: NUMBERED.test(words) || SOME.test(words) ? words : some ? "部分" : null,
});
/** “第5/2020号决议（能源秘书处）作废”: what a bracket behind a name adds to it, but for a part of the document. */
const ADDED = new RegExp(`(?<=${NAME})[(](?![^()]*(?:${NUMBERED.source}|${SOME.source}))[^()${NAME}]*[)]`, "gu");
/** What is done to each document of a sentence, by the words before it and behind it. */
function effectsIn(words: string): (Effect | null)[] {
  const pieces = words.replace(ADDED, "").split(NAME),
    out: (Effect | null)[] = [];
  const partOf = (behind: string) =>
    behind
      .replace(/^[)]/u, "")
      .split(",")[0]!
      .replace(OF_THE_TITLE, "")
      .replace(/(?:、|和|及|以及|与|或|并|等)+$/u, "");
  for (const [n, before] of pieces.slice(0, -1).entries()) {
    const does = NOT_YET.test(before.replace(DOES, "")) && DOES.test(before) ? null : before.match(DOES)?.groups,
      behind = partOf(pieces[n + 1]!),
      joined = n > 0 && !before.includes(",") && /(?:、|和|及|以及|与|或|并|[(])$/u.test(before);
    if (does) {
      // “取消《……》给的优惠”, “不再按《……》办理”: the first speaks of something else, the second of the document.
      const its = !behind || PART.test(behind) || !!does.changes || /(?:按照?|依[据照]?|参照|遵照)$/u.test(before),
        // What takes the place of an annex changes the document.
        ends = does.ends && !(NUMBERED.test(behind) && new RegExp(`^${SUPERSEDED}$`, "u").test(does.ends));
      out.push(its ? effect(ends ? "repeals" : "updates", PART.test(behind) ? behind : "", !!does.some) : null);
    } else out.push(joined && out[n - 1] ? effect(out[n - 1]!.does, PART.test(behind) ? behind : "") : null);
  }
  for (let n = pieces.length - 2; n >= 0; n--) {
    if (out[n] || RESTS_ON.test(pieces[n]!)) continue;
    // “第1号法律由第2号法律取代”: the second does it to the first.
    if (/^[)]?(?:由|被)$/u.test(pieces[n + 1]!) && BY_IT.test(pieces[n + 2] ?? "")) {
      out[n] = effect("repeals", "");
      out[n + 1] = null;
      continue;
    }
    const behind = pieces[n + 1]!,
      one = IS_ONE_TO.test(pieces[n]!) ? behind.match(OF_IT)?.groups : null,
      done = behind.match(DONE)?.groups,
      last = n === pieces.length - 2;
    // “第77号决议废止了第45号决议”: what stands before the verb does it.
    if (one) out[n] = effect(new RegExp(`^${SUPERSEDED}$`, "u").test(one.does!) ? "repeals" : "updates", "");
    else if (done && (last || !/^了?$/u.test(done.rest!)) && (!done.part || PART.test(done.part)))
      out[n] = effect(done.ends ? "repeals" : "updates", done.part!);
    else if (!last && out[n + 1] && JOINS.test(behind.replace(partOf(behind), ""))) out[n] = effect(out[n + 1]!.does, partOf(behind));
  }
  return out;
}

/**
 * The words of ours by which something is done to a document that the program has not read, or to all of one of which it
 * has read a part. Of two that are `shared`, each of another body and both of one number, none is told with its body.
 */
export function saidOfOthers(text: string, targets: readonly Target[], shared: (citation: string) => boolean = () => false): string | null {
  for (const sentence of text.split(/[。；;\n]/u)) {
    const { words, documents } = named(sentence);
    for (const [n, done] of documents.length ? effectsIn(words).entries() : []) {
      const { is, old, by } = documents[n]!;
      if (!done || (old && done.does === "updates")) continue;
      const { does, part } = done;
      const read = targets.some((target) => {
        if (!is(target) || (by && shared(target.citation))) return false;
        if (does === "updates") return true;
        if (target.relation !== "repeals" || !target.clauses !== !part) return false;
        return !part || !NUMBERED.test(part) || holdsParts(target.clauses!.join("、"), part);
      });
      if (!read) return clip(words.replaceAll(NAME, "……"), 60);
    }
  }
  return null;
}
