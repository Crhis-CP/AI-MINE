// Site navigation, one place for the desktop header, the mobile tab bar and the mobile personal page.
// Five sections (TASK-0946, docs/design/reader-design-principles.md 导航): 资讯, 法律法规, 日报, 金属价格, 分类. 资讯 is the
// picks, every update and the hot ranking, switched inside it (NEWS_SCOPES); 收藏 is the header's bookmark; the rest is
// behind "更多". The policy and metals sections are added by their modules, which say where they stand.
import { WEB_MODULES } from "@amp/site/modules/web";
import type { ModuleNavigation } from "../../../modules";
import { basePath } from "../../i18n";
import { IconUser, IconBolt, IconBookmark, IconDoc, IconGrid, IconHeart, IconHistory, IconMessage, IconPlug } from "../icons";

export type NavItem = ModuleNavigation;
export const MODULE_NAVIGATION = WEB_MODULES.flatMap((module) => module.navigation ?? []);

/** The core entries with the modules' own put after the entry each names (`sidebarAfter`), or at the end. */
function withModuleNavigation(items: NavItem[], additions: NavItem[] = MODULE_NAVIGATION): NavItem[] {
  const result = [...items];
  const tails = new Map<string, string>();
  for (const item of additions) {
    const anchor = item.sidebarAfter ? (tails.get(item.sidebarAfter) ?? item.sidebarAfter) : undefined;
    const index = anchor ? result.findIndex((entry) => entry.to === anchor) : -1;
    result.splice(index < 0 ? result.length : index + 1, 0, item);
    if (item.sidebarAfter) tails.set(item.sidebarAfter, item.to);
  }
  return result;
}

const NEWS: NavItem = { to: "/", label: "资讯", icon: IconBolt, end: true };
const DAILY: NavItem = { to: "/daily", label: "日报", icon: IconDoc };

/** The three readings of the news inside 资讯, in the order of the switch. */
export const NEWS_SCOPES = ["/", "/all", "/hot"] as const;

/** 收藏: a bookmark at the end of the desktop header; on phones a row of 我的. */
export const SAVED: NavItem = { to: "/starred", label: "收藏", icon: IconBookmark };

export const SIDEBAR: Array<{ title: string; items: NavItem[] }> = [
  {
    title: "内容",
    items: withModuleNavigation([NEWS, DAILY, { to: "/topics", label: "分类", icon: IconGrid }]),
  },
  {
    title: "更多",
    items: [
      { to: "/agent", label: "Agent 接入", icon: IconPlug },
      { to: "/about", label: "关于", icon: IconHeart },
      { to: "/changelog", label: "更新日志", icon: IconHistory },
      { to: "/feedback", label: "反馈", icon: IconMessage },
    ],
  },
  ...WEB_MODULES.flatMap((module) => (module.sidebar ? [{ title: module.sidebar.section, items: module.sidebar.items }] : [])),
];

export const TABBAR: NavItem[] = [
  ...withModuleNavigation(
    [NEWS, DAILY],
    WEB_MODULES.flatMap((module) => module.tabs ?? []),
  ),
  { to: "/more", label: "我的", icon: IconUser },
];
const tabRoutes = new Set<string>();
for (const item of TABBAR) {
  if (!item.to.trim() || tabRoutes.has(item.to)) throw new Error(`Invalid or duplicate phone tab: ${item.to}`);
  tabRoutes.add(item.to);
}

/** Pages reached from the mobile personal tab keep that tab highlighted. */
export const MORE_PATHS = [
  "/more",
  "/topics",
  "/starred",
  ...MODULE_NAVIGATION.flatMap((item) => item.activePaths ?? [item.to]),
  ...WEB_MODULES.flatMap((module) => [
    ...(module.sidebar?.items ?? []).flatMap((item) => item.activePaths ?? [item.to]),
    ...(module.tools ?? []).map((item) => item.to),
  ]),
  "/agent",
  "/about",
  "/changelog",
  "/feedback",
  "/terms",
  "/privacy",
];

export function tabIsActive(item: NavItem, path: string): boolean {
  const pathname = basePath(path);
  // 资讯 is the picks, every update and the hot ranking.
  if (item.end)
    return pathname === item.to || (item.to === "/" && NEWS_SCOPES.some((scope) => scope !== "/" && (pathname === scope || pathname.startsWith(`${scope}/`))));
  if (item.to === "/more")
    return !TABBAR.some((tab) => tab.to !== "/more" && tabIsActive(tab, pathname)) && MORE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (item.to === "/daily") return /^\/(daily|weekly|monthly)(\/|$)/.test(pathname);
  return (item.activePaths ?? [item.to]).some((path) => pathname === path || pathname.startsWith(`${path}/`));
}
