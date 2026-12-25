// The reader's languages (DEC-78 bilingual base): every page answers at its Chinese address and under /en, and reads its
// language from the path. The shell's words are here; each rewritten page keeps its own in words.ts beside it, and the
// pages not yet rewritten read the dictionaries of ./index.ts.

export type Locale = "zh" | "en";

export function localeOf(pathname: string): Locale {
  return pathname === "/en" || pathname.startsWith("/en/") ? "en" : "zh";
}

/** A site path in the given language: "/all" stays "/all" in Chinese and becomes "/en/all" in English. */
export function localizedPath(to: string, locale: Locale): string {
  if (locale === "zh") return to;
  return to === "/" ? "/en" : to.startsWith("/?") ? `/en${to.slice(1)}` : `/en${to}`;
}

/** The address without its language prefix: "/en/all" and "/all" are the same section. */
export function basePath(pathname: string): string {
  return localeOf(pathname) === "en" ? pathname.slice(3) || "/" : pathname;
}

/** The same page and query in the other interface language. */
export function otherLanguagePath(pathname: string, search: string, locale: Locale): string {
  const base = basePath(pathname);
  return (locale === "en" ? base : localizedPath(base, "en")) + search;
}

/** A line with {name} slots filled in. */
export function fill(line: string, values: Record<string, string | number>): string {
  return line.replace(/\{(\w+)\}/g, (slot, name: string) => (name in values ? String(values[name]) : slot));
}

const WORDS = {
  zh: {
    skip: "跳到正文",
    notFound: "这里没有内容",
    notFoundBody: "你访问的页面不存在，或内容已不再公开。",
    unavailable: "暂时无法加载",
    unavailableBody: "服务暂时繁忙，请稍后再试。",
    unreached: "网络没接上",
    unreachedBody: "看看手机或电脑连上网没有，再试一次。",
    offline: "断网了，这一页还能接着看",
    offlinePressed: "断网了，连上网才打得开",
    home: "回到首页",
    browseAll: "浏览全部动态",
    license: "互联网新闻信息服务许可证：",
    // The shell (TASK-0793), the old shell's words.
    homeLabel: "首页",
    mainNav: "主导航",
    more: "更多",
    search: "搜索",
    searchFailed: "搜索没读出来。",
    searchHint: "搜索资讯与法规",
    tabBar: "底部导航",
    footerNav: "页脚导航",
    footerNote: "AI 辅助整理，请以原文为准",
    contentNote: "",
    about: "关于",
    terms: "服务条款",
    privacy: "隐私",
    corrections: "更正与下架",
    switchTo: "English",
    switchToLabel: "Switch to English",
    otherLang: "en",
    language: "语言",
    appearance: "外观",
    newsScope: "资讯",
    options: "选项",
    scrollLeft: "{label}向左滚动",
    scrollRight: "{label}向右滚动",
    backToTop: "回到顶部",
    toLight: "切换到浅色",
    toDark: "切换到深色",
    unread: "有未读更新",
    changes: "{count} 件有新变化",
    reading: "阅读内容",
    updating: "正在更新当前页面…",
    checkFailed: "暂时无法确认最新内容",
    retry: "重试",
    close: "关闭",
    undo: "撤销",
    removed: "有 {count} 条内容已撤回，已从列表移除",
    arrivals: "有新的矿业动态",
    newAbove: "↑ 有新资讯",
    updatingList: "正在更新…",
    kept: "没读到新的，这里还是原来的内容",
  },
  en: {
    skip: "Skip to content",
    notFound: "Nothing here",
    notFoundBody: "This page does not exist, or its content is no longer public.",
    unavailable: "Temporarily unavailable",
    unavailableBody: "The service is busy. Please try again shortly.",
    unreached: "No connection",
    unreachedBody: "Check that you are online, then try again.",
    offline: "You are offline. This page still works",
    offlinePressed: "You are offline. It will open once you are back online",
    home: "Back to home",
    browseAll: "Browse all news",
    license: "Internet news information service licence: ",
    homeLabel: "Home",
    mainNav: "Main navigation",
    more: "More",
    search: "Search",
    searchFailed: "Search couldn’t be loaded.",
    searchHint: "Search news and laws",
    tabBar: "Tab bar",
    footerNav: "Footer navigation",
    footerNote: "AI-assisted; check the original sources",
    contentNote: "News summaries are in Chinese, with links to the original sources.",
    about: "About",
    terms: "Terms",
    privacy: "Privacy",
    corrections: "Corrections & takedown",
    switchTo: "中文",
    switchToLabel: "切换到中文",
    otherLang: "zh-CN",
    language: "Language",
    appearance: "Appearance",
    newsScope: "News",
    options: "Options",
    scrollLeft: "Scroll {label} left",
    scrollRight: "Scroll {label} right",
    backToTop: "Back to top",
    toLight: "Switch to light",
    toDark: "Switch to dark",
    unread: "Unread updates",
    changes: "{count} changed",
    reading: "Reading content",
    updating: "Updating this page…",
    checkFailed: "Can't confirm the latest content right now",
    retry: "Retry",
    close: "Close",
    undo: "Undo",
    removed: "{count} withdrawn items were removed from this list",
    arrivals: "New mining news",
    newAbove: "↑ New stories",
    updatingList: "Updating…",
    kept: "Could not load that; this is what was here before",
  },
} as const satisfies Record<Locale, Record<string, string>>;

export type Words = (typeof WORDS)[Locale];

export function wordsFor(locale: Locale): Words {
  return WORDS[locale];
}

/** Section names by address. */
const NAV = {
  zh: {
    "/": "资讯",
    "/daily": "日报",
    "/policies": "法律法规",
    "/topics": "分类",
    "/starred": "追踪",
    "/metals": "金属价格",
    "/agent": "Agent 接入",
    "/about": "关于",
    "/changelog": "更新日志",
    "/feedback": "反馈",
    "/more": "设置",
  },
  en: {
    "/": "News",
    "/daily": "Daily brief",
    "/policies": "Laws & regulations",
    "/topics": "Topics",
    "/starred": "Tracking",
    "/metals": "Metal prices",
    "/agent": "For agents",
    "/about": "About",
    "/changelog": "Changelog",
    "/feedback": "Feedback",
    "/more": "Settings",
  },
} as const satisfies Record<Locale, Record<string, string>>;
/** A page that has a name of its own in the navigation. */
export type Section = keyof (typeof NAV)[Locale];

export function navLabel(to: string, locale: Locale): string {
  return (NAV[locale] as Record<string, string>)[to] ?? to;
}

/** The names that are too long for a fifth of a phone's width (the old shell's `tabs`). */
const SHORT: Record<Locale, Record<string, string>> = { zh: {}, en: { "/policies": "Laws", "/daily": "Daily", "/metals": "Prices" } };

export function tabLabel(to: string, locale: Locale): string {
  return SHORT[locale][to] ?? navLabel(to, locale);
}

/** The three readings of the news inside 资讯 (shell/nav.ts NEWS_SCOPES), as the old shell names them (`shell.scopes`). */
const SCOPES: Record<Locale, Record<string, string>> = {
  zh: { "/": "精选", "/all": "全部", "/hot": "热点榜" },
  en: { "/": "Picks", "/all": "All", "/hot": "Trending" },
};

export function scopeLabel(to: string, locale: Locale): string {
  return SCOPES[locale][to] ?? to;
}
