/** 一份规定的名字：草案和后来的正式文件靠它对上，没有文号的草案靠它叫得出来。 */
import { ownNames, plainName } from "../core/zh-names.ts";

/** “（征求意见稿）”“（试行）”，不算名字。 */
const STAGE = /\s*[（(][^（）()]*(?:征求意见|草案|送审|讨论|试行|暂行)[^（）()]*[）)]/u;
const withoutStage = (name: string) => name.replace(new RegExp(STAGE, "gu"), "").trim();

/** 草案的标题里，要出的是哪一份：书名号里写着“征求意见稿”的；都没写，只有一个书名号才算。 */
function proposed(title: string): string[] {
  const named = [...title.matchAll(/《([^《》]+)》(?:\s*[（(][^（）()]*[）)])?/gu)];
  const marked = named.filter(([words]) => STAGE.test(words));
  return (marked.length ? marked : named.length === 1 ? named : []).map(([, name]) => withoutStage(name!));
}
/**
 * 标题说的是哪份规定，不带书名号和国名。正式文件看它印发、公布的是什么：“关于做好《……》实施工作的通知”不是那份规定。
 * “实施细则”“管理办法”这么短的，认不准是谁的，不算。
 */
export function ruleNames(title: string, draft: boolean): string[] {
  const own = draft ? proposed(title) : [];
  return (own.length ? own : ownNames(title)).map((name) => plainName(withoutStage(name)).replace(/^中华人民共和国/u, "")).filter((name) => name.length > 4);
}
/** “《矿山安全规定》征求意见稿”；标题里看不出是哪一份的是 null。 */
export function draftName(title: string): string | null {
  const [name] = proposed(title);
  return name ? `《${name}》征求意见稿` : null;
}
