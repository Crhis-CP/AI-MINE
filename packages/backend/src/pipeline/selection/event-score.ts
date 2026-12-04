// Event-level 精选 (TASK-0788), not wired online: decides an event from all its reports at once instead of each report
// on its own, so an event no longer misses 精选 because each of its reports fell just short of its source tier's line.
// One line for every event, whatever its sources' tiers; tiers only choose the representative report. Pure: the replay
// (scripts/event-selection-replay.ts) feeds it stored scores and holds its decisions against the current ones and
// against the labels Claude and Codex agreed on (docs/05-quality/selection-handbook.md).

/** One report of an event, as stored: its mean score (one or two calls), who published it, and when it was first public. */
export interface EventReport {
  articleId: string;
  /**
   * The independent publisher (participantIdentity in packages/backend/src/sources/participants.ts): several feeds of
   * one organisation are one participant, so they count once for top-two and for coverage.
   */
  participant: string;
  /** The stored mean score; null when the report was never scored for 精选 (refused, excluded tier, not yet scored). */
  score: number | null;
  firstPublicAt: Date | null;
}

/** How a report score is drawn from an event's reports. */
export type Aggregate = "best" | "top-two";

export interface EventRule {
  /** best: the event's strongest report. top-two: the mean of its two strongest reports from different participants. */
  aggregate: Aggregate;
  /** One line for every event. */
  threshold: number;
  /** Added when enough independent sources reported the event within the window below. */
  bonus: number;
  /** How many different participants make coverage evidence. */
  bonusSources: number;
  /** Within how many hours of the first such report. */
  bonusWindowHours: number;
  /** Only reports scored at least this much count as coverage (noise and capped routine items do not). */
  bonusFloor: number;
}

/**
 * The starting point the replay is centred on, not a decision: the line and the bonus are set from the labels, and
 * only after a shadow run does anything change online (docs/runbooks/event-selection-replay.md).
 */
export const EVENT_RULE_START: EventRule = { aggregate: "best", threshold: 62, bonus: 2, bonusSources: 3, bonusWindowHours: 48, bonusFloor: 45 };

export interface EventScore {
  /** The aggregate, one decimal, before the bonus; null when no report has a score. */
  base: number | null;
  /** Different participants that reported it, scored at least bonusFloor, within the window of the first. */
  sources: number;
  bonus: number;
  /** base + bonus; null when unscored. */
  score: number | null;
  selected: boolean;
}

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

/** Each participant's strongest scored report, strongest first; ties by article id, so row order never matters. */
function bestByParticipant(reports: readonly EventReport[]): EventReport[] {
  const best = new Map<string, EventReport>();
  for (const r of reports) {
    if (r.score === null || !Number.isFinite(r.score)) continue;
    const held = best.get(r.participant);
    if (!held || r.score > held.score! || (r.score === held.score && r.articleId < held.articleId)) best.set(r.participant, r);
  }
  return [...best.values()].sort((a, b) => b.score! - a.score! || (a.articleId < b.articleId ? -1 : a.articleId > b.articleId ? 1 : 0));
}

/** Different participants with a report at or above the floor first shown within the window of the earliest such report. */
export function coverage(reports: readonly EventReport[], rule: Pick<EventRule, "bonusFloor" | "bonusWindowHours">): number {
  const strong = reports.filter((r) => r.score !== null && r.score >= rule.bonusFloor && r.firstPublicAt !== null);
  if (!strong.length) return 0;
  const first = Math.min(...strong.map((r) => r.firstPublicAt!.getTime()));
  const end = first + rule.bonusWindowHours * 3_600_000;
  return new Set(strong.filter((r) => r.firstPublicAt!.getTime() <= end).map((r) => r.participant)).size;
}

export function eventScore(reports: readonly EventReport[], rule: EventRule): EventScore {
  const ranked = bestByParticipant(reports);
  const sources = coverage(reports, rule);
  if (!ranked.length) return { base: null, sources, bonus: 0, score: null, selected: false };
  const top = ranked.slice(0, rule.aggregate === "top-two" ? 2 : 1).map((r) => r.score!);
  const base = oneDecimal(top.reduce((sum, s) => sum + s, 0) / top.length);
  const bonus = sources >= rule.bonusSources ? rule.bonus : 0;
  const score = oneDecimal(base + bonus);
  return { base, sources, bonus, score, selected: score >= rule.threshold };
}
