// 设置 (TASK-1043): the language, the light and dark, the font and the reading face, kept on this device. It was the phone's
// 我的, whose links to the other pages are in the "更多" menu now, on every page (components/shell/MoreMenu.tsx).
import { PhoneBar } from "../lists/PhoneBar.tsx";
import { setFontPreference, setReadingFace, useFontPreference, useReadingFace } from "../lib/local-state.ts";
import { otherLanguagePath, useLocale, useT, useTr } from "../i18n/index.ts";
import { useState } from "react";
import { Link as PlainLink, useLocation } from "react-router";
import { Link } from "../i18n/navigation.tsx";
import { pageMeta } from "../lib/seo.ts";
import { ThemeSwitch } from "../lists/ThemeSwitch.tsx";
import { FilingLinks } from "../shell/Footer.tsx";
import { useShellData } from "../shell/data.ts";
import { wordsFor } from "../i18n/locale.ts";
import { IconMoon } from "../lists/icons.tsx";

/** Shared caches may keep this page for five minutes. */
export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=600" };
}

export function meta() {
  return pageMeta({ title: "设置", path: "/more", noindex: true });
}

const ROW = "flex min-h-[64px] flex-wrap items-center gap-3 px-4 py-2 text-[17px] font-medium text-ink";
const CONTROL = "h-11 rounded-control border border-line bg-surface text-[16px] text-ink-2 active:bg-bg-sunk";

export default function SettingsPage() {
  const tr = useTr();
  const location = useLocation();
  const { filings } = useShellData();
  const font = useFontPreference();
  const face = useReadingFace();
  const t = useT(),
    locale = useLocale();
  const [fontSaved, setFontSaved] = useState(true);
  return (
    <div className="mx-auto max-w-[640px] pb-8">
      <PhoneBar back={{ to: "/" }} title={tr("设置")} large />
      <h1 className="hidden pb-4 pt-1 text-[24px] font-bold text-ink lg:block">{tr("设置")}</h1>
      <ul className="card divide-y divide-line-soft">
        <li className={ROW}>
          <span className="w-[18px] text-center text-[13px] font-semibold text-ink-3" aria-hidden="true">
            {locale === "en" ? "中" : "En"}
          </span>
          <span className="flex-1">{t.shell.language}</span>
          {/* The language switch leaves the language, so its address is not re-localised. */}
          <PlainLink
            to={otherLanguagePath(location.pathname, location.search, locale)}
            hrefLang={locale === "en" ? "zh-CN" : "en"}
            lang={locale === "en" ? "zh-CN" : "en"}
            aria-label={t.shell.switchToLabel}
            data-language-switch=""
            className={`flex items-center px-3.5 font-semibold ${CONTROL}`}
          >
            {t.shell.switchTo}
          </PlainLink>
        </li>
        <li className={ROW}>
          <span className="text-ink-3">
            <IconMoon size={18} />
          </span>
          <span className="flex-1">{tr("外观")}</span>
          <ThemeSwitch labelled className="w-[228px]" />
        </li>
        <li className={ROW}>
          <span className="w-[18px] text-center text-ink-3" aria-hidden="true">
            Aa
          </span>
          <label htmlFor="reader-font" className="flex-1">
            {tr("字体")}
          </label>
          <select
            id="reader-font"
            value={font ?? "system"}
            onChange={(event) => setFontSaved(setFontPreference(event.target.value === "browser" ? "browser" : null))}
            className={`max-w-[190px] px-2 ${CONTROL}`}
          >
            <option value="system">{tr("默认字体")}</option>
            <option value="browser">{tr("浏览器默认字体")}</option>
          </select>
          {!fontSaved && (
            <p role="status" className="w-full text-[15px] font-normal text-ink-3">
              {tr("浏览器未能保存，当前页面仍可使用。")}
            </p>
          )}
        </li>
        <li className={ROW}>
          <span className="w-[18px] text-center text-ink-3" style={{ fontFamily: '"Songti SC","STSong","Noto Serif SC",serif' }} aria-hidden="true">
            {tr("文")}
          </span>
          <label htmlFor="reader-face" className="flex-1">
            {tr("正文")}
          </label>
          <select
            id="reader-face"
            value={face ?? "sans"}
            onChange={(event) => setReadingFace(event.target.value === "serif" ? "serif" : null)}
            className={`max-w-[190px] px-2 ${CONTROL}`}
          >
            <option value="sans">{tr("黑体")}</option>
            <option value="serif">{tr("宋体")}</option>
          </select>
        </li>
      </ul>
      <div className="mt-5 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[13px] text-ink-4">
        <Link to="/terms" className="hover:text-ink-2">
          {tr("使用规则")}
        </Link>
        <Link to="/privacy" className="hover:text-ink-2">
          {tr("隐私说明")}
        </Link>
        <a href="/feed.xml" className="hover:text-ink-2">
          RSS
        </a>
        <FilingLinks filings={filings} words={wordsFor(locale)} linkClassName="hover:text-ink-2" />
      </div>
    </div>
  );
}
