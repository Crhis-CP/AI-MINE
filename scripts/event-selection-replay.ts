// Read-only replay of event-level 精选 (TASK-0788): decides every event first shown in the last N days from all its
// reports at once (packages/backend/src/pipeline/selection/event-score.ts), over a grid of rules, and holds each rule
// against what the system picked and, when the private evaluation repository is given, against the labels Claude and
// Codex agreed on. It writes no row, calls no model, and reads one read-only REPEATABLE READ snapshot.
// Runbook: docs/runbooks/event-selection-replay.md.
//   docker compose exec -T api node scripts/event-selection-replay.ts [--days 14] [--labels <eval repo>] [--out <dir>] [--cases]
// --cases also writes the blind judging set of the events the rules disagree on (drawCases), for both judges.
// Prints counts only. The events a rule decides differently (public titles, unpublished ones too) go to
// <out>/event-selection-replay-<time>-<random>/report.{md,json} (0700 directory, 0600 files): internal material for the private evaluation repository.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { closeDb, initializeDb, type Sql, sql, type Tx } from "@amp/backend/db";
import { readSnapshot } from "./read-snapshot.ts";
import { browseFloorCondition, listedCondition } from "../packages/backend/src/publication/items.ts";
import { participantIdentity } from "../packages/backend/src/sources/participants.ts";
import { type Aggregate, EVENT_RULE_START, type EventReport, type EventRule, eventScore } from "../packages/backend/src/pipeline/selection/event-score.ts";

export interface ReplayReport extends EventReport {
  title: string;
  source: string;
  tier: string;
  /** What the judges read besides the title, as in the weekly sample: the summary, else the source's own excerpt. */
  excerpt: string | null;
  url: string;
}
export interface ReplayEvent {
  /** `story-<id>`, or `article-<id>` for a report in no story: the same ids the weekly samples use. */
  id: string;
  /** The system picked a report of it before the snapshot. */
  current: boolean;
  reports: ReplayReport[];
}

/**
 * Every event whose first report was first shown in [since, until), and whether the system picked it before `until`:
 * both read from every report of the event, including ones withdrawn since. The reports scored are only those readers
 * can browse at `until` (the readers' own conditions, as in the weekly sample), so a withdrawn or no longer eligible
 * report neither scores the event nor counts as coverage, and the replay decides on the same material the judges see.
 * Events with a report from before first public times were recorded are left out and counted, as in the weekly sample.
 */
export async function readEvents(db: Sql, since: Date, until: Date): Promise<{ events: ReplayEvent[]; unobserved: number }> {
  return readSnapshot(db, async (tx: Tx) => {
    const touched = await tx<{ story_id: string | null; article_id: string }[]>`
      SELECT DISTINCT p.story_id::text, p.article_id FROM publications p WHERE p.first_public_at >= ${since} AND p.first_public_at < ${until}`;
    const stories = [...new Set(touched.filter((t) => t.story_id !== null).map((t) => t.story_id!))];
    const lone = touched.filter((t) => t.story_id === null).map((t) => t.article_id);
    type Row = {
      event: string;
      article_id: string;
      source_id: string;
      owner_entity_id: string | null;
      source: string;
      tier: string;
      title: string;
      excerpt: string | null;
      url: string;
      score: string | null;
      first_public_at: Date | null;
      first_selected_at: Date | null;
      observed: boolean;
      visible: boolean;
    };
    const rows: Row[] = await tx<Row[]>`
      SELECT coalesce('story-' || p.story_id::text, 'article-' || p.article_id) AS event, p.article_id, p.source_id, s.owner_entity_id, s.name AS source, s.tier,
        coalesce(p.original_title, p.title) AS title, coalesce(p.summary, p.source_excerpt) AS excerpt, p.url, p.score::text AS score, p.first_public_at, p.first_selected_at,
        p.first_publication_observed AS observed,
        coalesce(${listedCondition(until)} AND p.eligible ${browseFloorCondition(true)} AND p.first_public_at < ${until}, false) AS visible
      FROM publications p JOIN sources s ON s.id = p.source_id
      WHERE p.story_id = ANY(${stories}::bigint[]) OR (p.story_id IS NULL AND p.article_id = ANY(${lone}::text[]))`;
    const groups = new Map<string, Row[]>();
    for (const r of rows) groups.set(r.event, [...(groups.get(r.event) ?? []), r]);
    const events: ReplayEvent[] = [];
    let unobserved = 0;
    for (const [id, group] of groups) {
      if (group.some((r) => !r.observed)) {
        unobserved += 1;
        continue;
      }
      const shown = group.map((r) => r.first_public_at?.getTime()).filter((t): t is number => t !== undefined);
      const first = shown.length ? Math.min(...shown) : null;
      if (first === null || first < since.getTime() || first >= until.getTime()) continue;
      const reports = group
        .filter((r) => r.visible)
        .map((r) => ({
          articleId: r.article_id,
          participant: participantIdentity({ id: r.source_id, owner_entity_id: r.owner_entity_id }),
          source: r.source,
          tier: r.tier,
          title: r.title,
          excerpt: r.excerpt,
          url: r.url,
          score: r.score === null ? null : Number(r.score),
          firstPublicAt: r.first_public_at,
        }))
        .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || (a.articleId < b.articleId ? -1 : 1));
      const current = group.some((r) => r.first_selected_at !== null && r.first_selected_at < until);
      // Nothing readers can see is nothing to judge; an event nobody scored and nobody picked has nothing to decide. A
      // pick whose scored reports are all gone stays: the system picked it, and the rule (with nothing to score) does not.
      if (!reports.length || (!current && !reports.some((r) => r.score !== null))) continue;
      events.push({ id, current, reports });
    }
    return { events: events.sort((a, b) => (a.id < b.id ? -1 : 1)), unobserved };
  });
}

/** Weekly sample directories, `2026W49`. */
const WEEK = /^\d{4}W\d{2}$/;
/**
 * Judging sets drawn from a replay (drawCases), one directory per run, `R20261206`: cases in rule-samples/<set>/,
 * answers in rule-judgements/<set>/, apart from samples/ and judgements/ so the weekly error counts never take them in.
 */
export const RULE_SAMPLES = "rule-samples";
export const RULE_JUDGEMENTS = "rule-judgements";
const RULE_SET = /^R\d{8}$/;

/** A label as it was given: the agreed answer, the week's end, and the reports the judges were shown. */
export interface Label {
  answer: boolean;
  windowEnd: Date;
  articles: string[];
}

/**
 * The 精选 labels in the private evaluation repository: for each case both Claude and Codex judged (each judge's last
 * line for the case), the answer when the two agree, by event id, with the material it was given on. Cases come from
 * the weekly E3 and E4 samples and from the judging sets drawn from a replay (rule-samples/). An event answered both
 * ways is left out; answered the same way twice, the label on the later material stands. Cases the two did not agree
 * on are not labels.
 */
export function readLabels(root: string): Map<string, Label> {
  const dirs = (dir: string, name: RegExp) =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((d) => name.test(d))
          .sort()
      : [];
  const lines = (file: string) =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
  // Each set of cases and where its two judges' answers are: the weekly E3 and E4 samples, then the judging sets drawn
  // from a replay (rule-samples/, see drawCases), whose answers sit apart so the weekly error counts never take them in.
  const sets = [
    ...dirs(path.join(root, "samples"), WEEK).flatMap((week) =>
      ["E3", "E4"].map((metric) => ({
        cases: path.join(root, "samples", week, `${metric}.jsonl`),
        judged: (judge: string) => path.join(root, "judgements", week, `${metric}.${judge}.jsonl`),
      })),
    ),
    ...dirs(path.join(root, RULE_SAMPLES), RULE_SET).map((set) => ({
      cases: path.join(root, RULE_SAMPLES, set, "cases.jsonl"),
      judged: (judge: string) => path.join(root, RULE_JUDGEMENTS, set, `cases.${judge}.jsonl`),
    })),
  ];
  const agreed: (Label & { id: string })[] = [];
  for (const set of sets) {
    const cases = new Map(lines(set.cases).map((c) => [String(c.case), c]));
    const answers = (judge: string) => {
      const last = new Map<string, boolean>();
      for (const j of lines(set.judged(judge))) {
        if (typeof j.answer === "boolean") last.set(String(j.case), j.answer);
      }
      return last;
    };
    const claude = answers("claude");
    const codex = answers("codex");
    for (const [c, answer] of claude) {
      const sample = cases.get(c);
      if (sample === undefined || codex.get(c) !== answer) continue;
      const articles = Array.isArray(sample.articles) ? sample.articles.map((a) => String((a as Record<string, unknown>).article_id)) : [];
      agreed.push({ id: String(sample.id), answer, windowEnd: new Date(String(sample.window_end)), articles });
    }
  }
  // The latest material speaks for an event; an event answered both ways is no label at all.
  const labels = new Map<string, Label>();
  const conflicting = new Set<string>();
  for (const { id, ...label } of agreed.sort((a, b) => (a.windowEnd.getTime() || 0) - (b.windowEnd.getTime() || 0))) {
    if (labels.has(id) && labels.get(id)!.answer !== label.answer) conflicting.add(id);
    labels.set(id, label);
  }
  for (const id of conflicting) labels.delete(id);
  return labels;
}

/**
 * A label still speaks for the event only if its material has not changed since: no report the judges were shown has
 * gone, and none readers can see now came after the labelled week ended. Otherwise the event is counted apart, never
 * as an error or a hit of any rule.
 */
export function labelHolds(label: Label, e: ReplayEvent): boolean {
  const shown = new Set(e.reports.map((r) => r.articleId));
  if (Number.isNaN(label.windowEnd.getTime())) return false;
  return label.articles.every((a) => shown.has(a)) && e.reports.every((r) => r.firstPublicAt !== null && r.firstPublicAt < label.windowEnd);
}

export interface Tally {
  selected: number;
  /** Picked by the rule and by the system. */
  both: number;
  ruleOnly: number;
  systemOnly: number;
  /** On the labelled events among these: how many, picked against a "no", missed against a "yes". */
  labelled: number;
  falseSelect: number;
  miss: number;
}

export function tally(events: readonly ReplayEvent[], decide: (e: ReplayEvent) => boolean, labels: ReadonlyMap<string, boolean>): Tally {
  const t: Tally = { selected: 0, both: 0, ruleOnly: 0, systemOnly: 0, labelled: 0, falseSelect: 0, miss: 0 };
  for (const e of events) {
    const picked = decide(e);
    if (picked) t.selected += 1;
    if (picked && e.current) t.both += 1;
    else if (picked) t.ruleOnly += 1;
    else if (e.current) t.systemOnly += 1;
    const label = labels.get(e.id);
    if (label === undefined) continue;
    t.labelled += 1;
    if (picked && !label) t.falseSelect += 1;
    if (!picked && label) t.miss += 1;
  }
  return t;
}

export const GRID = {
  aggregates: ["best", "top-two"] as Aggregate[],
  thresholds: Array.from({ length: 15 }, (_, i) => 56 + i),
  bonuses: [0, 2, 4],
};

export interface Replay {
  generatedAt: string;
  windowDays: number;
  events: number;
  unobserved: number;
  labels: number;
  /** Labelled events whose material changed since they were judged: left out of every rule's errors. */
  labelsChanged: number;
  system: Tally;
  grid: (Pick<EventRule, "aggregate" | "threshold" | "bonus"> & Tally)[];
  /** The rule the report lists event by event (EVENT_RULE_START unless overridden). */
  focus: EventRule;
  /** Events the focus rule decides differently from the system, strongest first. */
  flips: { id: string; current: boolean; rule: boolean; score: number | null; sources: number; label: boolean | null; reports: ReplayReport[] }[];
}

export function replay(
  events: readonly ReplayEvent[],
  labelled: ReadonlyMap<string, Label>,
  focus: EventRule,
  meta: { generatedAt: string; windowDays: number; unobserved: number },
): Replay {
  const labels = new Map<string, boolean>();
  let labelsChanged = 0;
  for (const e of events) {
    const label = labelled.get(e.id);
    if (!label) continue;
    if (labelHolds(label, e)) labels.set(e.id, label.answer);
    else labelsChanged += 1;
  }
  const grid = GRID.aggregates.flatMap((aggregate) =>
    GRID.thresholds.flatMap((threshold) =>
      GRID.bonuses.map((bonus) => {
        const rule = { ...focus, aggregate, threshold, bonus };
        return { aggregate, threshold, bonus, ...tally(events, (e) => eventScore(e.reports, rule).selected, labels) };
      }),
    ),
  );
  const flips = events
    .map((e) => ({ e, s: eventScore(e.reports, focus) }))
    .filter(({ e, s }) => s.selected !== e.current)
    .sort((a, b) => (b.s.score ?? -1) - (a.s.score ?? -1) || (a.e.id < b.e.id ? -1 : 1))
    .map(({ e, s }) => ({
      id: e.id,
      current: e.current,
      rule: s.selected,
      score: s.score,
      sources: s.sources,
      label: labels.get(e.id) ?? null,
      reports: e.reports.slice(0, 5),
    }));
  return {
    ...meta,
    events: events.length,
    labels: labels.size,
    labelsChanged,
    system: tally(events, (e) => e.current, labels),
    grid,
    focus,
    flips,
  };
}

/** The rules a judging set has to tell apart: both aggregates, every bonus, the lines from the current lowest to highest. */
export const BAND = { thresholds: [62, 63, 64, 65, 66] };
/** Unanimous events drawn as controls, per side: enough to see whether "everyone agrees" still hides errors. */
export const CONTROLS = 15;
/** At most this many contested events in one set; past it the set draws them by hash and says so. */
export const MAX_CONTESTED = 200;
/**
 * Unanimous non-picks are drawn only from events this strong, where a miss would matter. A judging set meant to find
 * misses no line catches (an event of a must-pick category scored low) draws more of them from lower down
 * (--controls, --control-floor).
 */
export const CONTROL_FLOOR = 55;

export type CaseStratum = "contested" | "agreed-picked" | "agreed-left";

/**
 * One case of a judging set: an event as the judges see it, with nothing of what the system or any rule decided, not
 * even its stratum (a control's stratum is the answer everyone gave).
 */
export interface RuleCase {
  case: string;
  id: string;
  articles: { article_id: string; source: string; title: string; excerpt: string | null; url: string }[];
  window_end: string;
  snapshot_at: string;
}

/**
 * The judging set of a replay: every event the system and the rules in BAND do not all decide alike, and CONTROLS
 * events on each side they all agree on, drawn by a hash of the set and the event so a run is repeatable. Cases are
 * shuffled the same way and carry no score, system answer or rule decision, so the judges answer blind; their agreed
 * answers become labels for choosing the rule (readLabels), never weekly error counts.
 */
/** Kept apart from the cases, for the replay's own files only: which stratum each case came from, and how large it was. */
export interface CaseKey {
  case: string;
  stratum: CaseStratum;
  population: number;
}

export function drawCases(
  events: readonly ReplayEvent[],
  set: string,
  at: Date,
  base: EventRule = EVENT_RULE_START,
  drawnBefore: ReadonlySet<string> = new Set(),
  controls: { perSide: number; floor: number } = { perSide: CONTROLS, floor: CONTROL_FLOOR },
): { cases: RuleCase[]; key: CaseKey[] } {
  const rules = GRID.aggregates.flatMap((aggregate) =>
    BAND.thresholds.flatMap((threshold) => GRID.bonuses.map((bonus) => ({ ...base, aggregate, threshold, bonus }))),
  );
  const key = (id: string) => createHash("sha256").update(`${set}:${id}`).digest("hex");
  const byKey = (a: ReplayEvent, b: ReplayEvent) => (key(a.id) < key(b.id) ? -1 : 1);
  const strata: Record<CaseStratum, ReplayEvent[]> = { contested: [], "agreed-picked": [], "agreed-left": [] };
  for (const e of events) {
    // An event already in an earlier set is judged there (or being judged): never twice.
    if (drawnBefore.has(e.id)) continue;
    const decisions = new Set([e.current, ...rules.map((r) => eventScore(e.reports, r).selected)]);
    if (decisions.size > 1) strata.contested.push(e);
    else if (e.current) strata["agreed-picked"].push(e);
    else if ((eventScore(e.reports, { ...base, aggregate: "best", bonus: 0 }).base ?? 0) >= controls.floor) strata["agreed-left"].push(e);
  }
  const take = { contested: MAX_CONTESTED, "agreed-picked": controls.perSide, "agreed-left": controls.perSide };
  const drawn = (Object.keys(strata) as CaseStratum[]).flatMap((stratum) =>
    [...strata[stratum]]
      .sort(byKey)
      .slice(0, take[stratum])
      .map((e) => ({ e, stratum, population: strata[stratum].length })),
  );
  const ordered = drawn.sort((a, b) => byKey(a.e, b.e)).map((d, i) => ({ ...d, case: `${set}-${String(i + 1).padStart(4, "0")}` }));
  return {
    key: ordered.map(({ case: c, stratum, population }) => ({ case: c, stratum, population })),
    cases: ordered.map(({ e, case: c }) => ({
      case: c,
      id: e.id,
      articles: e.reports.slice(0, 5).map((r) => ({ article_id: r.articleId, source: r.source, title: r.title, excerpt: r.excerpt, url: r.url })),
      window_end: at.toISOString(),
      snapshot_at: at.toISOString(),
    })),
  };
}

/** Every event already drawn into a judging set of the evaluation repository, judged or not. */
export function drawnEvents(root: string): Set<string> {
  const dir = path.join(root, RULE_SAMPLES);
  const ids = new Set<string>();
  if (!existsSync(dir)) return ids;
  for (const set of readdirSync(dir).filter((d) => RULE_SET.test(d))) {
    const file = path.join(dir, set, "cases.jsonl");
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) if (line.trim()) ids.add(String((JSON.parse(line) as { id: unknown }).id));
  }
  return ids;
}

/** Counts only, for the public board. */
export function caseLines(cases: readonly CaseKey[]): string[] {
  const n = (stratum: CaseStratum) => cases.filter((c) => c.stratum === stratum);
  const of = (stratum: CaseStratum) => `${n(stratum).length}/${n(stratum)[0]?.population ?? 0}`;
  return [`  判定集 ${cases.length} 件：规则之间或与现行判得不一样 ${of("contested")}，都选的抽 ${of("agreed-picked")}，都不选的抽 ${of("agreed-left")}`];
}

const ruleName = (r: Pick<EventRule, "aggregate" | "threshold" | "bonus">) =>
  `${r.aggregate === "best" ? "最高分" : "前两篇均分"}、线 ${r.threshold}、多源加 ${r.bonus}`;
const errors = (t: Tally) => (t.labelled ? `；已标注 ${t.labelled} 件中错选 ${t.falseSelect}、漏选 ${t.miss}` : "");

/** Counts only: what may go on the public board. */
export function summaryLines(r: Replay): string[] {
  const focus = r.grid.find((g) => g.aggregate === r.focus.aggregate && g.threshold === r.focus.threshold && g.bonus === r.focus.bonus);
  return [
    `按事件定精选回放（只读快照：是，生成于 ${r.generatedAt}，近 ${r.windowDays} 天）`,
    `  事件 ${r.events} 件${r.unobserved ? `（另有含旧稿、不回放的 ${r.unobserved} 件）` : ""}；有标注 ${r.labels} 件${r.labelsChanged ? `（另有 ${r.labelsChanged} 件判过之后报道有变，不计）` : ""}`,
    `  现行：精选 ${r.system.selected} 件${errors(r.system)}`,
    ...(focus
      ? [`  ${ruleName(focus)}：精选 ${focus.selected} 件，与现行相同 ${focus.both}，新增 ${focus.ruleOnly}，去掉 ${focus.systemOnly}${errors(focus)}`]
      : []),
  ];
}

const cell = (text: string | number | null) => String(text ?? "—").replace(/[|\n\r]/g, " ");

/** Internal: titles of events never picked, some never published. */
export function renderReport(r: Replay): string {
  return [
    "# 按事件定精选回放",
    "",
    "内部材料：含未入选、未发布的标题，只放私有评测仓库，不贴公开看板。",
    "",
    ...summaryLines(r).map((l) => l.trim()),
    "",
    "## 各规则",
    "",
    "| 规则 | 精选 | 与现行相同 | 新增 | 去掉 | 已标注 | 错选 | 漏选 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    `| 现行 | ${r.system.selected} | — | — | — | ${r.system.labelled} | ${r.system.falseSelect} | ${r.system.miss} |`,
    ...r.grid.map((g) => `| ${ruleName(g)} | ${g.selected} | ${g.both} | ${g.ruleOnly} | ${g.systemOnly} | ${g.labelled} | ${g.falseSelect} | ${g.miss} |`),
    "",
    `## ${ruleName(r.focus)}与现行不同的事件`,
    "",
    "| 事件 | 现行 | 新规则 | 事件分 | 多源 | 标注 | 报道（分数 · 信源 · 标题） |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...r.flips.map(
      (f) =>
        `| ${cell(f.id)} | ${f.current ? "选" : "不选"} | ${f.rule ? "选" : "不选"} | ${cell(f.score)} | ${f.sources} | ${f.label === null ? "—" : f.label ? "该选" : "不该选"} | ` +
        `${f.reports.map((p) => cell(`${p.score ?? "—"} · ${p.source} · ${p.title}`)).join("<br>")} |`,
    ),
    "",
  ].join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      days: { type: "string", default: "14" },
      labels: { type: "string" },
      out: { type: "string" },
      aggregate: { type: "string", default: EVENT_RULE_START.aggregate },
      threshold: { type: "string", default: String(EVENT_RULE_START.threshold) },
      bonus: { type: "string", default: String(EVENT_RULE_START.bonus) },
      cases: { type: "boolean", default: false },
      controls: { type: "string", default: String(CONTROLS) },
      "control-floor": { type: "string", default: String(CONTROL_FLOOR) },
    },
  });
  const days = Number(values.days);
  const controls = { perSide: Number(values.controls), floor: Number(values["control-floor"]) };
  const focus: EventRule = { ...EVENT_RULE_START, aggregate: values.aggregate as Aggregate, threshold: Number(values.threshold), bonus: Number(values.bonus) };
  if (
    !Number.isInteger(days) ||
    days < 1 ||
    days > 45 ||
    !GRID.aggregates.includes(focus.aggregate) ||
    !Number.isFinite(focus.threshold) ||
    !Number.isFinite(focus.bonus) ||
    !Number.isInteger(controls.perSide) ||
    controls.perSide < 0 ||
    controls.perSide > 200 ||
    !Number.isFinite(controls.floor)
  ) {
    console.error(
      "usage: event-selection-replay.ts [--days 1..45] [--labels <eval repo>] [--out <dir>] [--aggregate best|top-two] [--threshold n] [--bonus n] [--cases [--controls 0..200] [--control-floor n]]; nothing read",
    );
    process.exit(2);
  }
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  const labels = values.labels ? readLabels(path.resolve(values.labels)) : new Map<string, Label>();
  await initializeDb("api");
  try {
    const { events, unobserved } = await readEvents(sql, since, until);
    const report = replay(events, labels, focus, { generatedAt: until.toISOString(), windowDays: days, unobserved });
    // A private directory of its own (0700, never reused) and owner-only files: the report carries unpublished titles.
    const out = path.resolve(values.out ?? tmpdir());
    mkdirSync(out, { recursive: true });
    const dir = mkdtempSync(path.join(out, `event-selection-replay-${until.toISOString().replace(/[:.]/g, "-")}-`));
    writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 2), { mode: 0o600, flag: "wx" });
    writeFileSync(path.join(dir, "report.md"), renderReport(report), { mode: 0o600, flag: "wx" });
    const lines = [...summaryLines(report), `报告：${dir}/report.{md,json}（内部材料，只放私有评测仓库 replays/）`];
    if (values.cases) {
      // Named by the Beijing date of the run: the set's directory in rule-samples/ and rule-judgements/.
      const set = `R${new Date(until.getTime() + 8 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, "")}`;
      const drawnBefore = values.labels ? drawnEvents(path.resolve(values.labels)) : new Set<string>();
      const { cases, key } = drawCases(events, set, until, EVENT_RULE_START, drawnBefore, controls);
      // The judges get cases.jsonl only; the strata stay with the replay's own report (replays/), never beside the cases.
      writeFileSync(path.join(dir, "cases.jsonl"), cases.map((c) => `${JSON.stringify(c)}\n`).join(""), { mode: 0o600, flag: "wx" });
      writeFileSync(path.join(dir, "cases-key.json"), JSON.stringify(key, null, 2), { mode: 0o600, flag: "wx" });
      lines.push(
        ...caseLines(key),
        `判定集：${dir}/cases.jsonl → 私有评测仓库 ${RULE_SAMPLES}/${set}/cases.jsonl；分层 cases-key.json 留在 replays/，判完再看`,
      );
    }
    console.log(lines.join("\n"));
  } finally {
    await closeDb();
  }
}

if (import.meta.main) await main();
