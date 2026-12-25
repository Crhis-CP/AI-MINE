// The document of the rewritten reader (DEC-79). It carries what every reader page needs before any page code: the
// release id the client error recovery compares, the theme set before the first paint, icons, feed and manifest
// links, and a mark naming this implementation, so a preview or the start log can be checked against the page.
import { Links, Meta, Outlet, Scripts, ScrollRestoration, useLocation, useRouteLoaderData } from "react-router";
import { SITE } from "@amp/industry/site";
import { ICON_LINKS } from "../app/lib/icons.ts";
import { useHydratedFlag } from "../app/lib/hydration.ts";
import { THEME_BOOT_SCRIPT, useAppearanceSync } from "../app/lib/local-state.ts";
import { pagesSentBack } from "../reader-impl.ts";
import { localeOf } from "./i18n/locale.ts";
import { EARLY_SCRIPT, useAwake } from "./lib/early.ts";
import type { Route } from "./+types/root";
import "./styles/reader.css";

/** Search-console ownership codes (TASK-0590): set in the deployment, shown on the home page only. */
const VERIFICATION = [
  ["google-site-verification", "GOOGLE_SITE_VERIFICATION"],
  ["msvalidate.01", "BING_SITE_VERIFICATION"],
  ["baidu-site-verification", "BAIDU_SITE_VERIFICATION"],
] as const;

export function loader() {
  const verification = VERIFICATION.flatMap(([name, variable]) => {
    const value = (process.env[variable] ?? "").trim();
    return /^[A-Za-z0-9_.-]{1,120}$/.test(value) ? [{ name, content: value }] : [];
  });
  // Pages sent back to the old reader one by one (READER_IMPL=old:story, TASK-1043): named in the document, so this
  // build's client loads them as whole documents (routes/layout.tsx). Usually there are none and nothing is said.
  const back = pagesSentBack() ?? [];
  return { release: process.env.AMP_RELEASE || "dev", ...(verification.length ? { verification } : {}), ...(back.length ? { sentBack: back.join(" ") } : {}) };
}

/**
 * What the loader answers is fixed for the life of the process, so it is read once a document: a page whose own loader
 * stays put asks the server nothing (TASK-0941), and one that could not be reached fails alone, in the site's words and
 * under its header; read along with it, this route failed too and left a bare error in place of the site (TASK-1071).
 */
export const shouldRevalidate = () => false;

export const links: Route.LinksFunction = () => [
  ...ICON_LINKS,
  { rel: "manifest", href: "/manifest.webmanifest" },
  { rel: "alternate", type: "application/rss+xml", title: `${SITE.name} — 精选`, href: "/feed.xml" },
];

export function Layout({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const rootData = useRouteLoaderData<typeof loader>("root");
  return (
    <html lang={localeOf(pathname) === "en" ? "en" : SITE.locale} suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="amp-release" content={rootData?.release ?? "dev"} />
        <meta name="amp-reader" content="new" />
        {rootData?.sentBack && <meta name="amp-reader-sent-back" content={rootData.sentBack} />}
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f4f1eb" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#1c1a17" />
        {(pathname === "/" || pathname === "/en") && rootData?.verification?.map((tag) => <meta key={tag.name} name={tag.name} content={tag.content} />)}
        {/* Checked-in code only; the page's policy allows it by the hash of this exact text (reader/entry.server.tsx). */}
        <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: EARLY_SCRIPT }} />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration getKey={(location) => location.key} />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  // Entrance motion (the switches' gliding thumb) plays only for parts mounted after the first hydration.
  useHydratedFlag();
  useAppearanceSync();
  useAwake();
  return <Outlet />;
}
