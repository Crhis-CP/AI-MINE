// Read-only replay of event-level 精选 (TASK-0788): decides every event first shown in the last N days from all its
// reports at once (packages/backend/src/pipeline/selection/event-score.ts), over a grid of rules, and holds each rule
// against what the system picked and, when the private evaluation repository is given, against the labels Claude and
// Codex agreed on. It writes no row, calls no model, and reads one read-only REPEATABLE READ snapshot.
// Runbook: docs/runbooks/event-selection-replay.md.
//   docker compose exec -T api node scripts/event-selection-replay.ts [--days 14] [--labels <eval repo>] [--out <dir>]
// Prints counts only. The events a rule decides differently (public titles, unpublished ones too) go to
// <out>/event-selection-replay-<time>-<random>/report.{md,json} (0700 directory, 0600 files): internal material for the private evaluation repository.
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
      score: string | null;
      first_public_at: Date | null;
      first_selected_at: Date | null;
      observed: boolean;
      visible: boolean;
    };
    const rows: Row[] = await tx<Row[]>`
      SELECT coalesce('story-' || p.story_id::text, 'article-' || p.article_id) AS event, p.article_id, p.source_id, s.owner_entity_id, s.name AS source, s.tier,
        coalesce(p.original_title, p.title) AS title, p.score::text AS score, p.first_public_at, p.first_selected_at,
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

/** A label as it was given: the agreed answer, the week's end, and the reports the judges were shown. */
export interface Label {
  answer: boolean;
  windowEnd: Date;
  articles: string[];
}

/**
 * The 精选 labels in the private evaluation repository: for each E3 and E4 case both Claude and Codex judged (each
 * judge's last line for the case), the answer when the two agree, by event id, with the material it was given on. An
 * event labelled both ways in different weeks is left out; labelled the same way twice, the later week's label stands.
 * Cases the two did not agree on are not labels.
 */
export function readLabels(root: string): Map<string, Label> {
  const samples = path.join(root, "samples");
  const weeks = existsSync(samples)
    ? readdirSync(samples)
        .filter((w) => /^\d{4}W\d{2}$/.test(w))
        .sort()
    : [];
  const lines = (file: string) =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
  const labels = new Map<string, Label>();
  const conflicting = new Set<string>();
  for (const week of weeks) {
    for (const metric of ["E3", "E4"]) {
      const cases = new Map(lines(path.join(samples, week, `${metric}.jsonl`)).map((c) => [String(c.case), c]));
      const answers = (judge: string) => {
        const last = new Map<string, boolean>();
        for (const j of lines(path.join(root, "judgements", week, `${metric}.${judge}.jsonl`))) {
          if (typeof j.answer === "boolean") last.set(String(j.case), j.answer);
        }
        return last;
      };
      const claude = answers("claude");
      const codex = answers("codex");
      for (const [c, answer] of claude) {
        const sample = cases.get(c);
        if (sample === undefined || codex.get(c) !== answer) continue;
        const id = String(sample.id);
        if (labels.has(id) && labels.get(id)!.answer !== answer) conflicting.add(id);
        const articles = Array.isArray(sample.articles) ? sample.articles.map((a) => String((a as Record<string, unknown>).article_id)) : [];
        labels.set(id, { answer, windowEnd: new Date(String(sample.window_end)), articles });
      }
    }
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
    },
  });
  const days = Number(values.days);
  const focus: EventRule = { ...EVENT_RULE_START, aggregate: values.aggregate as Aggregate, threshold: Number(values.threshold), bonus: Number(values.bonus) };
  if (
    !Number.isInteger(days) ||
    days < 1 ||
    days > 45 ||
    !GRID.aggregates.includes(focus.aggregate) ||
    !Number.isFinite(focus.threshold) ||
    !Number.isFinite(focus.bonus)
  ) {
    console.error(
      "usage: event-selection-replay.ts [--days 1..45] [--labels <eval repo>] [--out <dir>] [--aggregate best|top-two] [--threshold n] [--bonus n]; nothing read",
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
    console.log([...summaryLines(report), `报告：${dir}/report.{md,json}（内部材料，只放私有评测仓库 replays/）`].join("\n"));
  } finally {
    await closeDb();
  }
}

if (import.meta.main) await main();
