// The rule layer in front of the model prefilter (TASK-0786, Owner 2026-12-04: screening error at most 2%). It decides
// only the material it can decide without a model, and only in one direction: BLOCK what is plainly outside metal
// mining. Everything else — every article with any mining, metal, company or resource-country word — goes to the model
// prefilter exactly as today. Pure: it reads only what it is given and is not wired into production yet; the read-only
// replay (scripts/scope-replay.ts) measures it against the model's stored verdicts before any switch is proposed.
import { COUNTRY_TAGS, ENTITIES, MINERAL_TAGS } from "@amp/industry/taxonomy";

/** Stored with every replay row, so a later list change never mixes with an earlier count. */
export const SCOPE_RULES_VERSION = "scope-rules@2";

/** What the rule layer says: block without asking the model, or leave the article to the model. */
export type ScopeRule = "general-department" | "adjacent-department" | "routine-admin";
export type ScopeVerdict = { verdict: "block"; rule: ScopeRule } | { verdict: "model"; signal: string | null };

export interface ScopeMaterial {
  /** The source's display name, e.g. "西藏农业农村厅 · 要闻". */
  sourceName: string;
  title: string;
  /** The feed excerpt or summary, if any. */
  excerpt?: string | null;
  /** The extracted body; only its head is read. */
  body?: string | null;
}

/** How much of the body is read for a signal: the lead of a government notice names its subject early. */
export const BODY_HEAD_CHARS = 1_500;

/**
 * Chinese provincial and national departments whose general news columns are almost never about metal mining:
 * agriculture, health, transport, housing, market supervision, finance, water, human resources, forestry, tax,
 * education, culture and tourism, civil affairs, medical insurance, veterans, sport, statistics. Commerce (its offices
 * abroad report resource-country politics), natural resources, ecology and environment, emergency management (mine
 * safety), state assets (state miners) and industry departments are deliberately not here: their columns carry mining.
 */
const GENERAL_DEPARTMENTS = [
  "农业农村",
  "卫生健康",
  "卫健委",
  "交通运输",
  "住房和城乡建设",
  "住房城乡建设",
  "住建",
  "市场监督管理",
  "市场监管",
  "财政",
  "水利",
  "人力资源和社会保障",
  "人力资源社会保障",
  "人社",
  "林业和草原",
  "林草",
  "税务",
  "教育厅",
  "教育部",
  "文化和旅游",
  "民政",
  "医疗保障",
  "退役军人",
  "体育局",
  "统计局",
];

/**
 * Departments whose columns do carry mining (mine safety, mining-area ecology, mineral rights, state miners, industrial
 * policy), but whose mining items always name it. A separate rule so the replay measures it on its own: it is proposed
 * for the switch only if its blocks agree with the model as well as the general departments' do. Commerce stays out:
 * its offices abroad report resource-country politics and Chinese outbound projects that need no metal word.
 */
const ADJACENT_DEPARTMENTS = [
  "应急管理",
  "生态环境",
  "自然资源",
  "国有资产监督管理",
  "国资委",
  "发展和改革",
  "发展改革",
  "发改委",
  "工业和信息化",
  "工信",
  "科学技术",
  "科技厅",
];

/**
 * A rule text from an adjacent department: a named regulation, catalogue, plan or standard, or a standards programme.
 * Such texts bind every industry they cover, mines included, without naming mining in the title (the national
 * environmental-impact catalogue, a provincial emergency law, a standards list), and the handbook keeps cross-industry
 * rules binding miners in scope (section 2). scope-rules@1 blocked them; on the 2026-12-05 replay all three model PASS
 * verdicts against its adjacent-department blocks were such texts, while they were 12 of 300 sampled blocks the model
 * agreed with. A title cut short before the closing bracket still counts. They go back to the model (TASK-0781).
 */
const RULE_TEXT = /《[^》]*(?:条例|办法|规定|名录|细则|方案|标准|规范|意见|决定|规划|清单|法)|(?:印发|发布|修订|出台|公布)《|行业标准|标准制修订|规范性文件/;

/** Party, personnel and housekeeping notices: blocked from any source when no mining signal is anywhere in them. */
const ROUTINE_ADMIN =
  /党组|党委|党支部|党建|党员|理论学习|中心组|主题教育|学习贯彻|宪法宣誓|宪法宣传|普法|职称|任职资格|招聘|录用|招录|公务员|考试|遴选|慰问|帮扶|驻村|乡村振兴|精神文明|志愿服务|工会|妇联|共青团|离退休|老干部|廉政|纪检|巡视|巡察|作风建设/;

/** Single characters that mean a metal only outside these words (the same idea as publication/mentions.ts). */
const CHAR_GUARDS: Record<string, readonly string[]> = {
  金: [
    "刚果（金）",
    "刚果(金)",
    "资金",
    "基金",
    "现金",
    "金额",
    "金融",
    "美金",
    "租金",
    "奖金",
    "薪金",
    "押金",
    "保证金",
    "本金",
    "罚金",
    "佣金",
    "定金",
    "年金",
    "养老金",
    "公积金",
    "税金",
    "补助金",
    "奖学金",
    "金牌",
    "金奖",
    "金秋",
    "黄金周",
    "金正恩",
    "金砖",
    "金色",
    "金字",
  ],
  银: ["银行", "银团", "银河", "银川", "银联", "银保监", "银发"],
  铁: ["地铁", "铁路", "高铁", "铁道", "铁塔", "铁拳"],
  锡: ["无锡", "锡林郭勒", "锡盟"],
  铅: ["铅笔"],
  矿: ["矿泉水", "矿泉"],
};

/** Words that put an article in front of the model: any one of them is enough. */
const SIGNAL_WORDS: readonly string[] = [
  // the mining trade itself
  "矿",
  "冶炼",
  "冶金",
  "有色",
  "金属",
  "采选",
  "选冶",
  "勘查",
  "勘探",
  "地勘",
  "找矿",
  "储量",
  "资源量",
  "钢",
  "合金",
  "精矿",
  // metals beyond the topic tags
  "铂",
  "钯",
  "钛",
  "钒",
  "铌",
  "钽",
  "铟",
  "镓",
  "锗",
  "铋",
  "镁",
  "硅",
  "铀",
  "石墨",
  "萤石",
  // the topic tags (single characters are guarded above)
  ...MINERAL_TAGS,
  // resource countries other than China: the four prefilter layers pass their politics without a metal word
  ...COUNTRY_TAGS.filter((country) => country !== "中国"),
  "刚果",
  "几内亚",
  "赞比亚",
  "津巴布韦",
  "印尼",
  "蒙古",
  "哈萨克",
  // the companies the score rules name, in every alias
  ...Object.values(ENTITIES).flatMap((entity) => [entity.name, ...entity.aliases]),
];

const LATIN_SIGNALS =
  /\b(?:min(?:e|es|ing|er|ers|eral|erals)|metals?|copper|gold|silver|zinc|lithium|nickel|cobalt|iron ore|aluminium|aluminum|bauxite|rare earths?|tungsten|antimony|smelt(?:er|ing)|ore)\b/i;

function guardedPresent(text: string, word: string): boolean {
  const guards = CHAR_GUARDS[word];
  if (!guards) return text.includes(word);
  let rest = text;
  for (const guard of guards) rest = rest.split(guard).join(" ");
  return rest.includes(word);
}

/** The first mining signal in the text, or null. Exported for the replay's disagreement report. */
export function miningSignal(text: string): string | null {
  for (const word of SIGNAL_WORDS) if (word && guardedPresent(text, word)) return word;
  return LATIN_SIGNALS.exec(text)?.[0] ?? null;
}

/** Which of the two department lists a source's display name falls in, if either. */
export function departmentKind(sourceName: string): "general" | "adjacent" | null {
  if (GENERAL_DEPARTMENTS.some((department) => sourceName.includes(department))) return "general";
  if (ADJACENT_DEPARTMENTS.some((department) => sourceName.includes(department))) return "adjacent";
  return null;
}

/**
 * The rule layer's verdict on one article. A block needs both: no mining signal in the title, excerpt or body head,
 * and a general or adjacent department as the source, or a routine party / personnel / housekeeping title. Anything else is left
 * to the model, so the rule can only remove model calls on material the model blocks anyway; the replay counts how
 * often that "anyway" fails.
 */
export function scopeVerdict(m: ScopeMaterial): ScopeVerdict {
  const text = [m.title, m.excerpt ?? "", (m.body ?? "").slice(0, BODY_HEAD_CHARS)].join("\n");
  const signal = miningSignal(text);
  if (signal) return { verdict: "model", signal };
  const department = departmentKind(m.sourceName);
  if (department === "general") return { verdict: "block", rule: "general-department" };
  if (department === "adjacent") {
    const ruleText = RULE_TEXT.exec(m.title);
    return ruleText ? { verdict: "model", signal: ruleText[0] } : { verdict: "block", rule: "adjacent-department" };
  }
  if (ROUTINE_ADMIN.test(m.title)) return { verdict: "block", rule: "routine-admin" };
  return { verdict: "model", signal: null };
}
