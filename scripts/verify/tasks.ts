// Stage `tasks` (tasks/_template.md): every task card has the required fields (id, lane, title, allowed_paths,
// verify, contracts.change) in the allowed shapes, and its lane exists in lanes.yaml. wbs, milestone, specs and
// base_sha are optional since TASK-0960 (every card carried the same placeholder values); when present they are
// checked for shape only. The index of cards is generated locally on demand and not committed (2026-11-06,
// TASK-0560: a committed index was the file parallel changes collided on most):
//   node scripts/verify/tasks.ts --write-index    → tasks/INDEX.md (git-ignored)
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { ROOT } from "./lib.ts";
import { parseCard } from "./path-guard.ts";

const STATUSES = ["specified", "implemented", "locally_verified", "integrated", "live_verified", "quality_accepted"];
const CONTRACT_CHANGES = ["none", "additive", "breaking"];

export interface Known {
  root?: string;
  lanes: Set<string>;
}

/** What the cards may refer to: lanes from lanes.yaml. */
export function known(root = ROOT): Known {
  const lanes = (parse(readFileSync(path.join(root, "lanes.yaml"), "utf8")) as { lanes: Record<string, unknown> }).lanes;
  return { root, lanes: new Set(Object.keys(lanes)) };
}

const isStringList = (v: unknown, min = 1) => Array.isArray(v) && v.length >= min && v.every((x) => typeof x === "string" && x.trim() !== "");

/** Problems with one card (`file` is its name, e.g. TASK-0002.md). */
export function checkCard(file: string, text: string, k: Known): string[] {
  let c: Record<string, unknown>;
  try {
    c = parseCard(text);
  } catch (e) {
    return [`${file}: ${(e as Error).message}`];
  }
  const p: string[] = [];
  const bad = (what: string) => p.push(`${file}: ${what}`);
  if (c.id !== file.replace(/\.md$/, "") || !/^TASK-\d{4}$/.test(String(c.id))) bad(`id must be TASK-nnnn and match the file name (got ${c.id})`);
  if (c.wbs !== undefined && (typeof c.wbs !== "string" || !/^T-\d{4}$/.test(c.wbs))) bad("wbs, when given, must be a work package T-nnnn");
  if (typeof c.lane !== "string" || !k.lanes.has(c.lane)) bad(`lane ${c.lane} is not in lanes.yaml`);
  if (typeof c.title !== "string" || !c.title.trim()) bad("title is missing");
  if (c.milestone !== undefined && (typeof c.milestone !== "string" || !/^M[0-5]$/.test(c.milestone))) bad("milestone, when given, must be M0–M5");
  if (c.specs !== undefined && !isStringList(c.specs)) bad("specs, when given, must be a list of IDs");
  if (!isStringList(c.allowed_paths)) bad("allowed_paths needs at least one path");
  if (!isStringList(c.verify)) bad("verify needs at least one acceptance command");
  const change = (c.contracts as { change?: unknown } | undefined)?.change;
  if (!CONTRACT_CHANGES.includes(String(change))) bad("contracts.change must be none, additive or breaking");
  if (c.base_sha !== undefined && (typeof c.base_sha !== "string" || !/^[0-9a-f]{40}$/.test(c.base_sha)))
    bad("base_sha, when given, must be a full 40-character commit");
  if (c.status !== undefined && !STATUSES.includes(String(c.status))) bad(`status must be one of ${STATUSES.join(", ")}`);
  const calls = (c.budget as { model_calls?: unknown } | undefined)?.model_calls;
  if (calls !== undefined && !(Number.isInteger(calls) && (calls as number) >= 0)) bad("budget.model_calls must be a whole number ≥ 0");
  if ("cny_limit" in c || "cny_limit" in ((c.budget as object) ?? {})) bad("cny_limit was removed (BR-COST-15): budgets count calls, not money");
  for (const key of [
    "depends_on",
    "blocks",
    "read_only_deps",
    "invariants_touched",
    "pitfalls_to_avoid",
    "scenarios",
    "pages",
    "owner_decision_needed",
    "evidence",
  ]) {
    if (c[key] !== undefined && !Array.isArray(c[key])) bad(`${key} must be a list`);
  }
  if (["live_verified", "quality_accepted"].includes(String(c.status))) {
    if (!isStringList(c.evidence)) bad("live or accepted status requires evidence references");
    else
      for (const ref of c.evidence as string[]) {
        if (ref.startsWith("https://")) {
          try {
            const url = new URL(ref);
            if (!url.hostname || url.username || url.password) throw new Error("invalid evidence URL");
          } catch {
            bad(`invalid evidence URL: ${ref}`);
          }
        } else {
          const root = path.resolve(k.root ?? ROOT);
          const file = path.resolve(root, ref.split("#")[0]);
          if (!file.startsWith(`${root}${path.sep}`) || !existsSync(file) || !statSync(file).isFile())
            bad(`evidence must reference a repository file or HTTPS URL: ${ref}`);
        }
      }
  }
  return p;
}

export function cardFiles(root = ROOT): string[] {
  return readdirSync(path.join(root, "tasks"))
    .filter((f) => /^TASK-.*\.md$/.test(f))
    .sort();
}

/** The stage: every card in tasks/. */
export function checkTasks(root = ROOT): { cards: number; problems: string[] } {
  const k = known(root);
  const files = cardFiles(root);
  const problems = files.flatMap((f) => checkCard(f, readFileSync(path.join(root, "tasks", f), "utf8"), k));
  return { cards: files.length, problems };
}

/** tasks/INDEX.md from the cards: by lane, then card number. */
export function renderIndex(root = ROOT): string {
  const rows = cardFiles(root).map((f) => {
    const c = parseCard(readFileSync(path.join(root, "tasks", f), "utf8"));
    const deps = Array.isArray(c.depends_on) && c.depends_on.length ? c.depends_on.join("、") : "—";
    return {
      lane: String(c.lane),
      line: `| [${c.id}](${f}) | ${c.lane} | ${c.status ?? "specified"} | ${c.title} | ${deps} |`,
    };
  });
  rows.sort((a, b) => a.lane.localeCompare(b.lane) || a.line.localeCompare(b.line));
  return [
    "# 任务卡索引",
    "",
    "> 本地生成，不提交：`node scripts/verify/tasks.ts --write-index`。",
    "",
    "| 卡 | 泳道 | 状态 | 标题 | 依赖 |",
    "|---|---|---|---|---|",
    ...rows.map((r) => r.line),
    "",
  ].join("\n");
}

if (import.meta.main) {
  if (process.argv.includes("--write-index")) {
    writeFileSync(path.join(ROOT, "tasks/INDEX.md"), renderIndex());
    console.log("tasks/INDEX.md written");
  } else {
    const { cards, problems } = checkTasks();
    for (const p of problems) console.error(p);
    console.log(`${cards} task cards, ${problems.length} problems`);
    process.exit(problems.length ? 1 : 0);
  }
}
