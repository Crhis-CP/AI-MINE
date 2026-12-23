// Site navigation, one place for the desktop header, the phone tab bar and the "更多" menu.
// Five sections (TASK-0946, TASK-1043, docs/design/reader-design-principles.md 导航): 资讯, 法律法规, 日报, 金属价格, then 分类 on
// desktops and 追踪 on phones. 资讯 is the picks, every update and the hot ranking, switched inside it (NEWS_SCOPES); 追踪
// stands at the end of the header; the rest is behind "更多", which phones have in their top row. The policy and metals
// sections are added by their modules, which say where they stand.
import { WEB_MODULES } from "@amp/site/modules/web";
import type { ModuleNavigation } from "../../../modules";
import { basePath } from "../../i18n";
import { IconBolt, IconBookmark, IconCalendar, IconGrid, IconHeart, IconHistory, IconMessage, IconPlug, IconSettings } from "../icons";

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
const DAILY: NavItem = { to: "/daily", label: "日报", icon: IconCalendar };

/** The three readings of the news inside 资讯, in the order of the switch. */
export const NEWS_SCOPES = ["/", "/all", "/hot"] as const;

/** 追踪: what the reader keeps on this device. At the end of the desktop header, and the last tab on phones. */
export const TRACKING: NavItem = { to: "/starred", label: "追踪", icon: IconBookmark };

/** The header row on desktops. */
export const CONTENT_NAV: NavItem[] = withModuleNavigation([NEWS, DAILY, { to: "/topics", label: "分类", icon: IconGrid }]);

/** The "更多" menu: the pages about the site and the settings, then what modules add. */
export const MORE_NAV: Array<{ title: string; items: NavItem[] }> = [
  {
    title: "更多",
    items: [
      { to: "/agent", label: "Agent 接入", icon: IconPlug },
      { to: "/about", label: "关于", icon: IconHeart },
      { to: "/changelog", label: "更新日志", icon: IconHistory },
      { to: "/feedback", label: "反馈", icon: IconMessage },
      { to: "/more", label: "设置", icon: IconSettings },
    ],
  },
  ...WEB_MODULES.flatMap((module) => (module.sidebar ? [{ title: module.sidebar.section, items: module.sidebar.items }] : [])),
];

/** The phone tab bar. */
export const TABBAR: NavItem[] = [
  ...withModuleNavigation(
    [NEWS, DAILY],
    WEB_MODULES.flatMap((module) => module.tabs ?? []),
  ),
  TRACKING,
];
const tabRoutes = new Set<string>();
for (const item of TABBAR) {
  if (!item.to.trim() || tabRoutes.has(item.to)) throw new Error(`Invalid or duplicate phone tab: ${item.to}`);
  tabRoutes.add(item.to);
}

/** What has no tab on phones stands first in the menu there: 分类, and the tools modules add. */
export const PHONE_MORE: NavItem[] = [
  ...CONTENT_NAV,
  ...WEB_MODULES.flatMap((module) => (module.tools ?? []).map((tool) => ({ to: tool.to, label: tool.label, icon: () => tool.icon }))),
].filter((item, at, all) => !tabRoutes.has(item.to) && all.findIndex((other) => other.to === item.to) === at);

export function tabIsActive(item: NavItem, path: string): boolean {
  const pathname = basePath(path);
  // 资讯 is the picks, every update and the hot ranking.
  if (item.end)
    return pathname === item.to || (item.to === "/" && NEWS_SCOPES.some((scope) => scope !== "/" && (pathname === scope || pathname.startsWith(`${scope}/`))));
  if (item.to === "/daily") return /^\/(daily|weekly|monthly)(\/|$)/.test(pathname);
  return (item.activePaths ?? [item.to]).some((path) => pathname === path || pathname.startsWith(`${path}/`));
}
