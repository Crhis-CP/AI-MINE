/**
 * Until when anyone may comment on a Chinese draft, and where to (TASK-1064). Pure. It is the notice that asks for comments.
 * The draft printed with it wants reports, and “意见” too, by days of its own; so nothing is read behind the notice's own date
 * or the title of the draft, nor where there is no notice at all. Of two days nobody here can say which holds: none is told.
 */
import { clip, type Lifecycle, spoken } from "./lifecycle.ts";
import { chineseNumber } from "./provisions.ts";
import { addDays, addMonths, writtenDates } from "./written-dates.ts";
import { namedDocuments, plainName } from "./zh-names.ts";
import { DATE, foldLine, NUMERAL } from "./zh-words.ts";

/** “关于……的通知（征求意见稿）”, or the brackets on a line of their own; in a list of annexes it has a number before it. */
const DRAFT_TITLE = /^(?!附\s*件|[(]?\d{1,2}\s*[.、)])[^。,;:《》]{0,80}(?:稿|草案)\s*[)]?$/u,
  RULES = /^第一[章条]/u,
  /** “某省自然资源厅 2026年12月1日” */
  CLOSES = new RegExp(`^[^。,;:]{0,40}?${DATE}$`, "u"),
  withoutStage = (name: string) => plainName(name).replace(/[(][^()]{0,12}(?:稿|草案)[)]$/u, "");
/**
 * Where the notice ends: at the rules, at the title of the draft, or behind the date under it. Its own title, which names
 * the draft, may be printed over several lines.
 */
function endOfNotice(folded: string, title: string): number {
  const names = new Set(namedDocuments(folded, folded).map(({ name }) => withoutStage(name)));
  let at = 0,
    said = false,
    ofTitle = plainName(foldLine(title));
  for (const line of folded.split("\n")) {
    const from = at,
      text = line.trim();
    at += line.length + 1;
    if (RULES.test(text)) return from;
    if (!said && plainName(text) && ofTitle.startsWith(plainName(text))) {
      ofTitle = ofTitle.slice(plainName(text).length);
      continue;
    }
    if ((said || !ofTitle) && !text.startsWith("《") && (DRAFT_TITLE.test(text) || names.has(withoutStage(text)))) return from;
    if (said && CLOSES.test(text)) return at;
    said ||= /[。,;]/u.test(text);
  }
  return folded.length;
}
/** That somebody puts a text up there, and it is not a draft that speaks of asking others: “现公开征求意见”, “我部起草了……”. */
const PUTS_UP = new RegExp(
    [
      String.raw`《[^》\n]{2,160}(?:稿|草案)\s*[)]?\s*》|》\s*[(][^()\n]{0,12}(?:稿|草案)\s*[)]|(?:起草|修订|制定|拟定|编制)(?:形成|完成)?了`,
      String.raw`(?:公开|现|向社会|关于|就|再次|书面|广泛)[^。\n]{0,160}(?:征求|征集|听取)[^。\n]{0,80}(?:意见|建议)(?!稿)`,
      String.raw`(?:征求|征集)(?:意见|建议)\s*的?(?:截止|时间|期)|如有[^,。\n]{0,8}(?:意见|建议)|请[^。\n]{0,80}(?:意见|建议)[^。\n]{0,40}(?:反馈|发送|寄)`,
    ].join("|"),
    "u",
  ),
  TELLS_OTHERS_TO = /(?:应当?|必须|须|要)[^,。\n]{0,60}(?:征求|征集|听取)/u;

/** “12月31日”: the year is that of the first such day behind the issue. */
const DAY = `(?:${DATE}|${String.raw`${NUMERAL}\s*月\s*${NUMERAL}\s*日`})`,
  /** “（星期四）”, “17:00”, “下班” */
  HOUR = String.raw`\s*(?:[(][^()]{1,10}[)]\s*)?(?:\d{1,2}\s*[:时点][^,。;前止]{0,6})?\s*(?:下班|当天|当日)?\s*`,
  FROM_A_DAY = String.raw`(?:(?<since>${DATE})|即日|今日|[^,。;:]{0,12}之日)\s*起?\s*(?:至|到|截至|-|—|~|–)+\s*(?<last>${DAY})`,
  SO_LONG = String.raw`(?<n>${NUMERAL})\s*(?:个\s*)?(?<unit>工作日|月|日|天)`;
/**
 * Until when, in the ways that a call for comments has; `by`: it may say behind the day what is wanted by then, and
 * otherwise it has said so before.
 */
const COMMENT: readonly { form: RegExp; by: boolean }[] = [
  {
    form: new RegExp(String.raw`(?:(?:时间|期限|日期|期)\s*(?:为|是|:)?\s*(?:自|从)?|(?:时间|期限|期)[^。;]{0,16}?(?:自|从|[(]))\s*${FROM_A_DAY}`, "gu"),
    by: false,
  },
  { form: new RegExp(String.raw`(?:截止|截至|截止到)\s*(?:时间|日期|期限|日)?\s*(?:为|是|:|到|至)*\s*(?<last>${DAY})`, "gu"), by: false },
  { form: new RegExp(String.raw`(?<![限间期]\s*)(?:自|从|于|在)\s*${FROM_A_DAY}`, "gu"), by: true },
  { form: new RegExp(`(?<last>${DAY})${HOUR}(?:之前|以前|前|止)`, "gu"), by: true },
  { form: new RegExp(String.raw`(?:公布|发布|公告|通知|刊登|印发)之日起\s*${SO_LONG}\s*内`, "gu"), by: true },
  {
    form: new RegExp(String.raw`(?:时间|期限|期|为期)\s*(?:为|是|:|共)*\s*(?:(?:自|从)?[^,。;]{0,12}之日起\s*(?:计算\s*)?)?${SO_LONG}(?!\s*(?:内|前))`, "gu"),
    by: false,
  },
];
const OPINION = /意见|建议|反馈|征[求集]|公示/u,
  OPINIONS = /(?<!无|整改|处理|处置|落实|审[查核批]|评审|验收|指导|实施)(?:意见|建议)(?!稿|的?(?:采纳|处理)情况)/u,
  /** What stands for them: “研究”, and the draft; and what else may be wanted by a day of its own. */
  ASKS = /意见|建议|征求|征集|研究|审阅|稿/u,
  WANTED = /名单|联系|报名|参会|参加|回执|座谈|会议|人员/u,
  DOES = /报|提交|提供|反馈|完成|开展|组织|召开|落实|出台|制定|汇总/u,
  /** Whom a draft binds; the public is asked: “各市应当于……前将……意见报省厅”. */
  DUTY = /应当?|必须|(?<![务无])须|(?<![需重])要(?!求)/u,
  FEEDBACK = /(?:反馈|修改|书面)\s*(?:意见|建议)|(?:意见|建议)[^,]{0,12}反馈/u,
  /** “书面反馈”, “登录平台（……）反馈我部”, and not “反馈联系方式” or “将落实情况反馈我部”. */
  ANSWERS =
    /^\s*(?:书面|统一|集中|及时|一并|正式|直接|汇总后?|(?:以|通过|登录|按|用|经)[^,将把]{1,80}?(?=反馈|函复|回复|答复|报送|提交|发送|寄))*(?:反馈|函复|回复|答复|报送|提交|发送|寄送?)(?:\s*$|[,(]|至|到|给|我|本[部厅局司处院委署室办]|[^,将把的]{1,20}(?:部|厅|局|司|处|院|委|署|室|办|中心)\s*(?:$|[,(]))/u,
  /** “截止时间为”, “反馈截止时间:”, “公示期自即日起至”, “公示时间为30天(” */
  UNTIL_WHEN = new RegExp(
    String.raw`^\s*(?:\d{1,2}[.、])?\s*(?:公示|公告|反馈|提交|征集|收集|受理|接收)*[的为]?(?:截止|时间|日期|期限|期)+(?:到|至|为|是|:|自|从|\s)*(?:${NUMERAL}\s*(?:个?工作日|日|天)\s*[(,]?\s*(?:自|从)?\s*)?(?:(?:即日|[^,]{0,8}之日)\s*起?\s*(?:至|到)?)?(?:本)?(?:公布|发布|公告|通知|刊登|印发)?$`,
    "u",
  );
/**
 * Whether it is opinions that a clause wants by the day in the words from `start` to `to`: it says so before that day, or
 * asked for them just before; where they are to be sent `by` then, it may say so behind it.
 */
function wantsOpinions(clause: string, { start, day, to, by }: Record<"start" | "day" | "to", number> & { by: boolean }): boolean {
  const plain = (words: string) => words.replace(/《[^》]*(?<!表)》/gu, "").replace(/视为[^,]*/gu, "");
  const before = clause.slice(0, by ? day : start).split(","),
    lead = plain(before.at(-1)! + (by ? "" : clause.slice(start, day))),
    above = before.at(-2);
  if (OPINIONS.test(lead)) return true;
  const asked = above === undefined || (ASKS.test(above) && !WANTED.test(above));
  if (UNTIL_WHEN.test(lead) && asked) return true;
  if (!by) return false;
  const next = clause.slice(to).search(new RegExp(`${DAY}[^,]{0,6}前`, "u")),
    behind = plain(clause.slice(to, next < 0 ? undefined : to + next)).replace(/^[\s,]+/u, ""),
    first = behind.split(",")[0]!;
  if (DUTY.test(lead)) return FEEDBACK.test(first);
  if (OPINIONS.test(first)) return true;
  if (ANSWERS.test(behind)) return asked;
  return !WANTED.test(behind) && !DOES.test(first) && OPINIONS.test(behind);
}
const ADDRESS = /https?:\/\/[a-z0-9./?=&_%:#~-]+|www\.[a-z0-9./?=&_%:#~-]+|[a-z0-9_.+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gu,
  POST = /(?:通讯|通信|来信|信函|邮寄|寄送|联系)?地址\s*:\s*([^。;\n:]{6,100}?)(?=\s*(?:[(]?邮编|[(]?邮政编码|收件|联系|电话|传真|[,。;\n]|$))/gu;
/** The day that these words name; one without a year is the first such day from `since` on. */
function dayFrom(words: string, since: string | null): string | null {
  const [written] = writtenDates(words);
  if (written || !since) return written?.date ?? null;
  const year = Number(since.slice(0, 4));
  return [year, year + 1].map((one) => writtenDates(`${one}年${words}`)[0]?.date ?? "").find((date) => date >= since) ?? null;
}
/** `about`: when so many days from its issue are over, near enough to tell whether a day named beside them can be meant. */
type Asked = { from: string | null; until: string | null; how: string | null; zh: string; about: string | null };
/** Until when a clause wants opinions, in any of those ways. */
const askedUntil = (clause: string, issued: string | null): Asked[] =>
  COMMENT.flatMap(({ form, by }) =>
    [...clause.matchAll(form)].flatMap(({ 0: words, index: start, groups }): Asked[] => {
      const { since, last, n, unit } = groups ?? {},
        day = start + (since ? words.indexOf(since) : words.lastIndexOf(last ?? (by ? words : n!)));
      if (!wantsOpinions(clause, { start, day, to: start + words.length, by })) return [];
      if (!last) {
        const many = chineseNumber(n!.replace(/\s/gu, "")) ?? 0,
          about = issued && (unit === "月" ? addMonths(issued, many) : addDays(issued, unit === "工作日" ? Math.ceil((many * 7) / 5) : many));
        const span = words.slice(words.lastIndexOf(n!)).replace(/\s+|内$/gu, "");
        return [{ from: null, until: null, how: null, about, zh: `${words.includes("之日起") ? "发布之日起" : ""}${span}内可以提意见` }];
      }
      const from = since ? dayFrom(since, null) : null,
        until = dayFrom(last, from ?? issued);
      // “截至……，共收到意见120条”
      if (!until || (issued && until < issued)) return [];
      const how = !since && !writtenDates(last).length ? "推算：原文没有写年份，按发布以后的第一个这样的日子算" : null;
      return [{ from, until, how, about: until, zh: `意见收到 ${spoken(until)}` }];
    }),
  );
const DAYS_APART = 5;
/** `issued`: the day under the notice, or that of its page. */
export function commentPeriod(text: string, printed: string, { title, issued }: { title: string; issued: string | null }): Lifecycle["comment"] {
  const folded = printed.slice(0, endOfNotice(printed, title)),
    found: (Asked & { at: number; raw: string })[] = [];
  let putUp = false,
    from: number | null = null;
  for (const { 0: sentence, index: at } of folded.matchAll(/[^。\n]+/gu)) {
    putUp ||= PUTS_UP.test(sentence) && !TELLS_OTHERS_TO.test(sentence);
    if (!putUp || !OPINION.test(sentence)) continue;
    from ??= at;
    const raw = clip(text.slice(at, at + sentence.length).trim(), 300);
    for (const asked of sentence.split(";").flatMap((clause) => askedUntil(clause, issued))) found.push({ ...asked, at, raw });
  }
  const first = found.find(({ until }) => until) ?? found[0],
    agrees = (one: (typeof found)[number]) =>
      first!.until && one.until
        ? one.until === first!.until
        : first!.until
          ? one.at === first!.at || (!!one.about && one.about >= addDays(first!.until, -DAYS_APART) && one.about <= addDays(first!.until, DAYS_APART))
          : one.about === first!.about;
  if (!first || !found.every(agrees)) return null;
  const where = new Set<string>(),
    asks = folded.slice(from!);
  for (const m of asks.matchAll(ADDRESS)) where.add(text.slice(from! + m.index, from! + m.index + m[0].length).replace(/[.,:]+$/u, ""));
  for (const m of asks.matchAll(POST)) {
    const at = from! + m.index + m[0].indexOf(m[1]!);
    where.add(`来信地址：${text.slice(at, at + m[1]!.length).trim()}`);
  }
  const { about: _, ...told } = first;
  return { ...told, where: [...where].slice(0, 5) };
}
