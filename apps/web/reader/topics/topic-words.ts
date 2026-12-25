// The words of a topic's own page.
import type { Locale } from "../i18n/locale.ts";

const ZH = {
  total: { all: "{total} 条动态", selected: "{total} 条精选" },
  recent: "近 30 天 {count} 条",
  related: "相关",
  scope: "看精选或全部",
  search: "在{name}里搜索",
  anyPlace: "全部地区",
  none: "这个主题暂时还没有内容",
  noPicks: "这个主题暂时还没有精选内容",
  seeAll: "看全部动态",
  everywhere: "到全部动态里找",
};
const EN: typeof ZH = {
  total: { all: "{total} updates", selected: "{total} picks" },
  recent: "{count} in the last 30 days",
  related: "Related",
  scope: "Picks or all",
  search: "Search in {name}",
  anyPlace: "Everywhere",
  none: "Nothing on this topic yet",
  noPicks: "No picks on this topic yet",
  seeAll: "See all updates",
  everywhere: "Search all news",
};
export const topicWords = (locale: Locale): typeof ZH => (locale === "en" ? EN : ZH);
