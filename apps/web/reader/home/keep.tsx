// Keeping something of the home page to come back to (TASK-1043): an event is tracked, a report that stands alone is
// saved. Both are kept in this browser only (app/lib/tracking.ts, local-state.ts).
import { useState } from "react";
import { type SaveResult, toggleStar, useIsStarred } from "../../app/lib/local-state.ts";
import { toggleTracked, useIsTracked } from "../../app/lib/tracking.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { ACTION } from "../parts/phone-actions.tsx";
import { storeMessage } from "../saved/words.ts";
import { Icon } from "../shell/icons.tsx";
import { useHomeView } from "./view.tsx";

/** `large` stands beside the page's main button, the other in a line of text buttons. */
type Look = { large?: boolean };

/** `short`: what a phone has room for beside the page's main button. */
function Keep({ on, label, short, onPress, large }: Look & { on: boolean; label: string; short?: string; onPress: () => SaveResult }) {
  const { locale } = useHomeView();
  const [pressed, setPressed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const look = !large ? TEXT_BUTTON : `${ACTION} max-lg:px-4 ${on ? "bg-accent-soft text-accent-ink" : "bg-surface text-ink shadow-[var(--shadow-card)]"}`;
  return (
    <>
      <button
        type="button"
        aria-pressed={on}
        onClick={() => {
          const result = onPress();
          setPressed(true);
          setError(result.ok ? null : storeMessage(result.message, locale));
        }}
        className={look}
      >
        <Icon name="bookmark" size={large ? 18 : 16} filled={on} className={pressed && on ? "anim-bump" : undefined} />
        {large && short ? (
          <>
            <span className="lg:hidden">{short}</span>
            <span className="max-lg:hidden">{label}</span>
          </>
        ) : (
          label
        )}
      </button>
      {error && (
        <p role="alert" className="w-full text-[15px] leading-[22px] text-hot">
          {error}
        </p>
      )}
    </>
  );
}

/** `step`: where the event stands now; what comes after it is new to this reader. */
function Track({ id, step, large }: Look & { id: string; step: string | null }) {
  const { words } = useHomeView();
  const on = useIsTracked(id);
  return (
    <Keep
      on={on}
      label={on ? words.tracked : words.track}
      short={on ? undefined : words.trackShort}
      onPress={() => toggleTracked(id, step ?? undefined)}
      large={large}
    />
  );
}

function Save({ id, large }: Look & { id: string }) {
  const { words } = useHomeView();
  const on = useIsStarred(id);
  return <Keep on={on} label={on ? words.saved : words.save} onPress={() => toggleStar({ id })} large={large} />;
}

/** For a row of the page: its event where it has one, or else its report. */
export function KeepRow({ event, report, step, large }: Look & { event: string | null; report: string; step: string | null }) {
  return event ? <Track id={event} step={step} large={large} /> : <Save id={report} large={large} />;
}
