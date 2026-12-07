// The site's sections as the shell lists them (TASK-0793): the desktop header row, its "更多" menu, the phone tab
// bar and the pages that keep the phone tab "我的" lit. The same entries, in the same order, as the old shell
// (app/components/shell/nav.ts with the policy and metals modules installed); apps/web/tests/reader-shell.test.ts
// compares the two, so a section added to the old reader before it is deleted shows up here as a failing test.
// Plain data, no components: the icons are named and drawn by shell/icons.tsx.
import { basePath } from "../i18n/locale.ts";

export type IconName = "bolt" | "list" | "flame" | "doc" | "grid" | "bookmark" | "trend" | "plug" | "heart" | "history" | "message" | "user";

export type NavEntry = {
  to: string;
  icon: IconName;
  /** Lit only on this exact address (精选), not on the pages under it. */
  end?: true;
  /** The addresses that light this entry; its own address when not given. */
  activePaths?: readonly string[];
};

/** The header row on desktops. */
export const CONTENT_NAV: readonly NavEntry[] = [
  { to: "/", icon: "bolt", end: true },
  { to: "/all", icon: "list" },
  { to: "/hot", icon: "flame" },
  { to: "/daily", icon: "doc" },
  { to: "/policies", icon: "doc", activePaths: ["/policies", "/policy-threads"] },
  { to: "/topics", icon: "grid" },
  { to: "/starred", icon: "bookmark" },
  { to: "/metals", icon: "trend" },
];

/** The header's "更多" menu. */
export const MORE_NAV: readonly NavEntry[] = [
  { to: "/agent", icon: "plug" },
  { to: "/about", icon: "heart" },
  { to: "/changelog", icon: "history" },
  { to: "/feedback", icon: "message" },
];

/** The phone tab bar. */
export const TABS: readonly NavEntry[] = [
  { to: "/", icon: "bolt", end: true },
  { to: "/hot", icon: "flame" },
  { to: "/daily", icon: "doc" },
  { to: "/metals", icon: "trend" },
  { to: "/more", icon: "user" },
];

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

/** Whether a phone tab is lit on an address (in either language). */
export function tabIsActive(entry: NavEntry, path: string): boolean {
  const pathname = basePath(path);
  if (entry.end) return pathname === entry.to || (entry.to === "/" && pathname === "/all");
  if (entry.to === "/more") return !TABS.some((tab) => tab.to !== "/more" && tabIsActive(tab, pathname)) && MORE_PATHS.some((p) => under(pathname, p));
  if (entry.to === "/daily") return /^\/(daily|weekly|monthly)(\/|$)/.test(pathname);
  return (entry.activePaths ?? [entry.to]).some((p) => under(pathname, p));
}

/** Whether a header entry is lit: 精选 and 全部动态 each have their own entry there, so 精选 matches exactly. */
export function headerIsActive(entry: NavEntry, path: string): boolean {
  return entry.to === "/" ? basePath(path) === "/" : tabIsActive(entry, path);
}

/** Pages that read best without the tab bar: an article, an event, one report, one policy. */
export function hidesTabBar(path: string): boolean {
  return /^\/(?:items|story)\/|^\/(?:daily|weekly|monthly)\/(?!archive(?:\/|$))[^/]+$|^\/policies\/(?!reports(?:\?|$))/.test(basePath(path));
}
