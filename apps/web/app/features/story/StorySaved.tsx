import { apiFetch } from "../../lib/http.ts";
import { useTr } from "../../i18n";
import { useEffect, useRef, useState } from "react";
import { Link } from "../../i18n/navigation";
import { V3Event } from "@amp/contracts/http/v3";
import { removeStar, useStarred } from "../../lib/local-state";
import { seeTracked, toggleTracked, useIsTracked } from "../../lib/tracking";
import { fullDateTime } from "../../lib/format";

/** Tracks the event from the step it stands at; opening the page of a tracked one is having looked at it up to there. */
export function StoryTrackButton({ id, step }: { id: string; step: string | undefined }) {
  const tr = useTr();
  const tracked = useIsTracked(id);
  const [error, setError] = useState<string | null>(null);
  // This page is not told when the site had each step: the clock stands in for that.
  useEffect(() => seeTracked(id, step ? { step } : {}), [id, step]);
  return (
    <span>
      <button
        type="button"
        aria-pressed={tracked}
        className="min-h-9 text-[13px] text-accent"
        onClick={() => {
          const result = toggleTracked(id, step ? { step } : {});
          setError(result.ok ? null : result.message);
        }}
      >
        {tracked ? tr("已在追踪") : tr("追踪这件事")}
      </button>
      {error && (
        <span role="alert" className="ml-2 text-[12px] text-hot">
          {tr.maybe(error)}
        </span>
      )}
    </span>
  );
}

type CurrentStory = { referenceId: string; id: string; title: string; summary: string | null };
type Reading = { scope: string; items: CurrentStory[]; missing: string[]; failed: string[]; busy: boolean };
/** How long a re-check may keep the previously confirmed list on screen before it is blanked. */
export const RECHECK_GRACE_MS = 2_000;
const empty = (scope: string, busy = false): Reading => ({ scope, items: [], missing: [], failed: [], busy });

/** Saved identity stays unchanged on merges; all display text comes from the current qualified API. */
export function StorySavedList() {
  const tr = useTr();
  const refs = useStarred().filter((ref) => ref.type === "story");
  const selected = refs.map((ref) => ref.id).join(",");
  const [reading, setReading] = useState<Reading>(() => empty(""));
  const [error, setError] = useState<string | null>(null);
  const retry = useRef<() => void>(() => {});
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const read = async () => {
      if (pending || controller.signal.aborted || document.visibilityState !== "visible") return;
      pending = true;
      const result = empty(selected);
      const ids = selected ? selected.split(",") : [];
      // A re-check keeps what the last one confirmed on screen while the answer is on its way (TASK-0619): the list
      // no longer blanks every minute. An answer slower than RECHECK_GRACE_MS blanks it as before, so unconfirmed
      // content never outlives the check by more than that. Saved events never checked yet show the “checking” line.
      setReading((prev) => {
        const known = new Set([...prev.items.map((item) => item.referenceId), ...prev.missing, ...prev.failed]);
        return { ...prev, scope: selected, busy: ids.some((id) => !known.has(id)) };
      });
      const grace = setTimeout(() => !controller.signal.aborted && setReading(empty(selected, true)), RECHECK_GRACE_MS);
      const apiBase = window.location.origin;
      let next = 0;
      const worker = async () => {
        while (!controller.signal.aborted) {
          const referenceId = ids[next++];
          if (!referenceId) return;
          try {
            // Fetch follows same-endpoint merge redirects; the canonical ID comes from the validated response.
            const response = await apiFetch("/api/v3/events/{id}", {
              params: { path: { id: referenceId } },
              cache: "no-store",
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
              baseUrl: apiBase,
            });
            if (response.status === 404 || response.status === 410) {
              result.missing.push(referenceId);
              continue;
            }
            if (!response.ok) throw new Error("event unavailable");
            const current = V3Event.parse(await response.json());
            result.items.push({ referenceId, id: current.id, title: current.title, summary: current.summary });
          } catch {
            if (!controller.signal.aborted) result.failed.push(referenceId);
          }
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(3, ids.length) }, worker));
        if (!controller.signal.aborted) setReading(result);
      } finally {
        clearTimeout(grace);
        pending = false;
      }
    };
    retry.current = () => {
      void read();
    };
    void read();
    const timer = setInterval(read, 60_000);
    window.addEventListener("focus", read);
    window.addEventListener("pageshow", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", read);
      window.removeEventListener("pageshow", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [selected]);
  if (!refs.length) return null;
  const state = reading.scope === "" ? empty(selected, true) : reading;
  const remove = (id: string) => {
    const result = removeStar(id, "story");
    setError(result.ok ? null : result.message);
  };
  return (
    <section aria-label={tr("事件收藏")} className="mt-7 border-t border-line pt-5">
      <h2 className="text-[18px] font-semibold">{tr("事件收藏")}</h2>
      {error && (
        <p role="alert" className="mt-2 text-[13px] text-hot">
          {tr.maybe(error)}
        </p>
      )}
      {state.busy && (
        <p role="status" className="mt-3 text-[13px] text-ink-3">
          {tr("正在核对事件收藏…")}
        </p>
      )}
      {state.failed.length > 0 && (
        <p role="alert" className="mt-3 text-[13px] text-ink-3">
          {tr("部分事件暂时无法确认，已停止显示旧内容。")}
          <button type="button" onClick={() => retry.current()} className="ml-2 text-accent">
            {tr("重试事件收藏")}
          </button>
        </p>
      )}
      <ul className="mt-3 divide-y divide-line">
        {refs.map((ref) => {
          const current = state.items.find((item) => item.referenceId === ref.id);
          return (
            <li key={ref.id} className="py-3">
              {current ? (
                <>
                  <Link to={`/story/${encodeURIComponent(current.id)}`} className="text-[14px] text-accent">
                    {current.title}
                  </Link>
                  {current.summary && <p className="mt-1 text-[13px] text-ink-3">{current.summary}</p>}
                  {current.id !== ref.id && <p className="mt-1 text-[12px] text-ink-4">{tr("此事件已合并，链接指向当前事件。")}</p>}
                </>
              ) : (
                !state.busy && (
                  <p className="text-[13px] text-ink-3">{state.missing.includes(ref.id) ? tr("此事件当前不可查看。") : tr("此事件暂时无法确认。")}</p>
                )
              )}
              <p className="mt-1 text-[12px] text-ink-4">
                {tr("收藏于")} {fullDateTime(ref.savedAt)}{" "}
                <button type="button" className="ml-3 text-accent" onClick={() => remove(ref.id)}>
                  {tr("移除事件收藏")}
                </button>
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
