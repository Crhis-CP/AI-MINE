// The site's sections as the shell lists them (TASK-0793, TASK-0946, TASK-1043): five in the desktop header row and in
// the phone tab bar (资讯, 法律法规, 日报, 金属价格, then 分类 on desktops and 追踪 on phones), 追踪 at the end of the
// header, and the rest in the "更多" menu, which phones have in their top row. 资讯 is the picks, every update and the
// hot ranking, switched inside it (NEWS_SCOPES). The same entries, in the same order, as the old shell
// (app/components/shell/nav.ts with the policy and metals modules installed); apps/web/tests/reader-shell.test.ts
// compares the two, so a section added to the old reader before it is deleted shows up here as a failing test. Plain
// data, no components: the icons are named and drawn by shell/icons.tsx.
import { basePath } from "../i18n/locale.ts";

export type IconName = "bolt" | "scales" | "calendar" | "trend" | "grid" | "bookmark" | "plug" | "heart" | "history" | "message" | "settings";

export type NavEntry = {
  to: string;
  icon: IconName;
  /** Lit only on this exact address (精选), not on the pages under it. */
  end?: true;
  /** The addresses that light this entry; its own address when not given. */
  activePaths?: readonly string[];
};

const NEWS: NavEntry = { to: "/", icon: "bolt", end: true };
const POLICIES: NavEntry = { to: "/policies", icon: "scales", activePaths: ["/policies", "/policy-threads"] };
const DAILY: NavEntry = { to: "/daily", icon: "calendar" };
const METALS: NavEntry = { to: "/metals", icon: "trend" };
const TOPICS: NavEntry = { to: "/topics", icon: "grid" };

/** The three readings of the news inside 资讯, in the order of the switch. */
export const NEWS_SCOPES = ["/", "/all", "/hot"] as const;
export type NewsScope = (typeof NEWS_SCOPES)[number];

/** The header row on desktops. */
export const CONTENT_NAV: readonly NavEntry[] = [NEWS, POLICIES, DAILY, METALS, TOPICS];

/** 追踪: what the reader keeps on this device. At the end of the desktop header, and the last tab on phones. */
export const TRACKING: NavEntry = { to: "/starred", icon: "bookmark" };

/** The phone tab bar. */
export const TABS: readonly NavEntry[] = [NEWS, POLICIES, DAILY, METALS, TRACKING];

/** The "更多" menu. */
export const MORE_NAV: readonly NavEntry[] = [
  { to: "/agent", icon: "plug" },
  { to: "/about", icon: "heart" },
  { to: "/changelog", icon: "history" },
  { to: "/feedback", icon: "message" },
  { to: "/more", icon: "settings" },
];
/** On phones it begins with the section that has no tab there. */
export const PHONE_MORE_NAV: readonly NavEntry[] = [TOPICS, ...MORE_NAV];

const under = (pathname: string, path: string) => pathname === path || pathname.startsWith(`${path}/`);

/** The reading of the news an address belongs to (in either language), or null outside 资讯. */
export function newsScopeOf(path: string): NewsScope | null {
  const pathname = basePath(path);
  return NEWS_SCOPES.find((scope) => (scope === "/" ? pathname === "/" : under(pathname, scope))) ?? null;
}

/** Whether a section is lit on an address (in either language), in the header, the tab bar and the menu alike. */
export function tabIsActive(entry: NavEntry, path: string): boolean {
  const pathname = basePath(path);
  // 资讯 is the picks, every update and the hot ranking.
  if (entry.end) return pathname === entry.to || (entry.to === "/" && newsScopeOf(pathname) !== null);
  if (entry.to === "/daily") return /^\/(daily|weekly|monthly)(\/|$)/.test(pathname);
  return (entry.activePaths ?? [entry.to]).some((p) => under(pathname, p));
}

/** Pages that read best without the tab bar: an article, an event, one report, one law, one set of rules. */
export function hidesTabBar(path: string): boolean {
  return /^\/(?:items|story)\/|^\/(?:daily|weekly|monthly)\/(?!archive(?:\/|$))[^/]+$|^\/policies\/(?!(?:reports|rules|all)(?:\?|$))/.test(basePath(path));
}
