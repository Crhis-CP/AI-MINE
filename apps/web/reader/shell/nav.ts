// The site's sections as the shell lists them (TASK-0793, TASK-0946): five in the desktop header row and the phone
// tab bar (资讯, 法律法规, 日报, 金属价格, then 分类 on desktops and 我的 on phones), 收藏 as the header's bookmark and the
// rest in the "更多" menu. 资讯 is the picks, every update and the hot ranking, switched inside it (NEWS_SCOPES). The
// same entries, in the same order, as the old shell (app/components/shell/nav.ts with the policy and metals modules
// installed); apps/web/tests/reader-shell.test.ts compares the two, so a section added to the old reader before it
// is deleted shows up here as a failing test. Plain data, no components: the icons are named and drawn by shell/icons.tsx.
import { basePath } from "../i18n/locale.ts";

export type IconName = "bolt" | "doc" | "grid" | "bookmark" | "trend" | "plug" | "heart" | "history" | "message" | "user";

export type NavEntry = {
  to: string;
  icon: IconName;
  /** Lit only on this exact address (精选), not on the pages under it. */
  end?: true;
  /** The addresses that light this entry; its own address when not given. */
  activePaths?: readonly string[];
};

const NEWS: NavEntry = { to: "/", icon: "bolt", end: true };
const POLICIES: NavEntry = { to: "/policies", icon: "doc", activePaths: ["/policies", "/policy-threads"] };
const DAILY: NavEntry = { to: "/daily", icon: "doc" };
const METALS: NavEntry = { to: "/metals", icon: "trend" };

/** The three readings of the news inside 资讯, in the order of the switch. */
export const NEWS_SCOPES = ["/", "/all", "/hot"] as const;
export type NewsScope = (typeof NEWS_SCOPES)[number];

/** The header row on desktops. */
export const CONTENT_NAV: readonly NavEntry[] = [NEWS, POLICIES, DAILY, METALS, { to: "/topics", icon: "grid" }];

/** 收藏: a bookmark at the end of the desktop header; on phones a row of 我的. */
export const SAVED: NavEntry = { to: "/starred", icon: "bookmark" };

/** The header's "更多" menu. */
export const MORE_NAV: readonly NavEntry[] = [
  { to: "/agent", icon: "plug" },
  { to: "/about", icon: "heart" },
  { to: "/changelog", icon: "history" },
  { to: "/feedback", icon: "message" },
];

/** The phone tab bar. */
export const TABS: readonly NavEntry[] = [NEWS, POLICIES, DAILY, METALS, { to: "/more", icon: "user" }];

/** Pages reached from the phone tab "我的", which keep it lit. */
export const MORE_PATHS: readonly string[] = [
  "/more",
  "/topics",
  "/starred",
  "/policies",
  "/policy-threads",
  "/metals",
  "/agent",
  "/about",
  "/changelog",
  "/feedback",
  "/terms",
  "/privacy",
];

const under = (pathname: string, path: string) => pathname === path || pathname.startsWith(`${path}/`);

/** The reading of the news an address belongs to (in either language), or null outside 资讯. */
export function newsScopeOf(path: string): NewsScope | null {
  const pathname = basePath(path);
  return NEWS_SCOPES.find((scope) => (scope === "/" ? pathname === "/" : under(pathname, scope))) ?? null;
}

/** Whether a section is lit on an address (in either language), in the header and in the tab bar alike. */
export function tabIsActive(entry: NavEntry, path: string): boolean {
  const pathname = basePath(path);
  // 资讯 is the picks, every update and the hot ranking.
  if (entry.end) return pathname === entry.to || (entry.to === "/" && newsScopeOf(pathname) !== null);
  if (entry.to === "/more") return !TABS.some((tab) => tab.to !== "/more" && tabIsActive(tab, pathname)) && MORE_PATHS.some((p) => under(pathname, p));
  if (entry.to === "/daily") return /^\/(daily|weekly|monthly)(\/|$)/.test(pathname);
  return (entry.activePaths ?? [entry.to]).some((p) => under(pathname, p));
}

/** Pages that read best without the tab bar: an article, an event, one report, one policy. */
export function hidesTabBar(path: string): boolean {
  return /^\/(?:items|story)\/|^\/(?:daily|weekly|monthly)\/(?!archive(?:\/|$))[^/]+$|^\/policies\/(?!reports(?:\?|$))/.test(basePath(path));
}
