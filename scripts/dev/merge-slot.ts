// The merge slot on the coordination board (Issue #348, TASK-0960). main merges one PR at a time: whoever merges
// posts "[合并中] #N" before syncing, and "[已合] #N" after. Reading that by eye failed (2026-12-06 #654 was merged
// over #659's open slot), so this reads it instead. Needs the gh CLI signed in; runs on a developer machine only.
//   node scripts/dev/merge-slot.ts                  → free, or who holds the slot
//   node scripts/dev/merge-slot.ts --claim 695 "…"  → posts "[合并中] #695 …" when the slot is free, then reads the
//                                                    board again: two claims posted at once both see it free, and the
//                                                    earlier one wins; the later posts "[让出] #695" and exits 1
//   node scripts/dev/merge-slot.ts --done 695 "…"   → posts "[已合] #695 …"
//   node scripts/dev/merge-slot.ts --queue 695 "…"  → posts "[排队] #695 …"; --claim refuses while a PR queued earlier
//                                                    is still open (a PR leaves the line by its next tag or by closing)
import { execFileSync } from "node:child_process";

const REPO = "Crhis-CP/AI-MINE";
const BOARD = 348;

export interface BoardComment {
  id: number;
  created_at: string;
  body: string;
  html_url?: string;
}
export type Slot = { free: true; queue: number[] } | { free: false; pr: number; since: string; url?: string; queue: number[] };

// A PR's status is its latest tag on the board; a tag counts only at the start of a comment.
const TAG = /^\s*\[(合并中|已合|让出|排队)\][^#\n]*#(\d+)/;

/**
 * The board as a merge queue. Each PR's latest tag decides: "[合并中]" claims the slot, "[排队]" waits in line,
 * "[已合]" and "[让出]" release. The slot belongs to the earliest open claim (first come, first served; same second →
 * lower comment id); the queue lists the open PRs whose latest tag is "[排队]", in the order they queued.
 */
export function openSlot(comments: BoardComment[], isOpen: (pr: number) => boolean): Slot {
  const latest = new Map<number, { tag: string; c: BoardComment }>();
  const oldestFirst = [...comments].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
  for (const c of oldestFirst) {
    const m = c.body.match(TAG);
    if (m) latest.set(Number(m[2]), { tag: m[1]!, c });
  }
  const order = (tag: string) =>
    [...latest]
      .filter(([, v]) => v.tag === tag)
      .sort(([, a], [, b]) => a.c.created_at.localeCompare(b.c.created_at) || a.c.id - b.c.id)
      .filter(([pr]) => isOpen(pr));
  const queue = order("排队").map(([pr]) => pr);
  const [held] = order("合并中");
  if (!held) return { free: true, queue };
  const [pr, { c }] = held;
  return { free: false, pr, since: c.created_at, url: c.html_url, queue };
}

const gh = (args: string[]) => execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function recentComments(): BoardComment[] {
  const total = JSON.parse(gh([`repos/${REPO}/issues/${BOARD}`, "--jq", "{comments}"])).comments as number;
  const last = Math.max(1, Math.ceil(total / 100));
  const pages = last > 1 ? [last - 1, last] : [last];
  return pages.flatMap((p) => JSON.parse(gh([`repos/${REPO}/issues/${BOARD}/comments?per_page=100&page=${p}`])) as BoardComment[]);
}

const prOpen = (pr: number) => JSON.parse(gh([`repos/${REPO}/pulls/${pr}`, "--jq", "{state}"])).state === "open";

function post(body: string) {
  gh(["-X", "POST", `repos/${REPO}/issues/${BOARD}/comments`, "-f", `body=${body}`, "--jq", ".html_url"]);
}

if (import.meta.main) {
  const [verb, n, ...rest] = process.argv.slice(2);
  const force = rest.includes("--force");
  const note = rest.filter((x) => x !== "--force");
  const pr = Number(n);
  const say = (tag: string) => post(`[${tag}] #${pr}${note.length ? ` ${note.join(" ")}` : ""}`);
  if (verb === "--done") {
    say("已合");
    console.log(`posted [已合] #${pr}`);
    process.exit(0);
  }
  if (verb === "--queue") {
    say("排队");
    console.log(`posted [排队] #${pr}`);
    process.exit(0);
  }
  const slot = openSlot(recentComments(), prOpen);
  const ahead = slot.queue.slice(0, verb === "--claim" && slot.queue.includes(pr) ? slot.queue.indexOf(pr) : undefined);
  const line = slot.queue.length ? `; queue: ${slot.queue.map((q) => `#${q}`).join(", ")}` : "";
  if (!slot.free) {
    console.log(`busy: #${slot.pr} has held the slot since ${slot.since}${slot.url ? ` (${slot.url})` : ""}${line}; wait for its [已合]`);
    process.exit(verb === "--claim" ? 1 : 0);
  }
  if (verb !== "--claim") {
    console.log(`free: no open [合并中] on #348${line}`);
    process.exit(0);
  }
  if (ahead.length && !force) {
    console.log(`queued ahead of #${pr}: ${ahead.map((q) => `#${q}`).join(", ")}; wait, or --queue ${pr} to join the line (--force only by agreement)`);
    process.exit(1);
  }
  say("合并中");
  const after = openSlot(recentComments(), prOpen);
  if (!after.free && after.pr !== pr) {
    post(`[让出] #${pr}（#${after.pr} 先占了合并位）`);
    console.log(`lost: #${after.pr} claimed first; posted [让出] #${pr}`);
    process.exit(1);
  }
  console.log(`free: posted [合并中] #${pr}`);
}
