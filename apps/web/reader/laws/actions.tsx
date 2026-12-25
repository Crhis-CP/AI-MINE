// What a reader can do with a document or a set of rules (TASK-1071): track it, open the official text, pass it on; on
// phones a bar at the foot of the screen with the first two.
import { KeepButton } from "../parts/keep.tsx";
import { ACTION, PhoneActionBar } from "../parts/phone-actions.tsx";
import { type Shared as Passed, ShareButton, ShareMenu } from "../parts/share.tsx";
import { Icon } from "../shell/icons.tsx";
import { useLawView } from "./view.tsx";

export interface Shared extends Passed {
  id: string;
  /** The number it had in the library before it was checked line by line; it may be tracked under that. */
  olderId: string | null;
  /** What tracking it is called: this document, or these rules. */
  track: string;
  /** The official page of a document; a set of rules has none of its own. */
  original: string | null;
}

/** The number a document had in the library before it was checked line by line, where it was another. */
export const olderIdOf = ({ id, policy_id }: { id: string; policy_id: string | null }): string | null => (policy_id === id ? null : policy_id);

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
export function HeadingActions({ onText, id, olderId, track, original, ...passed }: Shared & { onText?: () => void }) {
  return (
    <div className="mt-6 hidden flex-wrap items-center gap-3 lg:flex">
      <KeepButton type="policy" id={id} olderId={olderId} label={track} />
      {onText && <TextButton onText={onText} className="bg-surface text-ink shadow-[var(--shadow-card)]" />}
      {original && <OriginalButton href={original} className="bg-surface text-ink shadow-[var(--shadow-card)]" />}
      <ShareMenu {...passed} />
    </div>
  );
}

/** At the foot of a phone's screen: track it, and read it here or on the official page or, for a set of rules, pass it on. */
export function PhoneActions({ label, onText, id, olderId, track, original, ...passed }: Shared & { label: string; onText?: () => void }) {
  return (
    <PhoneActionBar label={label} className="grid-cols-2 gap-1.5 p-1.5">
      <KeepButton type="policy" id={id} olderId={olderId} label={track} />
      {onText ? (
        <TextButton onText={onText} className="text-ink" />
      ) : original ? (
        <OriginalButton href={original} className="text-ink" />
      ) : (
        <ShareButton {...passed} className={`${ACTION} text-ink`}>
          {(share) => (
            <>
              <Icon name="share" size={18} />
              {share}
            </>
          )}
        </ShareButton>
      )}
    </PhoneActionBar>
  );
}
