// The merge slot on the coordination board (Issue #348, TASK-0960). main merges one PR at a time: whoever merges
// posts "[合并中] #N" before syncing, and "[已合] #N" after. Reading that by eye failed (2026-12-06 #654 was merged
// over #659's open slot), so this reads it instead. Needs the gh CLI signed in; runs on a developer machine only.
//   node scripts/dev/merge-slot.ts                  → free, or who holds the slot
//   node scripts/dev/merge-slot.ts --claim 695 "…"  → posts "[合并中] #695 …" when the slot is free, then reads the
//                                                    board again: two claims posted at once both see it free, and the
//                                                    earlier one wins; the later posts "[让出] #695" and exits 1
//   node scripts/dev/merge-slot.ts --done 695 "…"   → posts "[已合] #695 …"
import { execFileSync } from "node:child_process";

const REPO = "Crhis-CP/AI-MINE";
const BOARD = 348;

export interface BoardComment {
  id: number;
  created_at: string;
  body: string;
  html_url?: string;
}
export type Slot = { free: true } | { free: false; pr: number; since: string; url?: string };

const CLAIM = /^\s*\[合并中\][^#\n]*#(\d+)/;
const DONE = /^\s*\[(?:已合|让出)\][^#\n]*#(\d+)/;

/**
 * Who holds the slot: of the "[合并中] #N" claims with no later "[已合] #N" or "[让出] #N" and whose PR is still open,
 * the earliest (first come, first served; same second → lower comment id).
 */
export function openSlot(comments: BoardComment[], isOpen: (pr: number) => boolean): Slot {
  const released = new Set<number>();
  const open: BoardComment[] = [];
  const newestFirst = [...comments].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
  for (const c of newestFirst) {
    const done = c.body.match(DONE);
    if (done) released.add(Number(done[1]));
    const claim = c.body.match(CLAIM);
    if (!claim || released.has(Number(claim[1]))) continue;
    released.add(Number(claim[1])); // an older claim of the same PR is superseded by this one
    open.push(c);
  }
  for (const c of open.reverse()) {
    const pr = Number(c.body.match(CLAIM)![1]);
    if (isOpen(pr)) return { free: false, pr, since: c.created_at, url: c.html_url };
  }
  return { free: true };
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
  const argv = process.argv.slice(2);
  const slot = openSlot(recentComments(), prOpen);
  const [verb, n, ...note] = argv;
  if (verb === "--done") {
    post(`[已合] #${Number(n)}${note.length ? ` ${note.join(" ")}` : ""}`);
    console.log(`posted [已合] #${Number(n)}`);
  } else if (slot.free) {
    if (verb === "--claim") {
      post(`[合并中] #${Number(n)}${note.length ? ` ${note.join(" ")}` : ""}`);
      const after = openSlot(recentComments(), prOpen);
      if (!after.free && after.pr !== Number(n)) {
        post(`[让出] #${Number(n)}（#${after.pr} 先占了合并位）`);
        console.log(`lost: #${after.pr} claimed first; posted [让出] #${Number(n)}`);
        process.exit(1);
      }
      console.log(`free: posted [合并中] #${Number(n)}`);
    } else console.log("free: no open [合并中] on #348");
  } else {
    console.log(`busy: #${slot.pr} has held the slot since ${slot.since}${slot.url ? ` (${slot.url})` : ""}; wait for its [已合]`);
    process.exit(verb === "--claim" ? 1 : 0);
  }
}
