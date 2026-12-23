// "更多" (TASK-0946): the pages about the site, the settings and the language, at the end of the desktop header and, since
// TASK-1043, of a phone's top row, where 分类 is in it as well. A phone's light/dark button stands beside it, not in it.
import { useEffect, useRef } from "react";
import { Link as PlainLink, useLocation } from "react-router";
import { UnreadMark } from "../../features/changelog/UnreadMark";
import { otherLanguagePath, useLocale, useT, useTr } from "../../i18n";
import { feedbackPath } from "../../lib/feedback-origin";
import { IconMore } from "../icons";
import { IntentLink as Link } from "../ui/IntentLink";
import { MORE_NAV, type NavItem, PHONE_MORE, tabIsActive } from "./nav";
import { ThemeToggle } from "./ThemeSwitch";

const [ABOUT, ...ADDED] = MORE_NAV;
const PHONE_NAV = [{ ...ABOUT!, items: [...PHONE_MORE, ...ABOUT!.items] }, ...ADDED];

function MenuLink({ item }: { item: NavItem }) {
  const { pathname, search } = useLocation();
  const active = tabIsActive(item, pathname);
  const t = useT();
  const Icon = item.icon;
  return (
    <Link
      // 反馈 carries the page it was opened from.
      to={item.to === "/feedback" ? feedbackPath(pathname, search) : item.to}
      aria-current={active ? "page" : undefined}
      className={`flex h-11 items-center gap-2.5 rounded-control px-2.5 text-[15px] lg:h-10 ${active ? "bg-accent-soft font-semibold text-ink" : "text-ink-2 hover:bg-bg-sunk hover:text-ink active:bg-bg-sunk"}`}
    >
      <span className={`flex w-[20px] shrink-0 justify-center ${active ? "text-accent" : "text-ink-4"}`}>
        <Icon size={17} />
      </span>
      <span className="min-w-0 flex-1 truncate">{t.nav[item.to] ?? item.label}</span>
      {item.to === "/changelog" && <UnreadMark />}
    </Link>
  );
}

/** The same page in the other interface language; a plain link, so the address is not re-localised. */
function LanguageSwitch() {
  const { pathname, search } = useLocation();
  const locale = useLocale(),
    t = useT();
  return (
    <PlainLink
      to={otherLanguagePath(pathname, search, locale)}
      hrefLang={locale === "en" ? "zh-CN" : "en"}
      lang={locale === "en" ? "zh-CN" : "en"}
      aria-label={t.shell.switchToLabel}
      data-language-switch=""
      className="flex h-9 items-center rounded-full bg-bg-sunk px-3.5 text-[13.5px] font-semibold text-ink-2 hover:text-ink max-lg:h-11"
    >
      {t.shell.switchTo}
    </PlainLink>
  );
}

/** A native disclosure: usable without scripts; closes on navigation, outside clicks and Escape. */
export function MoreMenu({ phone = false }: { phone?: boolean }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const t = useT();
  const tr = useTr();
  const { pathname, search } = useLocation();
  const previousLocation = useRef({ pathname, search });
  const sections = phone ? PHONE_NAV : MORE_NAV;
  const active = sections.some((section) => section.items.some((item) => tabIsActive(item, pathname)));
  // Preserve a native open state across hydration; close it on later location changes.
  useEffect(() => {
    if (previousLocation.current.pathname !== pathname || previousLocation.current.search !== search) {
      if (ref.current) ref.current.open = false;
      previousLocation.current = { pathname, search };
    }
  }, [pathname, search]);
  useEffect(() => {
    const close = (event: Event) => {
      const menu = ref.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !menu.contains(event.target as Node)) {
        menu.open = false;
        if (event instanceof KeyboardEvent) menu.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  const row = "flex h-11 items-center justify-between gap-3 pl-2.5 pr-1 text-[15px] text-ink-2";
  return (
    <details ref={ref} data-more-menu={phone ? "phone" : ""} className="group relative shrink-0">
      <summary
        aria-label={t.shell.more}
        title={t.shell.more}
        className={`relative flex cursor-pointer list-none items-center justify-center rounded-full [&::-webkit-details-marker]:hidden ${phone ? "size-11" : "size-10"} ${
          active ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-bg-sunk hover:text-ink group-open:bg-bg-sunk group-open:text-ink"
        }`}
      >
        <IconMore size={20} />
        <span className={`absolute flex ${phone ? "right-2.5 top-2.5" : "right-1.5 top-1.5"}`}>
          <UnreadMark />
        </span>
      </summary>
      <div className="absolute right-0 top-[calc(100%+6px)] z-40 w-60 rounded-card border border-line bg-raised p-1.5 shadow-[var(--shadow-pop)]">
        {sections.map((section) => (
          <div key={section.title} className="[&+&]:mt-1.5 [&+&]:border-t [&+&]:border-line-soft [&+&]:pt-1.5">
            {sections.length > 1 && <div className="px-2.5 pb-1 pt-1 text-[12px] text-ink-4">{tr.maybe(section.title)}</div>}
            {section.items.map((item) => (
              <MenuLink key={item.to} item={item} />
            ))}
          </div>
        ))}
        <div className="mt-1.5 border-t border-line-soft pt-1.5">
          <div className={row}>
            <span>{t.shell.language}</span>
            <LanguageSwitch />
          </div>
          {!phone && (
            <div className={row}>
              <span>{t.shell.appearance}</span>
              <ThemeToggle />
            </div>
          )}
        </div>
      </div>
    </details>
  );
}
