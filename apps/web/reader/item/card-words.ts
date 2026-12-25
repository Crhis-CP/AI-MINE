// What a report says of itself on its card in a list as on its own page: its marks, its post and pictures, its tags. Apart
// from the page's other words (words.ts), which a list need not load.
import { MINING_CATEGORY_LABELS } from "@amp/industry/mining-taxonomy";
import type { Locale } from "../i18n/locale.ts";

const ZH = {
  viewLarger: "查看大图",
  viewLargerAlt: "查看大图：{alt}",
  pictureFailed: "图片没读出来。",
  articleImage: "文章图片",
  closeImage: "关闭图片",
  previous: "上一张",
  next: "下一张",
  retry: "重试",
  picks: "精选",
  scoreTitle: "AI 评分 {text}/100",
  scoreLabel: "AI 评分 {text} 分",
  aiScore: "AI 评分",
  credit: "来源署名：",
  listComma: "、",
  mediaUnavailable: "媒体暂不可用，打开原文查看",
  openQuoted: "打开被引用的原帖",
  playVideo: "在原文播放视频",
  postAuthorMissing: "原帖作者未提供",
  postImage: "原帖图片",
  quoteOriginal: "引用 · 原文",
  quoteTranslated: "引用 · AI 翻译",
};
export type CardWords = Record<keyof typeof ZH, string>;
const EN: CardWords = {
  viewLarger: "View larger",
  viewLargerAlt: "View larger: {alt}",
  pictureFailed: "The picture couldn’t be loaded.",
  articleImage: "Article image",
  closeImage: "Close image",
  previous: "Previous",
  next: "Next",
  retry: "Retry",
  picks: "Picks",
  scoreTitle: "AI score {text}/100",
  scoreLabel: "AI score {text}",
  aiScore: "AI score",
  credit: "Source credit: ",
  listComma: ", ",
  mediaUnavailable: "Media unavailable; open the original",
  openQuoted: "Open the quoted post",
  playVideo: "Play the video on the original",
  postAuthorMissing: "Post author not provided",
  postImage: "Post image",
  quoteOriginal: "Quote · original",
  quoteTranslated: "Quote · AI translation",
};
export const cardWords = (locale: Locale): CardWords => (locale === "en" ? EN : ZH);

/** The news categories' English names, by category key. */
export const CATEGORY_EN: Record<string, string> = {
  policy_regulation: "Policy & regulation",
  operations_output: "Operations & output",
  project_development: "Project development",
  exploration_resource: "Exploration & resources",
  capital_ma: "M&A & financing",
  commodity_market: "Markets & prices",
  technology_processing: "Technology & equipment",
  safety_environment: "Safety & environment",
  events_opinion: "Events & opinion",
};
const CATEGORY_BY_NAME = new Map(Object.entries(MINING_CATEGORY_LABELS as Record<string, string>).map(([key, label]) => [label, key]));

/** A tag as the interface shows it: a category's Chinese name is its English name on the English interface. */
export function tagLabel(tag: string, locale: Locale): string {
  return (locale === "en" ? CATEGORY_EN[CATEGORY_BY_NAME.get(tag) ?? ""] : undefined) ?? tag;
}
