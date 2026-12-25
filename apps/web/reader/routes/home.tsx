// The home page (TASK-0907; one lead and the picks by event since TASK-1043). Its reads are in home/read.server.ts, the
// page in home/page.tsx; here are its address and what it says of itself to browsers, caches and search engines. Until
// the first pick exists the unfiltered page shows the newest of 全部动态 (Owner, 2026-10-05; DEC-13).
import { data, redirect, useLocation } from "react-router";
import { canonicalCategoryFilter } from "@amp/contracts/taxonomy";
import { SITE } from "@amp/industry/site";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { markDegraded } from "../../app/lib/cache.server.ts";
import { Home } from "../home/page.tsx";
import { readHome } from "../home/read.server.ts";
import { localeOf, localizedPath } from "../i18n/locale.ts";
import { HOME_TITLE_EN, organizationLd, pageMeta, siteAddress, websiteLd } from "../lib/meta.ts";
import type { Route } from "./+types/home";

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const params = url.searchParams;
  const locale = localeOf(url.pathname);
  // Search lives on 全部动态; the parameters go along so old links still land on results.
  if (params.get("q")?.trim()) throw redirect(`${localizedPath("/all", locale)}${url.search}`);
  // Old links move to their address today: a retired category to its successor (ADR-0031), and the channel switch,
  // gone since TASK-0587 (every public report is in the news channel), is dropped.
  const categoryParam = params.get("category");
  const category = categoryParam ? canonicalCategoryFilter(categoryParam) : null;
  if (params.has("channel") || (categoryParam && category && category !== categoryParam)) {
    params.delete("channel");
    if (category) params.set("category", category);
    throw redirect(`${url.pathname}${url.search}`, 301);
  }
  const filters = { category, tag: params.get("tag")?.trim() || null, jurisdiction: params.get("jurisdiction")?.trim() || null };
  const { data: home, refreshAt, upstream, whole } = await readHome(request, { filters, locale });
  // A page with something missing is not kept: the next request tries again. A whole one may be shared until the next
  // scheduled release in this scope at the latest (TASK-0672).
  if (!whole) markDegraded();
  return data(
    { home, base: siteAddress() },
    home.failed ? { status: 503, headers: { "Cache-Control": "no-store" } } : { headers: readerPageHeaders(refreshAt, upstream) },
  );
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

/** The page's address with its list conditions, as search engines know it. */
function listPath(filters: { category: string | null; tag: string | null; jurisdiction: string | null }) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
  const conditions = query.toString();
  return conditions ? `/?${conditions}` : "/";
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const title = locale === "en" ? HOME_TITLE_EN : SITE.homeTitle;
  if (!loaderData) return [{ title }];
  const { home, base } = loaderData;
  const path = listPath(home.filters);
  return pageMeta({ base, locale, title, rawTitle: true, path, jsonLd: path === "/" ? [organizationLd(base), websiteLd(base)] : undefined });
}

export default function HomeRoute({ loaderData }: Route.ComponentProps) {
  return <Home data={loaderData.home} locale={localeOf(useLocation().pathname)} />;
}
