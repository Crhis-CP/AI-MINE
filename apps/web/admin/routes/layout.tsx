import type { AdminNavigationCounts } from "@amp/contracts/http/private";
import { SITE } from "@amp/industry/site";
import type { z } from "zod";
import { Suspense, useEffect, useLayoutEffect, useRef } from "react";
import { redirect, Await, NavLink, Outlet, useLocation, useNavigation, type ShouldRevalidateFunction } from "react-router";
import type { Route } from "./+types/layout";
import { Wordmark } from "../../shared/Logo.tsx";
import { NavigationProgress } from "../parts/NavigationProgress.tsx";
import type { AdminMe } from "../parts/action.ts";
import { Toaster } from "../parts/toast.tsx";
import { adminGet } from "../lib/admin.server.ts";

type Counts = Partial<z.infer<typeof AdminNavigationCounts>>;

export async function loader({ request }: Route.LoaderArgs) {
  const me = await adminGet<AdminMe>(request, "/api/admin/me");
  const path = new URL(request.url).pathname;
  if (me.mustChangePassword && path !== "/admin/account") throw redirect("/admin/account");
  const counts = me.mustChangePassword ? Promise.resolve<Counts>({}) : adminGet<Counts>(request, "/api/admin/nav-counts").catch(() => null);
  return { me, counts, countsKey: crypto.randomUUID() };
}

// Keep identity revalidation after navigation and commands.
export const shouldRevalidate: ShouldRevalidateFunction = () => true;

export const meta: Route.MetaFunction = () => [{ title: `${SITE.name} 后台` }, { name: "robots", content: "noindex, nofollow" }];

export const headers: Route.HeadersFunction = () => ({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "X-Accel-Buffering": "no" });

type NavEntry = {
  to: string;
  label: string;
  end?: boolean;
  owner?: boolean;
  count?: keyof Counts;
  tone?: "bad" | "accent";
};

const NAV: Array<{ group: string; items: NavEntry[] }> = [
  // 运维总览 (TASK-0775): the first thing to look at, above everything else.
  { group: "运维", items: [{ to: "/admin/overview", label: "总览", end: true }] },
  {
    group: "站点管理",
    items: [
      { to: "/admin/visits", label: "访问概况", end: true },
      { to: "/admin/site", label: "网站资料", owner: true },
      { to: "/admin/accounts", label: "账号", owner: true, end: true },
    ],
  },
  {
    group: "内容",
    items: [
      { to: "/admin/content", label: "内容诊断" },
      { to: "/admin/reports", label: "报告修订" },
      { to: "/admin/sources", label: "信源", count: "sources", tone: "bad" },
      { to: "/admin/sources/targets", label: "原表对账" },
      // Where a law is paused, corrected or taken down by hand.
      { to: "/admin/policies", label: "法规文书", end: true },
      { to: "/admin/feedback", label: "反馈", count: "feedback", tone: "accent" },
    ],
  },
  {
    group: "系统",
    items: [
      { to: "/admin/runs", label: "运行", count: "runs", tone: "bad", end: true },
      { to: "/admin/models", label: "模型与评测", end: true },
      { to: "/admin/swipe", label: "刷卡校准台", owner: true },
      { to: "/admin/selectbench", label: "精选校准", owner: true },
      { to: "/admin/settings", label: "设置", end: true },
      { to: "/admin/audit", label: "审计记录", end: true, owner: true },
    ],
  },
];

/** Account management stays open while a password change is due. */
const ACCOUNTS: NavEntry[] = [{ to: "/admin/account", label: "我的账号", end: true }];

function navActive(pathname: string, item: { to: string; end?: boolean }) {
  if (item.to === "/admin/sources") return pathname === "/admin/sources" || /^\/admin\/sources\/(?!targets(?:\/|$))/.test(pathname);
  if (item.end) return pathname === item.to;
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

export function NavCount({ value, className }: { value: number | null | undefined; className?: string }) {
  if (value === null)
    return (
      <span role="img" className={className} title="待处理数量暂时无法读取" aria-label="待处理数量暂时无法读取">
        ?
      </span>
    );
  return typeof value === "number" && value > 0 ? <span className={className}>{value}</span> : null;
}

let lastTop: number | undefined;
/** The gold ground under the open page's name. It glides there from the name it was under before. */
function NavGround() {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const from = lastTop === undefined ? 0 : lastTop - el.getBoundingClientRect().top;
    if (from && !matchMedia("(prefers-reduced-motion: reduce)").matches)
      el.animate([{ transform: `translateY(${from}px)` }, {}], { duration: 260, easing: "cubic-bezier(0.25, 1, 0.5, 1)" });
    return () => {
      lastTop = el.getBoundingClientRect().top;
    };
  }, []);
  return <span ref={ref} className="admin-nav-on absolute inset-0 rounded-control" />;
}

function NavItem({ item, counts, countsKey, pathname }: { item: NavEntry; counts: Promise<Counts | null>; countsKey: string; pathname: string }) {
  const active = navActive(pathname, item);
  return (
    <NavLink to={item.to} end={item.end} prefetch="intent" className="group relative block">
      <span
        className={`relative flex items-center justify-between rounded-control px-3 py-[7px] text-[13.5px] transition-colors ${active ? "font-medium text-ink" : "text-ink-3 hover:text-ink"}`}
      >
        {active && <NavGround />}
        <span className="relative">{item.label}</span>
        {item.count && (
          <Suspense key={countsKey} fallback={null}>
            <Await resolve={counts} errorElement={null}>
              {(resolved: Counts | null) => (
                <NavCount
                  value={resolved === null ? null : resolved[item.count!]}
                  className={`num relative min-w-5 rounded-full px-1.5 text-center text-[11px] font-semibold leading-5 ${item.tone === "bad" ? "bg-hot text-white" : "bg-accent-soft text-accent"}`}
                />
              )}
            </Await>
          </Suspense>
        )}
      </span>
    </NavLink>
  );
}

export default function AdminLayout({ loaderData }: Route.ComponentProps) {
  const { me, counts, countsKey } = loaderData;
  const navigation = useNavigation();
  const location = useLocation();
  // Dialogs and toasts are drawn outside this tree, so the page itself wears the night look while the console is open.
  useEffect(() => {
    const root = document.documentElement,
      before = root.dataset.theme;
    root.dataset.theme = "dark";
    root.classList.add("admin-night");
    return () => {
      root.classList.remove("admin-night");
      if (before === undefined) delete root.dataset.theme;
      else root.dataset.theme = before;
    };
  }, []);
  const groups = me.mustChangePassword
    ? []
    : NAV.map((group) => ({ ...group, items: group.items.filter((item) => !item.owner || me.owner) })).filter((group) => group.items.length);
  const flat = [...groups.flatMap((g) => g.items), ...ACCOUNTS];
  return (
    // The whole console wears the night-and-gold look of 访问概况 (TASK-0624, Owner 2026-11-12), whatever theme the
    // reader site is in: the dark tokens apply from this element down, and base.css deepens them under .admin-night.
    <div data-theme="dark" className="admin-night flex min-h-dvh bg-bg text-ink">
      <NavigationProgress active={navigation.state === "loading"} />
      <aside className="admin-rail sticky top-0 hidden h-dvh w-[216px] shrink-0 flex-col border-r border-line px-3 py-4 lg:flex">
        <a href="/" className="mb-5 flex items-center gap-2 px-2">
          <Wordmark size={18} className="text-ink" />
          <span className="text-[15px] font-semibold tracking-tight text-ink">后台</span>
        </a>
        <nav className="flex-1 space-y-4 overflow-y-auto">
          {groups.map((g) => (
            <div key={g.group}>
              <div className="mb-1 px-3 text-[11.5px] font-medium tracking-[.14em] text-accent/80">{g.group}</div>
              <div className="space-y-0.5">
                {g.items.map((i) => (
                  <NavItem key={i.to} item={i} counts={counts} countsKey={countsKey} pathname={location.pathname} />
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div className="mt-3 border-t border-line px-2 pt-3 text-[12.5px] text-ink-3">
          {ACCOUNTS.map((item) => (
            <NavItem key={item.to} item={item} counts={counts} countsKey={countsKey} pathname={location.pathname} />
          ))}
          <div className="flex items-center justify-between gap-2">
            <span className="truncate">{me.name}</span>
            {me.dev && <span className="rounded bg-amber/15 px-1.5 text-[11px] font-medium text-amber">开发</span>}
          </div>
          <form method="post" action="/api/auth/logout" className="mt-1.5">
            <input type="hidden" name="csrf" value={me.csrf} />
            <button type="submit" className="text-ink-4 hover:text-ink-2">
              退出登录
            </button>
          </form>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur lg:hidden">
          <div className="flex items-center gap-2 px-4 pt-3">
            <Wordmark size={16} className="text-ink" />
            <span className="text-[14px] font-semibold text-ink">后台</span>
            <span className="ml-auto" />
            {me.dev && <span className="rounded bg-amber/15 px-1.5 text-[11px] font-medium text-amber">开发</span>}
          </div>
          <nav className="no-scrollbar flex gap-1 overflow-x-auto px-3 py-2">
            {flat.map((i) => {
              const active = navActive(location.pathname, i);
              return (
                <NavLink
                  key={i.to}
                  to={i.to}
                  className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[13px] ${active ? "admin-pill-on font-semibold" : "text-ink-3"}`}
                >
                  {i.label}
                  {i.count && (
                    <Suspense key={countsKey} fallback={null}>
                      <Await resolve={counts} errorElement={null}>
                        {(resolved: Counts | null) => (
                          <NavCount value={resolved === null ? null : resolved[i.count!]} className="num ml-1 text-[11px] opacity-70" />
                        )}
                      </Await>
                    </Suspense>
                  )}
                </NavLink>
              );
            })}
          </nav>
        </div>
        <main className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
      <Toaster />
    </div>
  );
}
