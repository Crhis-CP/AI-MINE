// The document of every reader page: what it needs before any page code. The release id the client error recovery
// compares, the theme set before the first paint, icons, feed and manifest links.
import { Links, Meta, Outlet, Scripts, ScrollRestoration, useLocation, useRouteLoaderData } from "react-router";
import { SITE } from "@amp/industry/site";
import { ICON_LINKS } from "../shared/icon-links.ts";
import { useHydratedFlag } from "../shared/hydration.ts";
import { THEME_BOOT_SCRIPT, THEME_COLOR, useAppearanceSync } from "./lib/local-state.ts";
import { localeOf } from "./i18n/locale.ts";
import { EARLY_SCRIPT, useAwake } from "./lib/early.ts";
import type { Route } from "./+types/root";
import "./styles/reader.css";

/** For what fails above the page itself, such as a title made from an answer that is not what it should be. */
export { ErrorBoundary } from "./routes/layout.tsx";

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
  return { release: process.env.AMP_RELEASE || "dev", ...(verification.length ? { verification } : {}) };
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
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" media="(prefers-color-scheme: light)" content={THEME_COLOR.light} />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content={THEME_COLOR.dark} />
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
