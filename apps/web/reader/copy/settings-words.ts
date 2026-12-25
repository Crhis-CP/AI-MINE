import type { Locale } from "../i18n/locale.ts";

const ZH = {
  title: "设置",
  dark: "深色",
  system: "跟随系统",
  light: "浅色",
  font: "字体",
  ownFont: "默认",
  browserFont: "浏览器默认",
  unsaved: "浏览器未能保存，当前页面仍可使用。",
  text: "正文",
  sans: "黑体",
  serif: "宋体",
  terms: "使用规则",
  privacy: "隐私说明",
};

export type SettingsWords = typeof ZH;

const EN: SettingsWords = {
  title: "Settings",
  dark: "Dark",
  system: "System",
  light: "Light",
  font: "Typeface",
  ownFont: "Default",
  browserFont: "Browser default",
  unsaved: "The browser couldn't save this; it still works on this page.",
  text: "Text",
  sans: "Sans",
  serif: "Serif (宋体)",
  terms: "Terms of use",
  privacy: "Privacy notice",
};

export function settingsWords(locale: Locale): SettingsWords {
  return locale === "en" ? EN : ZH;
}
