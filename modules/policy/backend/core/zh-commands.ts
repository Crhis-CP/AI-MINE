/**
 * The small language in which Chinese documents end and change others (TASK-1064): from left to right what the document says
 * of itself, who decides, the names with their parts, the verb, and the end of the sentence. Pure. Where a word is not of
 * this language, nothing is read; what may leave some of a document in force is told as such.
 */
import { AS_WRITTEN, type CitedTarget, SOME_ARTICLES } from "./lifecycle.ts";
import type { Named } from "./zh-names.ts";
import { ITS_NAME, NAME, QUOTATION, type Words } from "./zh-sentences.ts";
import { ACT, DATE, ISSUED, ITSELF } from "./zh-words.ts";

const sticky = (pattern: string) => new RegExp(pattern, "uy");
const DIGITS = "0-9〇零一二两三四五六七八九十百千";
export const NUMBER = `[${DIGITS}]{1,9}`,
  ANY = `${NAME}${ITS_NAME}${QUOTATION}`;
/** What this document calls itself, and what it issues. */
const ITS = `(?:${ITSELF}|${ITS_NAME}|(?:以上|上述|该)?标准|(?:以上|上述|该)文件)`,
  /** From when on: a day, or something that happens to this document itself: “自本通知印发之日起”, “本办法施行后”. */
  WHEN = `(?:(?:自|从|于|在)?(?:${ITS})?(?:正式)?(?:${ACT}|${ISSUED}|发文|下达)(?:之)?(?:日|后|时|起)起?|(?:自|从)?即日起|(?:自|从|于)${DATE}起?)`,
  /** Clauses before the command that are this document's own: when it begins, on what it rests, that it is issued. */
  LEADS = new RegExp(
    `^(?:${[
      `${ITS}.*`,
      "(?:有效|试行|执行|施行|实施)期.*",
      `${WHEN}(?:正式|开始|全面)?(?:${ACT})?`,
      `(?:现|特|兹)(?!行)[^${NAME}]*`,
      `(?:请|望)[^${NAME}]*`,
      `(?:并)?由[^${NAME}]*解释.*`,
      "(?:为|根据|按照|按|依据|依照|鉴于|因|由于|结合|遵照|随着|针对).*",
      "经.{2,80}",
      "(?:同时|此外|另外|据此|因此|为此)",
      `.*以${ITS}为准`,
    ].join("|")})$`,
    "u",
  );
const HEADING = sticky(`第${NUMBER}条[,:]?(?!第|[中的])`),
  ITEM = sticky(`(?:[(]?${NUMBER}[)、.:]|[-—•·*]+)`),
  CLAUSE = sticky("(?:[(][^()]*[)]|[^,:()])*[,:]"),
  /** Who decides, where the sentence says it. */
  DECIDED = sticky(`(?<who>[^,:${ANY}]{0,60}?)(?:研究)?决定[,:]?`),
  AT_ONCE = sticky("(?:现|同时|并|一并|予以|即|也|特此|特|兹|宣布)+"),
  SINCE = sticky(`${WHEN},?`);
const ENDED = `(?:废止(?:执行)?|失效|失去效力|作废|(?:停止|终止)(?:执行|施行|实施|使用)|不再(?:执行|施行|实施|使用|适用|有效))`,
  ENDS = sticky("(?:废止|(?:停止|终止)(?:执行|施行|实施|使用)|不再(?:执行|施行|实施|使用|适用))"),
  PLAINLY = "(?:同时|即行|即|自行|相应|一并|予以|均|也|亦|都|全部|随之|正式|宣布|立即|现)",
  HERE = "(?=$|[,:)])",
  ENDS_BEHIND = sticky(`,?(?<when>${WHEN})?,?${PLAINLY}*${ENDED}${HERE}`),
  ENDS_BUT = sticky(`[(,]?中?除[^${ANY}]{1,60}?外[),]*(?<when>${WHEN})?,?(?:其余|其他)?[^,${ANY}]{0,12}?${PLAINLY}*${ENDED}${HERE}`);

const UNIT = `(?:第${NUMBER}(?:、${NUMBER})*[编章节条款项目](?:之${NUMBER})?|[(]${NUMBER}[)]项?|(?:附件|附表|附录)(?:${NUMBER})?)`,
  /** “第八条第一款”, “附件3” */
  PLACE = sticky(`${UNIT}+`),
  UP_TO = sticky(`(?:至|到|[-—–~])(?=${UNIT})`),
  AND_PLACE = sticky(`(?:、|以及|和|及|与)(?=${UNIT})`),
  LEVELS = "编章节条款项目",
  LEVEL = new RegExp(`第${NUMBER}(?<level>[${LEVELS}])(?:之${NUMBER})?|(?<level>[(])${NUMBER}[)]项?`, "gu"),
  IN_IT = sticky("(?:中的?|内的?|的)"),
  /** “中的“……”和“……””: words of the article before it. */
  ITS_WORDS = sticky(`中?的?${QUOTATION}(?:(?:、|,|和|及|与|以及|或者?)${QUOTATION})*`),
  SAID_THERE = sticky("的?(?:规定|内容|条款|条文|表述|要求)"),
  /** Some of it, without saying which: “中与本办法不一致的规定”, “有关押金的内容”. */
  SOME = `(?:中的?|内的?|的|有关|相关|部分|个别|关于|涉及|规定的|与)[^,:${ANY}]{0,80}?(?:规定|内容|条款|条文|部分|要求|事项|标准|政策|表述|措施|程序|的)`,
  SOME_ENDS = sticky(`${SOME}(?=,?(?:${WHEN})?,?${PLAINLY}*${ENDED}${HERE})`),
  SOME_BEHIND = sticky(`${SOME}(?=$|[,)]|的(?:决定|通知|公告|通告|令)$)`),
  LESS = /除|以外|之外|不含|不包括|保留|继续|仍/u,
  /** All of it and more: “及其配套文件”, “等3件规范性文件”. */
  ALONG = sticky(
    `(?:(?:及|和|与|以及|连同)其?(?:全部|所有|相关|有关|配套|补充|修改|修订|以往|此前)*的?(?:附件(?!${NUMBER})|文件|规定|政策|制度|通知|单|说明|解释|实施细则)+|等(?:${NUMBER})?[件个部项份]?(?:有关|相关|规范性|行政|政策性|部门)*(?:文件|规章|规定|通知|法规|制度|标准)?)(?!第)`,
  ),
  /** Brackets behind a name that take nothing away: “（以下简称《通知》）”, “（2021年版）”. */
  BRACKET = sticky("[(][^()]{0,160}[)]"),
  HARMLESS = /^[(](?:以下(?:简)?称|[a-z0-9/.\-—–]+[)]|[^()]*(?:版|试行|暂行|修订|修正|公布|发布|印发)[)])/u;

const BODY = String.raw`(?:原|我|本|该)?[\p{Script=Han}]{1,40}(?:部|局|厅|委|会|政府|办公室|署|院|省|市|区|司|处|公司|中心|办|行)`,
  YEAR = String.raw`于?\d{4}年(?:${NUMBER}月)?(?:${NUMBER}日)?`,
  /** “2010年5月24日公布，2013年8月29日第一次修正的” */
  MADE = String.raw`[^,:()]{2,80}(?:,\d{4}年[^,:()]{2,60}){0,4}(?:印发|发布|公布|制定|下发|颁布|出台|颁发|施行|实施|修正|修订|批准|批转|转发|通过|试行)的原?`;
/** Who made it and when: “原国土资源部2010年印发的”, “省人民政府办公厅”; and never what rests on it. */
export const WHOSE = `(?:原|${YEAR}|${BODY}(?:${YEAR})?的?|${MADE})?`;
const RESTS_ON = /按照|根据|依照|依据|执行|违反|参照|遵照|贯彻|落实|符合|适用|结合|对照|规定|除|但/u,
  FIRST = new RegExp(`^${WHOSE}$`, "u"),
  NEXT = new RegExp(`^(?:、|,|以及|和|及|与|并)?${WHOSE}$`, "u");

/** “修改为“……””, “作如下修改”, “增加一款”, “删去”. */
const TO = sticky("(?:将|对|把|在|就)"),
  SOMEWHERE = sticky("的?(?:名称|标题|正文|全文|(?:有关|相关|部分|个别)?(?:条款|条文|内容|规定|表述))"),
  CHANGED = sticky(
    `(?:之?[后前]|中|内|末尾?)?(?:统一|分别|均|相应|予以|进行|现|一并|也)*(?:(?:修改|修订|修正|调整|更正|表述|改)为|(?<below>作出?(?:如下|以下|下列|相应)?(?:修改|修订|修正|调整|更正)|(?:修改|修订|修正|调整)如下)|(?:修改|修订|修正)${HERE}|增加(?!的)(?<added>${NUMBER}[编章节条])?|(?:删去|删除)(?=$|[,:)${QUOTATION}]))`,
  ),
  WORDING = sticky(`:?${QUOTATION}?`),
  /** “……修改为“五年”后，各地应当”: told as a thing that was done. */
  DONE_BEFORE = sticky("(?:后|以来|之后|以后|的)"),
  TAKES_OUT = sticky("(?:删去|删除)"),
  MODIFIES = sticky("(?:修改|修订|修正)"),
  ADDS = sticky(`增加${NUMBER}(?:(?<anew>[编章节条])|[款项目])`),
  OVER = sticky(HERE),
  AND_THEN = sticky(",");
/** “下列规范性文件：”, behind which they stand one by one. */
const FOLLOWING = `(?:以下|下列|如下)[^,:${ANY}]{0,24}`,
  FOLLOWING_IN_FRONT = sticky(`${FOLLOWING}:?`),
  FOLLOWING_BEHIND = sticky(`(?:将|对)?${FOLLOWING}?,?(?:${WHEN})?,?${PLAINLY}*${ENDED}:?(?=$|[(${NAME}${DIGITS}])`);

const levelsOf = (part: string) =>
  [...part.matchAll(LEVEL)].map(({ 0: unit, groups }) => ({ unit, level: LEVELS.indexOf(groups!.level === "(" ? "项" : groups!.level!) }));
/** “第二款” behind “第三十条第一款第四项” is 第三十条第二款; behind nothing that has articles nobody knows whose it is. */
function inFull(part: string, before: string | undefined): string {
  const [first] = levelsOf(part);
  if (!first || first.level <= LEVELS.indexOf("条")) return part;
  const above = !before || before.includes("至") ? [] : levelsOf(before).filter(({ level }) => level < first.level);
  return above.length ? `${above.map(({ unit }) => unit).join("")}${part}` : SOME_ARTICLES;
}

export type Item = { named: Named; parts: string[] | null };
export type Found = {
  relation: CitedTarget["relation"];
  items: Item[];
  /** From when on, as far as the command says it. */
  when: string;
  /** Behind its last word. */
  at: number;
  /** A clause on the document itself stands before it. */
  led: boolean;
  /** What is changed is said in the items behind it; which documents are ended is. */
  goesOn: boolean;
};
/** Reads one sentence of `words` from its first word on. */
export function reading({ words: all, names }: Words, start: number, end: number, decides: (who: string) => boolean) {
  const words = all.slice(0, end);
  let at = start,
    when = "";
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

  /** “第八条第一款、第十条至第十二条中的“……””: the parts it names; `before`: the last one named before them. */
  const parts = (before?: string): string[] | null =>
    attempt(() => {
      const out: string[] = [];
      take(IN_IT);
      do {
        const place = take(PLACE)?.[0];
        if (!place) return null;
        const last = take(UP_TO) ? take(PLACE)![0] : null,
          several = last ? null : place.match(new RegExp(`^第(${NUMBER}(?:、${NUMBER})+)([编章节条款项目])$`, "u"));
        const named = inFull(place, out.at(-1) ?? before);
        out.push(
          ...(several ? several[1]!.split("、").map((one) => `第${one}${several[2]}`) : [last && named !== SOME_ARTICLES ? `${named}至${last}` : named]),
        );
        take(ITS_WORDS);
      } while (take(AND_PLACE));
      take(SAID_THERE);
      return out;
    });
  /** “《……》第三条、原国土资源部2010年印发的《……》”: each with the parts that are meant of it. */
  const list = (): Item[] | null =>
    attempt(() => {
      const out: Item[] = [];
      for (;;) {
        const next = words.indexOf(NAME, at),
          between = next < 0 || next - at > 200 ? null : words.slice(at, next);
        if (between === null || RESTS_ON.test(between) || !(out.length ? NEXT : FIRST).test(between)) break;
        at = next + 1;
        let unclear = false;
        for (let more = take(BRACKET); more; more = take(BRACKET)) unclear ||= !HARMLESS.test(more[0]);
        out.push({ named: names.get(next)!, parts: unclear ? [AS_WRITTEN] : parts() });
      }
      return out.length ? out : null;
    });
  const some = (pattern: RegExp): string[] | null => {
    const found = take(pattern);
    return found && [LESS.test(found[0]) ? AS_WRITTEN : SOME_ARTICLES];
  };
  /** “中与本办法不一致的规定” behind the last name is said of each; “第五条” of the last, and of the others who knows. */
  const ofEach = (items: Item[], said: string[] | null): Item[] => {
    const others = said ?? (items.at(-1)!.parts && [AS_WRITTEN]);
    return others ? items.map((one) => ({ ...one, parts: one.parts ?? others })) : items;
  };

  const found = (relation: Found["relation"], items: Item[], goesOn = false): Found => ({ relation, items, when, at, led: false, goesOn });
  const endsInFront = (): Found | null => {
    if (!take(ENDS)) return null;
    if (take(FOLLOWING_IN_FRONT)) return found("repeals", [], true);
    const items = list(),
      said = items && some(SOME_BEHIND);
    if (items && !said) take(ALONG);
    return items && take(OVER) && found("repeals", ofEach(items, said));
  };
  const endsBehind = (): Found | null => {
    if (take(FOLLOWING_BEHIND)) return found("repeals", [], true);
    take(TO);
    const items = list();
    if (!items) return null;
    const but = take(ENDS_BUT),
      said = but ? [AS_WRITTEN] : some(SOME_ENDS);
    if (!said) take(ALONG);
    const ends = but ?? take(ENDS_BEHIND);
    if (!ends) return null;
    when += ends.groups!.when ?? "";
    return found("repeals", ofEach(items, said));
  };
  /** The verb behind the parts, and the new wording; and what it leaves to say of the parts. */
  const changed = (of: string[] | null): { parts: string[]; below: boolean } | null =>
    attempt(() => {
      const verb = take(CHANGED);
      if (!verb) return null;
      take(WORDING);
      if (take(DONE_BEFORE)) return null;
      // A new article beside the eighth leaves the eighth as it is.
      return { parts: verb.groups!.added ? [SOME_ARTICLES] : (of ?? []), below: !!verb.groups!.below };
    });
  /** “增加一条，作为第九条”, “删去第二十六条第三项”; `before`: the part that was named last. */
  const addsOrTakesOut = (before?: string): string[] | null => {
    const adds = take(ADDS);
    if (adds) return adds.groups!.anew || !before ? [SOME_ARTICLES] : [];
    const out = take(TAKES_OUT) && parts(before);
    return out && take(OVER) && out;
  };
  /** The change, and what else is changed of the same document: “，第二款中的“……”修改为“……”，删去第九条”. */
  const andFurther = (first: string[]): string[] => {
    const out = [...first];
    for (let more: string[] | null = first; more; ) {
      more = attempt(() => {
        if (!take(AND_THEN)) return null;
        take(AT_ONCE);
        const said = attempt(() => addsOrTakesOut(out.at(-1)));
        if (said) return said;
        const of = parts(out.at(-1));
        return of && (changed(of)?.parts ?? null);
      });
      if (more) out.push(...more);
    }
    return out;
  };
  const changes = (): Found | null => {
    take(TO);
    const items = list(),
      last = items?.at(-1);
    if (!items || !last) return null;
    if (!last.parts && !take(ITS_WORDS)) take(SOMEWHERE);
    const done = changed(last.parts);
    if (!done) return null;
    const theirs = andFurther(done.parts);
    return found(
      "updates",
      items.map((one) => ({ ...one, parts: one === last ? theirs : (one.parts ?? []) })),
      done.below && !last.parts,
    );
  };
  const takesOut = (): Found | null => {
    const items = take(TAKES_OUT) && list();
    return items?.every((one) => one.parts) && take(OVER) ? found("updates", items) : null;
  };
  /** In a plan “修改《……》” is something still to be done. */
  const modifies = (): Found | null => {
    const items = take(MODIFIES) && list(),
      said = items && some(SOME_BEHIND);
    return (
      items &&
      take(OVER) &&
      found(
        "updates",
        ofEach(items, said).map((one) => ({ ...one, parts: one.parts ?? [] })),
      )
    );
  };
  const command = (): Found | null =>
    attempt(() => {
      when = "";
      const decided = take(DECIDED);
      if (decided && !decides(decided.groups!.who!)) return null;
      take(AT_ONCE);
      when = take(SINCE)?.[0] ?? "";
      take(AT_ONCE);
      return attempt(endsInFront) ?? attempt(takesOut) ?? (decided && attempt(modifies)) ?? attempt(endsBehind) ?? attempt(changes);
    });

  return {
    /** The command, behind the clauses that are the document's own. */
    command: (): Found | null => {
      if (!take(HEADING)) take(ITEM);
      for (let led = false; ; led = true) {
        const read = command();
        if (read) return { ...read, led };
        const clause = take(CLAUSE);
        if (!clause || !LEADS.test(clause[0].slice(0, -1))) return null;
      }
    },
    /** One line of a list, up to its end: “3.《……》（……）第五条”. */
    item: (): Item[] | null => {
      take(ITEM);
      const items = list(),
        said = items && some(SOME_BEHIND);
      if (items && !said) take(ALONG);
      return items && at === end ? ofEach(items, said) : null;
    },
    /**
     * “第二十四条修改为：“……””, “删去第二十六条第三项”: parts of a document that was named before, the last of them being
     * `before`; null for other sentences.
     */
    implied: (before?: string): string[] | null => {
      take(ITEM);
      const said = attempt(() => addsOrTakesOut(before));
      if (said) return said;
      take(TO);
      const of = parts(before),
        done = of && changed(of);
      return done && andFurther(done.parts);
    },
    /** What is meant of a document whose name ends here, and where the words on it end. */
    meant: (): { parts: string[] | null; at: number } => {
      const named = parts() ?? some(SOME_BEHIND);
      return { parts: named, at };
    },
  };
}
