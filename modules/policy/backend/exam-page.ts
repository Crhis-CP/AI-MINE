/**
 * How the policy exam gets its pages and its answers (TASK-1060, TASK-1061): every document of the paper goes through
 * the site's own programs (exam-chain.ts), becomes the words of the page that shows it, and the invigilator is asked
 * about these. The command (scripts/policy-exam.ts) and the worker (exam-job.ts) differ only in whom they ask and in
 * where the originals and the answers are kept.
 */
import path from "node:path";
import { promptText } from "@amp/backend/editorial/prompts";
import { stableJson } from "@amp/backend/lib/ids";
import { type ChainCall, type ChainOptions, type ChainRequest, finishedJson, readerRecord } from "./exam-chain.ts";
import { briefAlone } from "./laws/from-policy.ts";
import { INVIGILATOR_PROMPT } from "./pipeline/exam/invigilator.ts";
import type { Paper, PaperDocument, PaperFile } from "./pipeline/exam/paper.ts";
import { readerLines } from "./pipeline/exam/reader-text.ts";
import type { ExamPage, ExamPorts } from "./pipeline/exam/sitting.ts";
import { readerPolicy } from "./reader-copy.ts";

/** One request of a sitting: as the site makes it for a page, or the invigilator's. */
export type ExamRequest = Omit<ChainRequest, "purpose" | "attempt"> & { purpose: ChainRequest["purpose"] | "policy_exam" };
export interface ExamSource {
  paper: Paper;
  /** The bytes of one original, as the paper records it. */
  read: (file: PaperFile) => Buffer | Promise<Buffer>;
  /** Whether the 初筛 decides, as with POLICY_TRIAGE_ENFORCE on. */
  triageEnforced: boolean;
  recognise?: ChainOptions["recognise"];
}

/** What the site would show of one document of the paper on the day of the paper. */
export async function examPage({ paper, read, triageEnforced, recognise }: ExamSource, document: PaperDocument, call: ChainCall): Promise<ExamPage> {
  const body = document.files.find((file) => file.role === "body")!;
  const files = [];
  for (const file of document.files.filter((one) => one !== body))
    files.push({ name: path.basename(file.path), body: await read(file), picture: file.role === "image" });
  const record = await readerRecord(
    { url: document.url, body: await read(body), mediaType: "text/html; charset=utf-8", listedOn: document.published_on, files },
    { today: paper.day, triageEnforced, recognise },
    call,
  );
  const { state, notes } = record;
  if (!record.policy) return { shown: false, state, notes };
  return { shown: true, lines: readerLines(briefAlone(readerPolicy(record.policy), paper.day), paper.day), state, notes };
}

/**
 * The two ports of a sitting. `ask` is given the request and a name for it: the same words are asked again in every
 * round, and only the name tells the purchases apart. A translation is bought once and used in every round, as the
 * site's translation memory does.
 */
export function examPorts(source: ExamSource, ask: (request: ExamRequest, name: string) => Promise<unknown>): ExamPorts {
  const system = promptText(INVIGILATOR_PROMPT);
  return {
    page: (document, round) =>
      examPage(source, document, ({ attempt, ...request }) =>
        ask(request, request.purpose === "policy_fulltext" ? `translation/${attempt}` : `r${round}/${attempt}`),
      ),
    ask: async (payload, asking) =>
      finishedJson(
        await ask({ purpose: "policy_exam", prompt: INVIGILATOR_PROMPT, system, user: stableJson(payload), maxTokens: 4096 }, `invigilator/${asking}`),
      ),
  };
}
