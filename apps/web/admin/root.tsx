// The document of the admin console: its own host, its own build, Chinese only, never in a search result.
import { useContext } from "react";
import { SITE } from "@amp/industry/site";
import { isRouteErrorResponse, Links, Meta, Outlet, Scripts, ScrollRestoration, useRouteError, useRouteLoaderData } from "react-router";
import type { Route } from "./+types/root";
import "./admin.css";
import brandSans from "../shared/fonts/InstrumentSans_400Regular.woff2?url";
import { NonceContext } from "../shared/csp.ts";
import { useHydratedFlag } from "../shared/hydration.ts";
import { ICON_LINKS } from "../shared/icon-links.ts";
import { Wordmark } from "../shared/Logo.tsx";
import { buttonClass } from "./parts/button-class.ts";

export const loader = () => ({ release: process.env.AMP_RELEASE || "dev" });

export const links: Route.LinksFunction = () => [
  // The Latin text face (shared/base.css); the other weights and the figures load when first used.
  { rel: "preload", href: brandSans, as: "font", type: "font/woff2", crossOrigin: "anonymous" },
  ...ICON_LINKS,
];

/** Sign-in and the error page follow the device; the console itself is always dark (routes/layout.tsx). */
const THEME_SCRIPT = `document.documentElement.setAttribute("data-theme",window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light")`;

export function Layout({ children }: { children: React.ReactNode }) {
  const nonce = useContext(NonceContext);
  const rootData = useRouteLoaderData<typeof loader>("root");
  return (
    <html lang={SITE.locale} suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="amp-release" content={rootData?.release ?? "dev"} />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f9f6f0" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#1c1a17" />
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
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

/** Only a page nobody matched falls back to this; every page names itself. */
export function meta({ error }: Route.MetaArgs) {
  if (!error) return [];
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return [{ title: `${notFound ? "页面不存在" : "暂时无法加载"} · ${SITE.name} 后台` }, { name: "robots", content: "noindex" }];
}

export default function App() {
  useHydratedFlag();
  return <Outlet />;
}

export function ErrorBoundary() {
  const error = useRouteError();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const notFound = status === 404;
  return (
    <div className="flex min-h-[70vh] items-center justify-center px-2 py-16">
      <div className="max-w-sm text-center">
        <Wordmark size={28} className="mb-5 text-ink" />
        <div className="mono text-[12px] text-ink-4">{status}</div>
        <h1 className="mt-1.5 text-[20px] font-bold text-ink">{notFound ? "这里没有内容" : "暂时无法加载"}</h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-ink-3">{notFound ? "你访问的页面不存在。" : "服务暂时繁忙，请稍后再试。"}</p>
        <a href="/admin" className={`${buttonClass("primary")} mt-6`}>
          回到后台首页
        </a>
      </div>
    </div>
  );
}
