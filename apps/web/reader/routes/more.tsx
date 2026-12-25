// 设置 (TASK-1043): the language, the light and dark, the font and the reading face, kept on this device. The other pages
// are in the "更多" menu, on every page (shell/MoreMenu.tsx).
import { type ReactNode, useState } from "react";
import { useLocation } from "react-router";
import { settingsWords } from "../copy/settings-words.ts";
import { localeOf, localizedPath, otherLanguagePath, wordsFor } from "../i18n/locale.ts";
import { setFontPreference, setReadingFace, useFontPreference, useReadingFace, useThemePreference } from "../lib/local-state.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { BackButton } from "../parts/back.tsx";
import { Choice } from "../parts/choice.tsx";
import { Link } from "../parts/link.tsx";
import { Collapse } from "../parts/motion.tsx";
import { useShellData } from "../shell/data.ts";
import { FilingLinks } from "../shell/Footer.tsx";
import { ListBar, SearchButton } from "../shell/Phone.tsx";
import { turnTheme } from "../shell/ThemeToggle.tsx";
import type { Route } from "./+types/more";

/** Shared caches may keep this page for five minutes. */
export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=600" };
}

export function meta({ location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  return pageMeta({ base: siteAddress(), locale, title: settingsWords(locale).title, path: "/more", noindex: true });
}

/** `scripted`: it can be changed only by a script, and is left out where there is none. */
function Row({ name, scripted = false, children }: { name: string; scripted?: boolean; children: ReactNode }) {
  return (
    <li className={`flex flex-wrap items-center justify-between gap-x-2 px-4 py-2.5 lg:px-5 ${scripted ? "noscript:hidden" : ""}`}>
      <span className="py-2 text-[17px] leading-[28px]">{name}</span>
      {children}
    </li>
  );
}

export default function SettingsPage() {
  const { pathname, search } = useLocation();
  const locale = localeOf(pathname);
  const site = wordsFor(locale);
  const words = settingsWords(locale);
  const { filings } = useShellData();
  const theme = useThemePreference();
  const font = useFontPreference();
  const face = useReadingFace();
  const [kept, setKept] = useState(true);
  return (
    <div className="mx-auto max-w-[640px] pb-12">
      <ListBar leading={<BackButton to="/" />} center={null} actions={<SearchButton locale={locale} words={site} />} locale={locale} words={site} />
      <h1 data-page-title="" className="pb-5 pt-5 text-[34px] font-bold leading-[41px] lg:pt-1">
        {words.title}
      </h1>
      <ul className="card divide-y divide-line-soft">
        <Row name={site.language}>
          <Link
            to={otherLanguagePath(pathname, search, locale)}
            replace
            preventScrollReset
            hrefLang={site.otherLang}
            lang={site.otherLang}
            aria-label={site.switchToLabel}
            data-language-switch=""
            className="press flex h-11 items-center rounded-full bg-bg-sunk px-4 text-[15px] font-semibold text-ink-2 hover:text-ink"
          >
            {site.switchTo}
          </Link>
        </Row>
        <Row scripted name={site.appearance}>
          <Choice
            label={site.appearance}
            value={theme ?? "system"}
            options={[
              ["dark", words.dark],
              ["system", words.system],
              ["light", words.light],
            ]}
            onChange={(next) => turnTheme(next === "system" ? null : next)}
          />
        </Row>
        <Row scripted name={words.font}>
          <Choice
            label={words.font}
            value={font ?? "own"}
            options={[
              ["own", words.ownFont],
              ["browser", words.browserFont],
            ]}
            onChange={(next) => setKept(setFontPreference(next === "browser" ? next : null))}
          />
        </Row>
        <Row scripted name={words.text}>
          <Choice
            label={words.text}
            value={face ?? "sans"}
            options={[
              ["sans", words.sans],
              ["serif", words.serif],
            ]}
            onChange={(next) => setKept(setReadingFace(next === "serif" ? next : null))}
          />
        </Row>
      </ul>
      <Collapse open={!kept}>
        <p role="status" className="px-4 pt-3 text-[15px] leading-[22px] text-ink-3 lg:px-5">
          {words.unsaved}
        </p>
      </Collapse>
      <div className="mt-5 flex flex-wrap justify-center gap-x-4 text-[13px] leading-[18px] text-ink-4 [&>*]:inline-flex [&>*]:min-h-11 [&>*]:min-w-11 [&>*]:items-center [&>*]:justify-center">
        <Link to={localizedPath("/terms", locale)} className="hover:text-ink-2">
          {words.terms}
        </Link>
        <Link to={localizedPath("/privacy", locale)} className="hover:text-ink-2">
          {words.privacy}
        </Link>
        <a href="/feed.xml" className="hover:text-ink-2">
          RSS
        </a>
        <FilingLinks filings={filings} words={site} linkClassName="hover:text-ink-2" />
      </div>
    </div>
  );
}
