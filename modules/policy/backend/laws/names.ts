/** 一份规定的名字：草案和后来的正式文件靠它对上，没有文号的草案靠它叫得出来。 */
import { ownNames, plainName } from "../core/zh-names.ts";

/** “（征求意见稿）”“（修订草案）” */
const DRAFTED = /[（(][^（）()]*(?:征求意见|草案|送审|讨论)[^（）()]*[）)]/u,
  /** 这些和“（试行）”都不算名字。 */
  STAGE = /\s*[（(][^（）()]*(?:征求意见|草案|送审|讨论|试行|暂行)[^（）()]*[）)]/gu,
  /** 书名号前后只有这些字，才是拿它征求意见：“关于公开征求《……》意见的通知”“《……》修订草案”。 */
  ASKED_BEFORE = /(?:^|关于|[就对]|征[求集])(?:再次|公开|广泛|向社会|征[求集]|[就对])*$/u,
  ASKED_BEHIND = /^(?:修[订改正]|草案|稿|再次|公开|广泛|向社会|征[求集]|意见|建议|的|函|公告|通知|通告|公示|启事)*$/u,
  /** “关于印发《……》的通知（征求意见稿）”，要出的也是它。 */
  ISSUED_BEFORE = /(?:印发|发布|公布|颁布)$/u;
const withoutStage = (name: string) => name.replace(STAGE, "").trim();

/**
 * 草案的标题里，要出的是哪一份：书名号里或者紧跟着写了“征求意见稿”的；都没写的，只有一个书名号、说的就是拿它征求意见才算。
 * “《矿山安全法》实施条例（征求意见稿）”“关于修改《……》的决定（征求意见稿）”是另一份，不是书名号里的那份。
 */
function proposed(title: string): string[] {
  const named = [...title.matchAll(/《([^《》]+)》(?:\s*[（(][^（）()]*[）)])?/gu)];
  const marked = named.filter(([words]) => DRAFTED.test(words)),
    [only, ...others] = named;
  const asked = () => {
    if (!only || others.length) return false;
    const [before, behind] = [title.slice(0, only.index), title.slice(only.index + only[0].length)];
    return ISSUED_BEFORE.test(before) ? ASKED_BEHIND.test(withoutStage(behind)) : ASKED_BEFORE.test(before) && ASKED_BEHIND.test(behind);
  };
  return (marked.length ? marked : asked() ? [only!] : []).map(([, name]) => withoutStage(name!));
}
/** 书名号后面只有这些，印发、公布的才是书名号里那一份；“……》实施细则的通知”“……》的通知的补充通知”是另一份。 */
const ISSUES_IT =
    /^(?:\s*[（(][^（）()]*[）)])*\s*(?:$|[.…。、等和及与并]|以及|[两二三四五六七八九十\d]+[个项部件份](?:规范性)?文件|(?:(?:强制性|推荐性)?(?:国家|行业|地方|团体)标准)?的?(?:通知|公告|通告|决定|命令|令|函|批复)(?!的))/u,
  /** “关于公布废止《……》等文件的公告”“关于发布修改《……》的决定”，也不是书名号里那几份；“关于修订印发《……》的通知”是。书名号里可以再有书名号。 */
  UNDOES = /(?:(?:废止|失效|撤销)\s*(?:修[改正订])?\s*(?:印发|发布|公布)?|修[改正订])\s*(?:《(?:[^《》]|《[^《》]*》)+》[\s、和及与]*)+/gu,
  UNDONE = /^(?:废止|失效|撤销|修[改正订])/u;
/** 正式文件的标题说的是哪几份，照标题的写法，不带书名号：印发、公布别的文件的，是那几份；不是的，就是它自己。 */
export function titleNames(title: string): string[] {
  const said = title.replace(UNDOES, plainName);
  return ownNames(ISSUES_IT.test(said.slice(said.lastIndexOf("》") + 1)) ? said : plainName(said)).filter((name) => !UNDONE.test(name));
}
/**
 * 标题说的是哪几份规定，不带国名、阶段和“关于”前面的机关名，草案和正式文件靠它对上。“关于做好《……》实施工作的通知”
 * 不是那份规定。“实施细则”“管理办法”这么短的，认不准是谁的，不算。
 */
export function ruleNames(title: string, draft: boolean): string[] {
  const own = draft ? proposed(title) : titleNames(title);
  return (own.length ? own : [title])
    .map((name) => plainName(withoutStage(name)).replace(/^中华人民共和国/u, ""))
    .map((name) => name.slice(Math.max(0, name.indexOf("关于"))))
    .filter((name) => name.length > 4);
}
/** “关于修改部分规章的决定”这样的，各部门都发，光看名字认不准是谁的；《矿山安全规定》只有一份。 */
export const isPlainTitle = (name: string) => name.includes("关于");
/** “关于废止部分文件的公告”“自然资源部公告”，同一个部门一个月里能发好几份，名字一样也未必是同一份。 */
export const isReused = (name: string) => /废止|失效|撤销|清理|修[改正订]|^(?!.*关于).*(?:公告|通告|令)$/u.test(name);
/** 标题里“关于”前面写着的机关；没写的，照 otherwise。 */
export function issuersIn(title: string, otherwise: readonly string[]): readonly string[] {
  const printed = title
    .slice(0, Math.max(0, title.indexOf("关于")))
    .split(/[\s、，]+/u)
    .filter((one) => /(?:部|委|局|院|厅|会|府|署|司|室|处|中心|中央)$/u.test(one));
  return printed.length ? printed : otherwise;
}
/** “《矿山安全规定》征求意见稿”；标题里看不出是哪一份的是 null。 */
export function draftName(title: string): string | null {
  const [name, ...others] = proposed(title);
  return name ? `《${name}》${others.length ? `等 ${others.length + 1} 份` : ""}征求意见稿` : null;
}
