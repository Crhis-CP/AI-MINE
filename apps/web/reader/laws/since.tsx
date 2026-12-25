// What is new in a tracked document or set of rules since the reader last looked at it (TASK-1071). Its page asks for the
// steps once, in the browser and only where it is tracked; what the reader finds there they have seen from then on.
import { useEffect, useRef } from "react";
import { noteMoved, placeIn, seeTracked } from "../../app/lib/tracking.ts";
import { placeOf, progressSince } from "../../app/lib/tracking-progress.ts";
import { IntentLink } from "../parts/link.tsx";
import { Collapse } from "../parts/motion.tsx";
import { useEntryState } from "../lib/entry-state.ts";
import type { Shared } from "./actions.tsx";
import { lawPath } from "./address.ts";
import { hold } from "../lib/held.ts";
import { useLawView } from "./view.tsx";

interface NewStep {
  id: string;
  day: string;
  title: string;
  /** The other document that brought it. */
  document: string | null;
  /** It is of a day before the step they knew: this site had it only later. */
  late: boolean;
}
const NOTHING: NewStep[] = [];

function useNewSteps({ id, olderId }: Pick<Shared, "id" | "olderId">): NewStep[] {
  const [steps, setSteps] = useEntryState("since-last", NOTHING);
  const keep = useRef(setSteps);
  keep.current = setSteps;
  useEffect(() => {
    if (olderId) noteMoved(olderId, id);
    const place = placeIn(id);
    if (!place) return;
    const leaving = new AbortController();
    const read = async () => {
      const { readLaws } = await import("../../app/lib/tracking-check.ts");
      const { found } = await readLaws([id], AbortSignal.any([leaving.signal, AbortSignal.timeout(15_000)]));
      const law = found.get(id);
      if (!law || leaving.signal.aborted) return;
      const { steps: fresh, before } = progressSince(law, place);
      const stood = before ? law.developments.indexOf(before) : Number.POSITIVE_INFINITY;
      if (fresh.length)
        keep.current(
          fresh.map((step) => ({
            id: step.fact_id,
            day: step.day,
            title: hold(step.title),
            document: step.document,
            late: law.developments.indexOf(step) > stood,
          })),
        );
      seeTracked(id, placeOf(law.developments));
    };
    // Not read: it stays unseen, and the tracking page goes on saying so.
    void read().catch(() => {});
    return () => leaving.abort();
  }, [id, olderId]);
  return steps;
}

/** Under the heading; nothing at all where nothing is new, or it is not tracked. */
export function SinceLast({ className = "", ...asked }: Pick<Shared, "id" | "olderId"> & { className?: string }) {
  const { words, day, to, contentLang } = useLawView();
  const steps = useNewSteps(asked);
  return (
    <Collapse open={steps.length > 0} className={className}>
      <section aria-labelledby="law-since" data-since-last={steps.length} className="rounded-panel bg-accent-softer px-[18px] py-4 lg:px-7 lg:py-5">
        <h2 id="law-since" className="text-[17px] font-semibold leading-6 text-ink">
          {words.sinceLast}
        </h2>
        <ol className="mt-2.5 grid gap-2.5">
          {steps.map((step) => (
            <li key={step.id} className="relative grid gap-x-5 text-[15px] leading-[22px] lg:grid-cols-[max-content_minmax(0,1fr)]">
              <span className="num text-ink-3">
                {day(step.day)}
                {step.late && ` · ${words.added}`}
              </span>
              {step.document ? (
                // The day above it on a phone is part of what a finger can press.
                <IntentLink to={to(lawPath(step.document))} lang={contentLang} className="text-accent after:absolute after:inset-0 hover:text-accent-ink">
                  {step.title}
                </IntentLink>
              ) : (
                <span lang={contentLang} className="text-ink">
                  {step.title}
                </span>
              )}
            </li>
          ))}
        </ol>
      </section>
    </Collapse>
  );
}
