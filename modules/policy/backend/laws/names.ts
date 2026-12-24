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
/**
 * 标题说的是哪几份规定，不带书名号、国名和“关于”前面的机关名。正式文件看它印发、公布的是什么：“关于做好《……》实施工作的通知”
 * 不是那份规定。“实施细则”“管理办法”这么短的，认不准是谁的，不算。
 */
export function ruleNames(title: string, draft: boolean): string[] {
  const own = draft ? proposed(title) : ownNames(title);
  return (own.length ? own : [title])
    .map((name) => plainName(withoutStage(name)).replace(/^中华人民共和国/u, ""))
    .map((name) => name.slice(Math.max(0, name.indexOf("关于"))))
    .filter((name) => name.length > 4);
}
/** “《矿山安全规定》征求意见稿”；标题里看不出是哪一份的是 null。 */
export function draftName(title: string): string | null {
  const [name, ...others] = proposed(title);
  return name ? `《${name}》${others.length ? `等 ${others.length + 1} 份` : ""}征求意见稿` : null;
}
