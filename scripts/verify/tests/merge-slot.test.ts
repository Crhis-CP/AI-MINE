// The merge slot reader (scripts/dev/merge-slot.ts, TASK-0960): the earliest open "[合并中]" holds main.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openSlot } from "../../dev/merge-slot.ts";

const at = (minute: number) => `2026-12-08T10:${String(minute).padStart(2, "0")}:00Z`;
const c = (minute: number, body: string) => ({ id: minute, created_at: at(minute), body });

test("a claim holds the slot until its [已合], or until its PR is no longer open", () => {
  const open = () => true;
  assert.deepEqual(openSlot([], open), { free: true, queue: [] });
  assert.deepEqual(openSlot([c(1, "[合并中] #659（发布脚本）")], open), { free: false, pr: 659, since: at(1), url: undefined, queue: [] });
  assert.deepEqual(openSlot([c(1, "[合并中] #659"), c(5, "[已合] #659（main 4bbcf31f）")], open), { free: true, queue: [] });
  // 2026-12-06: #659 claimed at 20:17 and #654 merged over it; the reader still sees #659 after an unrelated [已合].
  assert.equal((openSlot([c(1, "[合并中] #659"), c(2, "[已合] #654")], open) as { pr: number }).pr, 659);
  assert.deepEqual(
    openSlot([c(1, "[合并中] #659")], (pr) => pr !== 659),
    { free: true, queue: [] },
  );
  assert.equal((openSlot([c(1, "[合并中] #686"), c(3, "[已合] #686"), c(4, "[合并中] #687")], open) as { pr: number }).pr, 687);
  assert.deepEqual(openSlot([c(1, "回 7464224990：同意 #659 优先。[合并中] 漏看了")], open), { free: true, queue: [] });
});

test("two claims posted at once: the earlier holds the slot, and a [让出] releases the later", () => {
  const open = () => true;
  const both = [c(1, "[合并中] #701"), c(1, "[合并中] #702")].map((x, i) => ({ ...x, id: i + 1 }));
  assert.equal((openSlot(both, open) as { pr: number }).pr, 701);
  assert.equal((openSlot([...both, c(2, "[让出] #702（#701 先占了合并位）")], open) as { pr: number }).pr, 701);
  assert.deepEqual(openSlot([...both, c(2, "[让出] #702"), c(3, "[已合] #701")], open), { free: true, queue: [] });
  // a PR that claimed again after giving way queues behind nobody once the slot is free
  assert.equal((openSlot([...both, c(2, "[让出] #702"), c(3, "[已合] #701"), c(4, "[合并中] #702")], open) as { pr: number }).pr, 702);
});

test("[排队] keeps a line: in posting order, until the PR's next tag or until it closes", () => {
  const open = (pr: number) => pr !== 600;
  const board = [c(1, "[排队] #703（检查已绿）"), c(2, "[排队] #697 排在 #703 之后"), c(3, "[排队] #600"), c(4, "[合并中] #699")];
  assert.deepEqual(openSlot(board, open), { free: false, pr: 699, since: at(4), url: undefined, queue: [703, 697] });
  const after = [...board, c(5, "[已合] #699"), c(6, "[合并中] #703")];
  assert.deepEqual(openSlot(after, open), { free: false, pr: 703, since: at(6), url: undefined, queue: [697] });
  assert.deepEqual(openSlot([...after, c(7, "[已合] #703")], open), { free: true, queue: [697] });
});
