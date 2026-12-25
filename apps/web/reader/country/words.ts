// The country page's own words.
import type { Locale } from "../i18n/locale.ts";

const ZH = {
  title: "{country}矿业动态",
  description: "{country}矿业的最新公告、企业动态和法规政策，附中文导读和原文链接。",
  today: "今天 {count} 条",
  week: "近 7 天 {count} 条",
  choose: "首页先看哪个国家 / 地区",
  world: "全球（不指定）",
  empty: "{country}近期没有收录动态",
  toWorld: "看全球精选",
  more: "更多{country}动态",
};
const EN: typeof ZH = {
  title: "{country} mining news",
  description: "The latest mining announcements, company news, laws and policies for {country}, with Chinese summaries and links to original sources.",
  today: "{count} today",
  week: "{count} in the last 7 days",
  choose: "Country / region the home page opens with",
  world: "Worldwide (none)",
  empty: "No recent items for {country}",
  toWorld: "See worldwide picks",
  more: "More news for {country}",
};
export const countryWords = (locale: Locale): typeof ZH => (locale === "en" ? EN : ZH);
