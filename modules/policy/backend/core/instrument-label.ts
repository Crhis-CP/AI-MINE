/**
 * What readers call an official document (TASK-1064), in the words of the hand-made register (industry/laws): “总统令”,
 * “矿业秘书处决议”, “部门规范性文件”. Its kind comes from the gate, the body that made it from its Chinese name; where
 * either leaves it open there is no name. Pure.
 */
import type { InstrumentGateResult } from "./instrument-gate.ts";

const PROVINCE = /^(?:[^、]{2,6}?省|(?:内蒙古|广西壮族|西藏|宁夏回族|新疆维吾尔)自治区|(?:北京|天津|上海|重庆)市)/u,
  BODY = /(?:部|处|局|署|所|会|行|府)$/u;
/** Bodies readers know by a shorter name. */
const SHORT: Readonly<Record<string, string>> = { 税务和海关局: "税务局", 中央银行: "央行" };

/** “阿根廷经济部矿业秘书处” → 矿业秘书处. */
function bodyOf(authority: string): string {
  const name = authority
    .replace(/（[^）]*）/gu, "")
    .replace(PROVINCE, "")
    .replace(/^阿根廷/u, "");
  const office = name.match(/部([^、]+(?:处|局|署|所|委员会))$/u)?.[1] ?? name;
  return SHORT[office] ?? office;
}

export function instrumentLabel({ kind, change }: Pick<InstrumentGateResult, "kind" | "change">, authority: string, number: string | null): string | null {
  if (!/\p{Script=Han}/u.test(authority)) return null;
  const local = PROVINCE.test(authority),
    bodies = authority.replace(/（[^）]*）/gu, "").split("、"),
    joint = bodies.length > 1 && bodies.every((body) => BODY.test(body));
  const of = (what: string) => {
    const label = joint ? `联合${what}` : `${bodyOf(authority)}${what}`;
    return label.length <= 20 ? label : null;
  };
  /** A rule made by order (“令”) or a document with a file number (“〔2026〕7 号”). */
  const chinese = (byOrder: boolean) => {
    if (/^(?:国务院|中共中央)/u.test(authority)) return byOrder ? "行政法规" : "中央文件";
    if (byOrder) return !local ? "部门规章" : /人民代表大会|人大/u.test(authority) ? "地方性法规" : "地方政府规章";
    return local ? "地方规范性文件" : "部门规范性文件";
  };
  switch (kind) {
    case "ley":
      return local ? "省法律" : "法律";
    case "decreto":
      return local ? "省长令" : "总统令";
    case "dnu":
      return local ? "紧急省长令" : "紧急总统令";
    case "decreto_ley":
      return "法令";
    case "decision_administrativa":
      return "行政决定";
    case "resolucion_conjunta":
      return "联合决议";
    case "resolucion":
      return of("决议");
    case "disposicion":
      return of("处置令");
    case "zh_law":
      return "法律";
    case "proyecto_de_ley":
      return "法案";
    case "proyecto":
    case "zh_draft":
      return "草案";
    case "zh_draft_for_comment":
      return "征求意见稿";
    case "zh_amendment_decision":
      return change === "repeal" ? "废止决定" : "修改决定";
    case "zh_normative_notice":
      return chinese(false);
    case "zh_regulation":
    case "zh_order":
      if (/[〔[]\d{4}[〕\]]/u.test(number ?? "")) return chinese(false);
      return kind === "zh_order" || /令/u.test(number ?? "") || /^国务院$/u.test(authority) ? chinese(true) : null;
    default:
      return null;
  }
}
