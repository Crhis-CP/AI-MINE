// The version of each prompt that has one file or one set of files; the analysis's own are in analysis-versions.ts.
import { promptVersion } from "./prompts.ts";

export const TRANSLATE_PROMPT_VERSION = promptVersion("translate-body");

export const DIGEST_PROMPT_VERSION = promptVersion("story-digest", "story-digest-input");

export const BATCH_PROMPT_VERSION = promptVersion("group-batch", "group-value");

export const RELATE_PROMPT_VERSION = promptVersion("group-batch", "group-pair", "group-signal");

/** Several independent review pairs that share one report A, asked in one request. */
export const PAIR_BATCH_PROMPT_VERSION = promptVersion("group-pair-batch");

export const REPORT_VERSION = `rules-daily-v1:${promptVersion("report-period", "report-period-input")}`;
