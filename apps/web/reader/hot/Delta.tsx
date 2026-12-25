import type { HotEntryView } from "@amp/contracts/site";
import { useTr } from "../i18n/index.ts";

/** Change against six hours before the ranking, net of time's own decay (TASK-0931): up in the hot tone, cooling and steady quiet, new stories marked new, none while sources are behind. */
export function Delta({ trend, pct, className = "" }: { trend: HotEntryView["trend"]; pct: number | null; className?: string }) {
  const tr = useTr();
  const base = `inline-flex h-[22px] shrink-0 items-center gap-0.5 rounded-full px-2 text-[11.5px] font-medium tabular-nums ${className}`;
  if (trend === "unknown")
    return (
      <span className={`${base} bg-bg-sunk text-ink-4 dark:bg-bg-muted/60`} title={tr("部分信源的采集暂时落后，先不和 6 小时前比较")}>
        {tr("暂不比较")}
      </span>
    );
  if (trend === "new" || pct === null) return <span className={`${base} bg-accent-soft text-accent`}>{tr("新上榜")}</span>;
  if (trend === "flat")
    return (
      <span className={`${base} bg-bg-sunk text-ink-4 dark:bg-bg-muted/60`} title={tr("6 小时内没有新的报道")}>
        {tr("持平")}
      </span>
    );
  // Down means cooling: nobody has taken the story up for a day (TASK-0931). Time alone no longer reads as a fall, so
  // there is no percentage to show for it.
  if (trend === "down")
    return (
      <span className={`${base} bg-bg-sunk text-ink-4 dark:bg-bg-muted/60`} title={tr("24 小时没有新的报道")}>
        {tr("降温")}
      </span>
    );
  return (
    <span className={`${base} bg-hot-soft text-hot`} title={tr("扣除时间自然衰减后，较 6 小时前")}>
      ↑ {Math.abs(Math.round(pct))}%
    </span>
  );
}
