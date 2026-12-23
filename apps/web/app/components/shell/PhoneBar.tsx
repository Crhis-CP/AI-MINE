import { useLocation } from "react-router";
import { useOpenSearch } from "../../features/search/SearchOverlay";
import { useT, useTr } from "../../i18n";
import { Link, useNavigate } from "../../i18n/navigation";
import { IconChevronLeft, IconSearch } from "../icons";
import { MoreMenu } from "./MoreMenu";
import { ThemeToggle } from "./ThemeSwitch";
import { useEffect, useState, type ReactNode } from "react";

/**
 * A shared phone header; sticky dates below it use the same 48px offset. It always ends with the light/dark
 * switch and the "更多" menu, so every phone page has them in reach (TASK-0568, TASK-1043); pages without this
 * header get the shell's PhoneFallbackBar instead.
 */
export function PhoneBar({
  leading,
  center,
  actions,
  title,
  back,
  large = false,
  sub,
}: {
  leading?: ReactNode;
  center?: ReactNode;
  actions?: ReactNode;
  title?: ReactNode;
  /** The page above this one, for a reader who came straight here; the home page when it has no name. */
  back?: { to: string; label?: string };
  large?: boolean;
  sub?: ReactNode;
}) {
  const tr = useTr();
  const t = useT();
  const { key } = useLocation(),
    navigate = useNavigate();
  const [hasPrevious, setHasPrevious] = useState(false),
    [titleShown, setTitleShown] = useState(false);
  useEffect(() => {
    setHasPrevious(typeof history.state?.idx === "number" && history.state.idx > 0);
    if (!title || center) return;
    const heading = [...document.querySelectorAll<HTMLElement>("[data-page-title]")].find((el) => el.getClientRects().length > 0);
    if (!heading) {
      setTitleShown(true);
      return;
    }
    const observe = new IntersectionObserver(
      ([entry]) => {
        if ((history.state?.key ?? "default") === key) setTitleShown(!!entry && !entry.isIntersecting && entry.boundingClientRect.top < 48);
      },
      {
        rootMargin: "-48px 0px 0px 0px",
      },
    );
    observe.observe(heading);
    return () => observe.disconnect();
  }, [key, title, center]);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      setScrolled(window.scrollY > 4);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <>
      <header
        data-phone-bar=""
        className={`sticky top-0 z-40 -mx-4 bg-bg/85 px-4 backdrop-blur-xl backdrop-saturate-150 transition-shadow duration-200 lg:hidden ${scrolled ? "shadow-[0_1px_0_var(--line-soft)]" : ""}`}
      >
        {/* The title stands in the middle while there is room beside it, and gives way before the buttons do. */}
        <div className="-mx-2.5 grid h-12 grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center">
          <div className="flex min-w-0 items-center">
            {back ? (
              <button
                type="button"
                onClick={() => {
                  if (typeof history.state?.idx === "number" && history.state.idx > 0) navigate(-1);
                  else navigate(back.to);
                }}
                className="flex h-11 min-w-11 items-center gap-0.5 pl-1 pr-2 text-[16px] text-accent active:opacity-50"
              >
                <IconChevronLeft size={24} />
                <span className="max-w-[7em] truncate">{hasPrevious ? tr("返回") : (back.label ?? t.shell.home)}</span>
              </button>
            ) : (
              leading
            )}
          </div>
          <div className="flex min-w-0 items-center justify-center">
            {center ??
              (title && (
                <span
                  aria-hidden={!titleShown}
                  className={`truncate text-[15.5px] font-semibold transition-[opacity,transform] duration-200 ${titleShown ? "translate-y-0 opacity-100" : "translate-y-1 opacity-0"}`}
                >
                  {title}
                </span>
              ))}
          </div>
          <div className="flex min-w-0 items-center justify-end">
            {actions}
            <ThemeToggle />
            <MoreMenu phone />
          </div>
        </div>
      </header>
      {large && title && (
        <div className="pb-3 pt-0.5 lg:hidden">
          <h1 data-page-title="" className="text-[30px] font-bold leading-[1.25] tracking-[-0.01em] text-ink">
            {title}
          </h1>
          {sub && <div className="mt-1 text-[13.5px] leading-relaxed text-ink-4">{sub}</div>}
        </div>
      )}
    </>
  );
}

/** The phone's search button: opens the search layer; without scripts, 全部动态 at its search address (`to`). */
export function SearchButton({ to = "/all?search=1" }: { to?: string }) {
  const openSearch = useOpenSearch();
  const t = useT();
  return (
    <Link
      to={to}
      onClick={(event) => {
        if (openSearch && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          event.preventDefault();
          openSearch("", event.currentTarget);
        }
      }}
      aria-label={t.shell.search}
      className="flex size-11 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-bg-sunk hover:text-ink"
    >
      <IconSearch size={19} />
    </Link>
  );
}

/**
 * The phone top row of a page that has no PhoneBar of its own (reports, policies, prices, an event, a
 * not-found page): the site's mark home, the search, the light/dark switch and the "更多" menu. It scrolls away
 * with the page, and the stylesheet hides it wherever the page draws its own top bar (`[data-phone-bar]`).
 */
export function PhoneFallbackBar({ home }: { home: ReactNode }) {
  return (
    <div data-phone-fallback-bar="" className="-mx-2.5 flex h-12 items-center lg:hidden">
      <div className="mr-auto">{home}</div>
      <SearchButton />
      <ThemeToggle />
      <MoreMenu phone />
    </div>
  );
}
