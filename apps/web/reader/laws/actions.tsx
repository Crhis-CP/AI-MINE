// What a reader can do with a document (TASK-1071): track it, open the official text, share it, take its outline away; on
// phones a bar at the foot of the screen with the first two, and a sheet with the page's sections and the rest.
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { copyText } from "../../app/lib/clipboard.ts";
import { feedbackPath } from "../../app/lib/feedback-origin.ts";
import { noteMoved, toggleTracked, useIsTracked } from "../../app/lib/tracking.ts";
import { Menu, MenuItem, Sheet, shareOrCopy } from "../item/tools.tsx";
import { itemWords } from "../item/words.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { ACTION, PhoneActionBar } from "../parts/phone-actions.tsx";
import { storeMessage } from "../saved/words.ts";
import { Icon } from "../shell/icons.tsx";
import { plain } from "../lib/held.ts";
import { useLawView } from "./view.tsx";

export interface Shared {
  id: string;
  /** The number it had in the library before it was checked line by line; it may be tracked under that. */
  olderId: string | null;
  /** What tracking it is called: this document, or these rules. */
  track: string;
  title: string;
  url: string;
  /** The official page of a document; a set of rules has none of its own. */
  original: string | null;
  /** The outline as text, for a chat or a note. */
  outline: string;
  say: (text: string) => void;
}

/** The number a document had in the library before it was checked line by line, where it was another. */
export const olderIdOf = ({ id, policy_id }: { id: string; policy_id: string | null }): string | null => (policy_id === id ? null : policy_id);

const TRACK_LOOK = {
  /** What a page is mostly used for. */
  main: (tracked: boolean) => `${ACTION} ${tracked ? "bg-accent-soft text-accent-ink" : "bg-accent text-accent-contrast"}`,
  /** Beside the button that leads on. */
  second: (tracked: boolean) => `${ACTION} ${tracked ? "bg-accent-soft text-accent-ink" : "bg-surface text-ink shadow-[var(--shadow-card)]"}`,
  /** In words, under a row of a list. */
  text: () => `${TEXT_BUTTON} !my-0 !gap-1.5`,
};
/** Kept in this browser only (app/lib/tracking.ts). */
export function TrackButton({
  id,
  olderId,
  track,
  look = "main",
  say,
  onError,
}: Pick<Shared, "id" | "olderId" | "track"> & { look?: keyof typeof TRACK_LOOK; say?: Shared["say"]; onError: (message: string | null) => void }) {
  const { words, locale } = useLawView();
  const tracked = useIsTracked(id);
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    if (olderId) noteMoved(olderId, id);
  }, [olderId, id]);
  return (
    <button
      type="button"
      aria-pressed={tracked}
      onClick={() => {
        const result = toggleTracked(id, {}, "policy");
        setPressed(true);
        onError(result.ok ? null : storeMessage(result.message, locale));
        if (result.ok) say?.(result.added ? words.nowTracked : words.notTracked);
      }}
      className={TRACK_LOOK[look](tracked)}
    >
      <Icon name="bookmark" size={look === "text" ? 16 : 18} filled={tracked} className={pressed && tracked ? "anim-bump" : undefined} />
      {tracked ? words.tracked : track}
    </button>
  );
}

function useShare({ title, url, outline, say }: Shared) {
  const { locale, words } = useLawView();
  const { linkCopied, copyFailed } = itemWords(locale);
  const copy = async (text: string, done: string) => {
    try {
      await copyText(text);
      say(done);
    } catch {
      say(copyFailed);
    }
  };
  return {
    share: async () => {
      const done = await shareOrCopy(plain(title), url);
      if (done === "copied") say(linkCopied);
      if (done === "failed") say(copyFailed);
    },
    copyLink: () => copy(url, linkCopied),
    copyOutline: () => copy(plain(outline), words.briefCopied),
  };
}

function OriginalButton({ href, className }: { href: string; className: string }) {
  const { words } = useLawView();
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`${ACTION} ${className}`}>
      {words.original}
      <Icon name="external" size={18} />
      <span className="sr-only">{words.opensNew}</span>
    </a>
  );
}

/** To the full text further down the page. */
function TextButton({ onText, className }: { onText: () => void; className: string }) {
  const { words } = useLawView();
  return (
    <button type="button" onClick={onText} className={`${ACTION} ${className}`}>
      {words.readText}
      <Icon name="arrowDown" size={18} />
    </button>
  );
}

/** Under the headline on a wide screen; `onText` where the full text is on this page. */
export function HeadingActions({ onText, ...shared }: Shared & { onText?: () => void }) {
  const { locale, words } = useLawView();
  const { share: shareWord, shareLink, copyLink: copyLinkWord } = itemWords(locale);
  const { share, copyLink, copyOutline } = useShare(shared);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="mt-6 hidden flex-wrap items-center gap-3 lg:flex">
      <TrackButton {...shared} onError={setError} />
      {onText && <TextButton onText={onText} className="bg-surface text-ink shadow-[var(--shadow-card)]" />}
      {shared.original && <OriginalButton href={shared.original} className="bg-surface text-ink shadow-[var(--shadow-card)]" />}
      <Menu
        label={shareWord}
        className={`${ACTION} bg-surface text-ink shadow-[var(--shadow-card)]`}
        panel="left-0 top-14 origin-top-left"
        trigger={
          <>
            <Icon name="share" size={18} />
            {shareWord}
          </>
        }
      >
        {(close) =>
          (
            [
              ["share", shareLink, share],
              ["copy", copyLinkWord, copyLink],
              ["list", words.copyBrief, copyOutline],
            ] as const
          ).map(([icon, label, act]) => (
            <MenuItem
              key={icon}
              icon={<Icon name={icon} size={17} />}
              onSelect={() => {
                close();
                void act();
              }}
            >
              {label}
            </MenuItem>
          ))
        }
      </Menu>
      {error && (
        <p role="alert" className="w-full text-[15px] leading-[22px] text-hot">
          {error}
        </p>
      )}
    </div>
  );
}

/** At the foot of a phone's screen: track it, and read it here or on the official page or, for a set of rules, pass it on. */
export function PhoneActions({ label, onText, ...shared }: Shared & { label: string; onText?: () => void }) {
  const { locale } = useLawView();
  const { share } = useShare(shared);
  const [error, setError] = useState<string | null>(null);
  return (
    <PhoneActionBar label={label} error={error} className="grid-cols-2 gap-1.5 p-1.5">
      <TrackButton {...shared} onError={setError} />
      {onText ? (
        <TextButton onText={onText} className="text-ink" />
      ) : shared.original ? (
        <OriginalButton href={shared.original} className="text-ink" />
      ) : (
        <button type="button" onClick={() => void share()} className={`${ACTION} text-ink`}>
          <Icon name="share" size={18} />
          {itemWords(locale).share}
        </button>
      )}
    </PhoneActionBar>
  );
}

/** The phone's "更多": where to go on this page, how to pass it on, and where to say that something in it is wrong. */
export function MoreSheet({
  open,
  onClose,
  sections,
  onSection,
  ...shared
}: Shared & { open: boolean; onClose: () => void; sections: Array<{ id: string; label: string }>; onSection: (id: string) => void }) {
  const { locale, words, to } = useLawView();
  const { pathname, search } = useLocation();
  const { share, copyLink, copyOutline } = useShare(shared);
  const tools = itemWords(locale);
  const row =
    "flex min-h-12 w-full items-center gap-3 rounded-control px-2 text-left text-[17px] text-ink transition-colors hover:bg-bg-sunk active:bg-bg-sunk";
  return (
    <Sheet open={open} onClose={onClose} title={words.onThisPage} words={tools}>
      <nav aria-label={words.onThisPage}>
        <ul>
          {sections.map(({ id, label }) => (
            <li key={id}>
              <a
                href={`#${id}`}
                className={row}
                onClick={(event) => {
                  event.preventDefault();
                  onClose();
                  // Once the sheet has gone and the page scrolls again.
                  requestAnimationFrame(() => onSection(id));
                }}
              >
                {label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="mt-2 border-t border-line-soft pt-2">
        {(
          [
            ["share", tools.share, share],
            ["copy", tools.copyLink, copyLink],
            ["list", words.copyBrief, copyOutline],
          ] as const
        ).map(([icon, label, act]) => (
          <button
            key={icon}
            type="button"
            className={row}
            onClick={() => {
              onClose();
              void act();
            }}
          >
            <Icon name={icon} size={20} className="text-ink-3" />
            {label}
          </button>
        ))}
        <Link to={to(feedbackPath(pathname, search))} className={row}>
          <Icon name="message" size={20} className="text-ink-3" />
          {tools.reportError}
        </Link>
      </div>
    </Sheet>
  );
}
