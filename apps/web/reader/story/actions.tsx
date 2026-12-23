// What a reader can do with the event (TASK-1043): save it, share it, take its outline away; on phones a bar at the foot
// of the screen with the first two, and a sheet with the page's sections and the rest.
import { useState } from "react";
import { Link, useLocation } from "react-router";
import { copyText } from "../../app/lib/clipboard.ts";
import { feedbackPath } from "../../app/lib/feedback-origin.ts";
import { toggleStar, useIsStarred } from "../../app/lib/local-state.ts";
import { Menu, MenuItem, Sheet, shareOrCopy } from "../item/tools.tsx";
import { itemWords } from "../item/words.ts";
import { ACTION, PhoneActionBar } from "../parts/phone-actions.tsx";
import { storeMessage } from "../saved/words.ts";
import { Icon } from "../shell/icons.tsx";
import { useStoryView } from "./view.tsx";

/** Saved in this browser only (app/lib/local-state.ts). */
function SaveButton({ id, onError }: { id: string; onError: (message: string | null) => void }) {
  const { words, locale } = useStoryView();
  const saved = useIsStarred(id, "story");
  const [pressed, setPressed] = useState(false);
  return (
    <button
      type="button"
      aria-pressed={saved}
      onClick={() => {
        const result = toggleStar({ type: "story", id });
        setPressed(true);
        onError(result.ok ? null : storeMessage(result.message, locale));
      }}
      className={`${ACTION} ${saved ? "bg-accent-soft text-accent-ink" : "bg-accent text-accent-contrast"}`}
    >
      <Icon name="bookmark" size={18} filled={saved} className={pressed && saved ? "anim-bump" : undefined} />
      {saved ? words.saved : words.save}
    </button>
  );
}

export interface Shared {
  id: string;
  title: string;
  url: string;
  /** The outline as text, for a chat or a note. */
  outline: string;
  say: (text: string) => void;
}

function useShare({ title, url, outline, say }: Shared) {
  const { locale, words } = useStoryView();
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
      const done = await shareOrCopy(title, url);
      if (done === "copied") say(linkCopied);
      if (done === "failed") say(copyFailed);
    },
    copyLink: () => copy(url, linkCopied),
    copyOutline: () => copy(outline, words.briefCopied),
  };
}

/** Under the headline on a wide screen. */
export function HeadingActions(shared: Shared) {
  const { locale, words } = useStoryView();
  const { share: shareWord, shareLink, copyLink: copyLinkWord } = itemWords(locale);
  const { share, copyLink, copyOutline } = useShare(shared);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="mt-6 hidden flex-wrap items-center gap-3 lg:flex">
      <SaveButton id={shared.id} onError={setError} />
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

/** At the foot of a phone's screen. */
export function PhoneActions(shared: Shared) {
  const { locale, words } = useStoryView();
  const { share } = useShare(shared);
  const [error, setError] = useState<string | null>(null);
  return (
    <PhoneActionBar label={words.pageTools} error={error} className="grid-cols-[1.25fr_1fr] gap-1.5 p-1.5">
      <SaveButton id={shared.id} onError={setError} />
      <button type="button" onClick={() => void share()} className={`${ACTION} text-ink`}>
        <Icon name="share" size={18} />
        {itemWords(locale).share}
      </button>
    </PhoneActionBar>
  );
}

/** The phone's "更多": where to go on this page, what to copy from it, and where to say that something in it is wrong. */
export function MoreSheet({
  open,
  onClose,
  sections,
  onSection,
  ...shared
}: Shared & { open: boolean; onClose: () => void; sections: Array<{ id: string; label: string }>; onSection: (id: string) => void }) {
  const { locale, words, to } = useStoryView();
  const { pathname, search } = useLocation();
  const { copyLink, copyOutline } = useShare(shared);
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
