// Passing a page on, and what else can be done with it: the same few things on an article, an event, a law and a set of
// rules, under the same names and in the same places. What a device cannot do is not offered on it.
import type { ReactNode } from "react";
import { useLocation } from "react-router";
import { copyText } from "../../app/lib/clipboard.ts";
import { feedbackPath } from "../../app/lib/feedback-origin.ts";
import { type Locale, localeOf, localizedPath, otherLanguagePath, wordsFor } from "../i18n/locale.ts";
import { plain } from "../lib/held.ts";
import { useOpenSearch } from "../search/overlay.tsx";
import { type Glyph, Icon } from "../shell/icons.tsx";
import { Link } from "./link.tsx";
import { Menu, MenuItem } from "./menu.tsx";
import { ACTION } from "./phone-actions.tsx";
import { Sheet } from "./sheet.tsx";
import { useSay } from "./toast.tsx";

const WORDS = {
  zh: {
    share: "分享",
    shareLink: "分享链接",
    shareImage: "分享图片",
    copyLink: "复制链接",
    linkCopied: "链接已复制",
    copyBrief: "复制要点",
    briefCopied: "要点已复制",
    copyFailed: "暂时无法复制，请使用浏览器分享。",
    report: "内容有误？告诉我们",
    onThisPage: "本页内容",
    more: "更多操作",
  },
  en: {
    share: "Share",
    shareLink: "Share link",
    shareImage: "Share image",
    copyLink: "Copy link",
    linkCopied: "Link copied",
    copyBrief: "Copy the outline",
    briefCopied: "Outline copied",
    copyFailed: "Can't copy right now; use the browser's share instead.",
    report: "Something wrong? Tell us",
    onThisPage: "On this page",
    more: "More actions",
  },
} as const satisfies Record<Locale, Record<string, string>>;
export const shareWords = (locale: Locale) => WORDS[locale];
const useShareWords = () => WORDS[localeOf(useLocation().pathname)];

export interface Shared {
  title: string;
  url: string;
  /** The page's outline as text, for a chat or a note. */
  outline?: string;
  /** Makes a picture of it to pass on. */
  onImage?: () => void;
}

/** Whether the device has a sheet of its own to pass things on with: phones and tablets. */
const hasShareSheet = () => !!navigator.share && matchMedia("(pointer: coarse)").matches;

interface Entry {
  icon: Glyph;
  label: string;
  act: () => void;
}
function useShare({ title, url, outline, onImage }: Shared) {
  const say = useSay();
  const words = useShareWords();
  const copy = async (text: string, done: string) => {
    try {
      await copyText(plain(text));
      say(done);
    } catch {
      say(words.copyFailed, { alert: true });
    }
  };
  const copyLink = () => void copy(url, words.linkCopied);
  /** A reader who closes the device's sheet has decided: nothing is copied behind their back. */
  const share = async () => {
    if (!hasShareSheet()) return copy(`${title}\n${url}`, words.linkCopied);
    try {
      await navigator.share({ title: plain(title), url });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) await copy(`${title}\n${url}`, words.linkCopied);
    }
  };
  const entries = (): Entry[] => [
    ...(hasShareSheet() ? [{ icon: "share" as const, label: words.shareLink, act: () => void share() }] : []),
    { icon: "copy", label: words.copyLink, act: copyLink },
    ...(outline ? [{ icon: "list" as const, label: words.copyBrief, act: () => void copy(outline, words.briefCopied) }] : []),
    ...(onImage ? [{ icon: "image" as const, label: words.shareImage, act: onImage }] : []),
  ];
  return { share: () => void share(), entries };
}

/** On a wide screen: a button beside the page's others, or, `small`, a round one in a row of them. */
export function ShareMenu({ small = false, ...shared }: Shared & { small?: boolean }) {
  const words = useShareWords();
  const { entries } = useShare(shared);
  return (
    <Menu
      label={words.share}
      {...(!small && { className: `${ACTION} bg-surface text-ink shadow-[var(--shadow-card)]`, panel: "left-0 top-14 origin-top-left" })}
      trigger={
        <>
          <Icon name="share" size={small ? 17 : 18} />
          {!small && words.share}
        </>
      }
    >
      {(close) =>
        entries().map(({ icon, label, act }) => (
          <MenuItem
            key={label}
            icon={<Icon name={icon} size={17} />}
            onSelect={() => {
              close();
              act();
            }}
          >
            {label}
          </MenuItem>
        ))
      }
    </Menu>
  );
}

/** On a phone: passes it on at once, with the device's own sheet where it has one. */
export function ShareButton({ className, children, ...shared }: Shared & { className: string; children: (label: string) => ReactNode }) {
  const { share } = useShare(shared);
  return (
    <button type="button" onClick={share} className={className}>
      {children(useShareWords().share)}
    </button>
  );
}

/** A row of a sheet. */
export const SHEET_ROW = "press-row flex min-h-12 w-full items-center gap-3 rounded-control px-2 text-left text-[17px] text-ink hover:bg-bg-sunk";

/** A page read by itself has no tab bar: from here the rest of the site can be reached, also by who came from a link sent to them. */
function WayOut({ onClose }: { onClose: () => void }) {
  const { pathname, search } = useLocation();
  const locale = localeOf(pathname);
  const words = wordsFor(locale);
  const openSearch = useOpenSearch();
  const way = "press flex min-h-14 flex-col items-center justify-center gap-1 rounded-control bg-bg-sunk text-[13px] leading-[18px] text-ink-2";
  return (
    <nav aria-label={words.mainNav} className="mt-3 grid grid-cols-3 gap-2">
      <Link to={localizedPath("/", locale)} className={way}>
        <Icon name="home" size={20} className="text-ink-3" />
        {words.homeLabel}
      </Link>
      <Link
        to={localizedPath("/all?search=1", locale)}
        className={way}
        onClick={(event) => {
          if (!openSearch) return;
          event.preventDefault();
          onClose();
          openSearch();
        }}
      >
        <Icon name="search" size={20} className="text-ink-3" />
        {words.search}
      </Link>
      <Link
        to={otherLanguagePath(pathname, search, locale)}
        replace
        preventScrollReset
        hrefLang={words.otherLang}
        lang={words.otherLang}
        aria-label={words.switchToLabel}
        className={way}
        onClick={onClose}
      >
        <Icon name="globe" size={20} className="text-ink-3" />
        {words.switchTo}
      </Link>
    </nav>
  );
}

/** What a reading page's “更多” holds on a phone: where to go on it, what to take from it, and where to say that it is wrong. */
export function MoreSheet({
  open,
  onClose,
  sections = [],
  onSection,
  children,
  ...shared
}: Shared & { open: boolean; onClose: () => void; sections?: Array<{ id: string; label: string }>; onSection?: (id: string) => void; children?: ReactNode }) {
  const words = useShareWords();
  const { pathname, search } = useLocation();
  const { entries } = useShare(shared);
  return (
    <Sheet open={open} onClose={onClose} title={sections.length ? words.onThisPage : words.more}>
      {sections.length > 0 && (
        <nav aria-label={words.onThisPage} className="mb-2 border-b border-line-soft pb-2">
          <ul>
            {sections.map(({ id, label }) => (
              <li key={id}>
                <a
                  href={`#${id}`}
                  className={SHEET_ROW}
                  onClick={(event) => {
                    event.preventDefault();
                    onClose();
                    // Once the page scrolls again.
                    requestAnimationFrame(() => onSection?.(id));
                  }}
                >
                  {label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {open &&
        entries().map(({ icon, label, act }) => (
          <button
            key={label}
            type="button"
            className={SHEET_ROW}
            onClick={() => {
              onClose();
              act();
            }}
          >
            <Icon name={icon} size={20} className="text-ink-3" />
            {label}
          </button>
        ))}
      {children}
      <Link to={localizedPath(feedbackPath(pathname, search), localeOf(pathname))} className={SHEET_ROW}>
        <Icon name="message" size={20} className="text-ink-3" />
        {words.report}
      </Link>
      <WayOut onClose={onClose} />
    </Sheet>
  );
}
