/**
 * The Owner's word on a paper (TASK-1061), as the private evaluation repository keeps it beside the paper
 * (approval.json): the card, what was chosen on it, and the fingerprint of what was approved. A paper without it, or
 * with another fingerprint, is not loaded, and what is not loaded gives nothing.
 */
import { z } from "zod";
import { loosened, type Paper } from "./paper.ts";

const Text = z.string().trim().min(1);
export const Approval = z.object({
  approved_by: z.literal("owner"),
  approved_at: z.iso.datetime(),
  card: Text,
  question: Text,
  choice: z.literal("认可"),
  card_said: Text,
  /** Of the paper as it was approved: the same originals, questions, answers and line. */
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
export type Approval = z.infer<typeof Approval>;

/** The question, the answer and the text of the card, as they are kept with the paper. */
export const approvalWords = ({ question, choice, card_said }: Approval) => `${question} → ${choice}\n${card_said}`;

/**
 * Why the approval does not cover this paper, for whoever loads it; null when it does. `approved` is the paper that was
 * approved, where this one is another: additions and a tighter line rest on the same approval.
 */
export function notCovered(paper: Paper, approval: Approval, approved: Paper | null): string | null {
  if (approval.fingerprint === paper.fingerprint) return null;
  if (!approved) return `题卷和 Owner 认可的不是同一份：认可的指纹是 ${approval.fingerprint}，这一份是 ${paper.fingerprint}，库里也没有认可的那一份可以比对`;
  const less = loosened(approved, paper);
  return less && `题卷比 Owner 认可的宽，要重新认可：${less}`;
}
