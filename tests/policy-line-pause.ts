// An operator's pause of one part of the whole 法规线, and its end.
import { changeSystemLaneControl, laneControlHolderRevisions, type RuntimeSwitch } from "@amp/backend/operations/lane-controls";

export async function pauseLine(part: RuntimeSwitch, paused: boolean): Promise<void> {
  const expected = await laneControlHolderRevisions("policy", "system"),
    change = { lane: "policy" as const, switches: [part], expected, reason: "合成暂停", actor: "合成操作人" };
  if (paused) await changeSystemLaneControl({ ...change, action: "pause", expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  else await changeSystemLaneControl({ ...change, action: "resume" });
}
