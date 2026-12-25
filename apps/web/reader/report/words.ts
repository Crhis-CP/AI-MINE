// The reports' words in both interface languages; their dates are in dates.ts.
import type { ReportKind } from "@amp/contracts/site";
import { EDITION_TIMES, SITE, withSubject } from "@amp/industry/site";
import type { Locale } from "../i18n/locale.ts";

type Each = Record<ReportKind, string>;

/** 日报, 周报, 月报, also in the titles search engines read. */
export const KIND_LABEL: Each = { daily: "日报", weekly: "周报", monthly: "月报" };
const NAME: Each = { daily: withSubject(KIND_LABEL.daily), weekly: withSubject(KIND_LABEL.weekly), monthly: withSubject(KIND_LABEL.monthly) };

const ZH = {
  // Which report, and which issue.
  label: KIND_LABEL,
  name: NAME,
  kinds: "切换日报、周报、月报",
  issues: (kind: ReportKind) => `${KIND_LABEL[kind]}历史`,
  past: "往期",
  pastOf: (kind: ReportKind) => `往期${NAME[kind]}`,
  recent: "最近几期",
  earlier: "更早",
  bound: "日报合订本",
  wholeArchive: "查看完整日报归档",
  issueCount: (n: number) => `共 ${n} 期`,
  told: (n: number) => `${n} 件大事`,
  untitled: (kind: ReportKind, key: string) => `${KIND_LABEL[kind]} ${key}`,
  notYet: (key: string) => `按出刊安排，${key} 期尚未发布；以下为最近一期。`,
  none: (kind: ReportKind) => `还没有发布${NAME[kind]}`,
  noneText: "第一期发布后会出现在这里。",
  missing: "报告不存在",
  // The masthead.
  motto: { daily: "金属矿业 · 每日要闻", weekly: "金属矿业 · 每周综述", monthly: "金属矿业 · 每月盘点" } as Each,
  edition: {
    daily: `每天 ${EDITION_TIMES.daily} 出刊`,
    weekly: `每周一 ${EDITION_TIMES.weekly} 出刊`,
    monthly: `每月 1 日 ${EDITION_TIMES.monthly} 出刊`,
  } as Each,
  issue: (n: number) => `第 ${n} 期`,
  readIn: (minutes: number) => `约 ${minutes} 分钟读完`,
  corrected: "更正说明",
  beijing: "（北京时间）",
  correctedBefore: (n: number) => `此前另有 ${n} 次更正`,
  // The front page.
  front: "头版",
  top: "头条",
  guide: "本期导读",
  highlights: { daily: "今日看点", weekly: "本周看点", monthly: "本月看点" } as Each,
  contents: "本期版面",
  items: (n: number) => `${n} 件`,
  /** Where an issue has no headline of its own. */
  events: (kind: ReportKind, n: number) => `${{ daily: "这一天", weekly: "本周", monthly: "本月" }[kind]}的 ${n} 件${withSubject("大事")}`,
  briefs: "快讯",
  briefItems: (n: number) => `${n} 条`,
  section: (label: string) => label,
  sectionGuide: "本版导读",
  // A story.
  firstHand: "一手",
  original: "原文",
  readOriginal: (outlet: string, title: string) => `阅读${outlet}原文：${title}（新标签页）`,
  sources: (n: number) => `${n} 家来源报道`,
  before: (key: string) => `此前报道 · ${key}`,
  related: (n: number) => `相关进展与报道（${n}）`,
  relatedGone: "该报道暂不可读",
  gone: "该报道当前不可公开阅读。",
  // The end of the issue.
  neighbours: { daily: "前后日报", weekly: "前后各期", monthly: "前后各期" } as Each,
  about: "本期说明",
  nothing: "本期没有入选内容。",
  covers: (from: string, to: string, daily: boolean) => `覆盖时间：${from} 至 ${to}${daily ? "（北京时间）" : "（北京时间，结束时刻不含）"}`,
  dated: "本期按来源日期收录所属时段的精选。晚到报道或日期更正会补入相应历史期次。",
  latestPicks: "查看最新精选",
  published: (first: string, revised: string | null) => `首次出刊 ${first}${revised ? ` · 最近更新 ${revised}` : ""}`,
  made: { quiet: "本期无新增精选", picks: "精选汇编", written: "含 AI 导读", waiting: "本期先提供报道汇总", summary: "资料汇总" },
  assisted: "AI 辅助生成",
  end: "（本期完）",
  colophon: (kind: ReportKind) => `${SITE.name} ${KIND_LABEL[kind]}由编辑系统根据公开来源自动${kind === "daily" ? "编辑" : "综合"}，每条均附原文`,
};
export type ReportWords = typeof ZH;

const NAME_EN: Each = { daily: "Daily brief", weekly: "Weekly brief", monthly: "Monthly brief" };
const LABEL_EN: Each = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" };
/** "1 issue", "3 issues". */
export const counted = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The pages an issue is laid out in (industry/mining-taxonomy.ts). */
const SECTION_EN: Record<string, string> = {
  政策与安全: "Policy & safety",
  企业与项目: "Companies & projects",
  市场与技术: "Markets & technology",
  矿业动态: "Mining news",
};

const EN: ReportWords = {
  label: LABEL_EN,
  name: NAME_EN,
  kinds: "Switch between daily, weekly and monthly",
  issues: (kind) => `${LABEL_EN[kind]} archive`,
  past: "Past issues",
  pastOf: (kind) => `Past ${NAME_EN[kind].toLowerCase()}s`,
  recent: "Latest issues",
  earlier: "Earlier",
  bound: "Daily brief archive",
  wholeArchive: "See the full daily archive",
  issueCount: (n) => counted(n, "issue"),
  told: (n) => counted(n, "major event"),
  untitled: (kind, key) => `${LABEL_EN[kind]} ${key}`,
  notYet: (key) => `By the publishing schedule, issue ${key} is not out yet; this is the latest one.`,
  none: (kind) => `No ${NAME_EN[kind].toLowerCase()} published yet`,
  noneText: "The first issue will appear here once it is published.",
  missing: "Report not found",
  motto: { daily: "Metal mining · Daily headlines", weekly: "Metal mining · Weekly review", monthly: "Metal mining · Monthly roundup" },
  edition: {
    daily: `Daily at ${EDITION_TIMES.daily} Beijing time`,
    weekly: `Mondays at ${EDITION_TIMES.weekly} Beijing time`,
    monthly: `On the 1st at ${EDITION_TIMES.monthly} Beijing time`,
  },
  issue: (n) => `Issue ${n}`,
  readIn: (minutes) => `About ${minutes} min read`,
  corrected: "Correction note",
  beijing: " (Beijing time)",
  correctedBefore: (n) => counted(n, "earlier correction"),
  front: "Front page",
  top: "Lead",
  guide: "In this issue",
  highlights: { daily: "Today's highlights", weekly: "This week's highlights", monthly: "This month's highlights" },
  contents: "Sections in this issue",
  items: (n) => counted(n, "item"),
  events: (kind, n) => `${{ daily: "The day's", weekly: "This week's", monthly: "This month's" }[kind]} ${counted(n, "major mining event")}`,
  briefs: "Briefs",
  briefItems: (n) => counted(n, "item"),
  section: (label) => SECTION_EN[label] ?? label,
  sectionGuide: "Section guide",
  firstHand: "First-party",
  original: "Original",
  readOriginal: (outlet, title) => `Read the original from ${outlet}: ${title} (new tab)`,
  sources: (n) => `Reported by ${n} sources`,
  before: (key) => `Earlier coverage · ${key}`,
  related: (n) => `Related developments and coverage (${n})`,
  relatedGone: "This report is not readable now",
  gone: "This report is not publicly readable now.",
  neighbours: { daily: "Adjacent daily issues", weekly: "Adjacent issues", monthly: "Adjacent issues" },
  about: "About this issue",
  nothing: "Nothing was picked for this issue.",
  covers: (from, to, daily) => `Covers: ${from} to ${to}${daily ? " (Beijing time)" : " (Beijing time, end time excluded)"}`,
  dated: "This issue collects picks by source date for its period. Late reports or date corrections are added to the matching past issue.",
  latestPicks: "See the latest picks",
  published: (first, revised) => `First issue ${first}${revised ? ` · updated ${revised}` : ""}`,
  made: {
    quiet: "No new picks in this issue",
    picks: "Picks compilation",
    written: "With AI summaries",
    waiting: "This issue starts with a summary of reports",
    summary: "Source summary",
  },
  assisted: "AI-assisted",
  end: "(End of issue)",
  colophon: (kind) =>
    `This ${NAME_EN[kind].toLowerCase()} is ${kind === "daily" ? "edited" : "compiled"} automatically by the editorial system from public sources, each item with a link to its original`,
};

export const reportWords = (locale: Locale): ReportWords => (locale === "en" ? EN : ZH);
