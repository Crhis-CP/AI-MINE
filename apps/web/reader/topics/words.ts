// The topic directory's own words (TASK-0945). The English keeps the old phrase book's wording where the old page had
// the line (apps/web/app/i18n/phrases.ts).
import type { Locale } from "../i18n/locale.ts";
import type { Group } from "./directory.ts";

const ZH = {
  title: "分类",
  description: "按国家与地区、金属、矿企聚合的金属矿业主题页：智利、刚果（金）、铜、锂、紫金矿业、必和必拓等。",
  groups: { genre: "国家与地区", field: "金属", company: "矿企", project: "项目" } satisfies Record<Group, string>,
  jump: "跳到",
  find: "找国家、金属、矿企",
  findProjects: "找国家、金属、矿企、项目",
  clear: "清除",
  basis: { all: "近 30 天的动态数", selected: "近 30 天的精选数" },
  open: { all: "{name}，近 30 天 {count} 条动态", selected: "{name}，近 30 天 {count} 条精选" },
  rank: "第 {rank}",
  found: "找到 {count} 个",
  none: "没有叫“{text}”的分类",
  showAll: "看全部分类",
  empty: "分类还在整理",
  toFeed: "先看全部矿业动态",
  unavailable: "分类暂时读不到",
  retry: "再试一次",
};
export type TopicsWords = typeof ZH;

const EN: TopicsWords = {
  title: "Topics",
  description: "Metal mining topics by country and region, metal and mining company: Chile, DR Congo, copper, lithium, Zijin Mining, BHP and more.",
  groups: { genre: "Countries & regions", field: "Metals", company: "Mining companies", project: "Projects" },
  jump: "Jump to",
  find: "Find a country, metal or company",
  findProjects: "Find a country, metal, company or project",
  clear: "Clear",
  basis: { all: "Updates in the last 30 days", selected: "Picks in the last 30 days" },
  open: { all: "{name}, {count} updates in the last 30 days", selected: "{name}, {count} picks in the last 30 days" },
  rank: "No. {rank}",
  found: "{count} found",
  none: "No topic called “{text}”",
  showAll: "Show all topics",
  empty: "Topics are being prepared",
  toFeed: "See all mining updates",
  unavailable: "Topics can't be loaded right now",
  retry: "Try again",
};

export function topicsWords(locale: Locale): TopicsWords {
  return locale === "en" ? EN : ZH;
}
