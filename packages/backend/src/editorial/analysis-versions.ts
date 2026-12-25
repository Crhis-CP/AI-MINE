// Which rules an analysis was made under, and whether they are still the rules now.
import { analysisPromptLayout, type AnalysisPromptLayout } from "../config.ts";
import type { AnalyzeInputArticle } from "./input.ts";
import { EARLIER_GEOGRAPHY_DICTIONARIES } from "./geography.ts";
import { analysisFingerprint, promptVersionsFor, promptVersionsWithDictionary, type AnalysisStep } from "./analysis-layout.ts";
import { promptVersion } from "./prompts.ts";

/**
 * Every step's prompt version in the configured layout and selection rule set (ANALYSIS_PROMPT_LAYOUT and
 * SELECTION_RULESET, read on each access); their versions differ, so receipts and judgements say which layout and
 * rules produced them. promptVersionsFor names one layout and, optionally, one rule set.
 */
export const PROMPT_VERSIONS: Readonly<Record<AnalysisStep, string>> = {
  get prefilter() {
    return promptVersionsFor(analysisPromptLayout()).prefilter;
  },
  get score() {
    return promptVersionsFor(analysisPromptLayout()).score;
  },
  get understand() {
    return promptVersionsFor(analysisPromptLayout()).understand;
  },
  get summarize() {
    return promptVersionsFor(analysisPromptLayout()).summarize;
  },
  get wording() {
    return promptVersionsFor(analysisPromptLayout()).wording;
  },
  get structure() {
    return promptVersionsFor(analysisPromptLayout()).structure;
  },
};

/** The selection steps' prompts (prefilter and score), as stored on each judgement. */
export const selectionPromptVersion = (layout: AnalysisPromptLayout = analysisPromptLayout()) =>
  [promptVersionsFor(layout).prefilter, promptVersionsFor(layout).score].join("+");

/** Every step's prompt, as stored on each judgement. */
export const analyzePromptVersion = (layout: AnalysisPromptLayout = analysisPromptLayout()) => Object.values(promptVersionsFor(layout)).join("+");

export const analysisVersionOf = (a: Pick<AnalyzeInputArticle, "xPost">, layout: AnalysisPromptLayout = analysisPromptLayout()) =>
  a.xPost ? `${analyzePromptVersion(layout)}+${POST_SUMMARIZE_PROMPT_VERSION()}` : analyzePromptVersion(layout);

/** The analysis rules of this input without the jurisdiction dictionary (TASK-0653), stored in each new analysis's output. */
export const analysisFingerprintOf = (a: Pick<AnalyzeInputArticle, "xPost">, layout: AnalysisPromptLayout = analysisPromptLayout()) =>
  analysisFingerprint(layout, a.xPost ? POST_SUMMARIZE_PROMPT_VERSION() : null);

/**
 * Whether a stored analysis was made under the current analysis rules, a change of the jurisdiction dictionary aside
 * (TASK-0653; an original post's copy must have been written under the current rules). The same full version; else the
 * same dictionary-free fingerprint when the analysis stored one; else, for an analysis stored before fingerprints, the
 * full version this input had under an earlier dictionary with every other rule as now. A change of any rule other than
 * the dictionary — score, prefilter, writing, structure wording, layout, rule set — still fails all three.
 */
export function analysisRulesCurrent(
  stored: { prompt_version: string | null; output: unknown },
  a: Pick<AnalyzeInputArticle, "xPost">,
  layout: AnalysisPromptLayout = analysisPromptLayout(),
): boolean {
  if (!stored.prompt_version) return false;
  if (stored.prompt_version === analysisVersionOf(a, layout)) return true;
  const fingerprint = (stored.output as { analysisFingerprint?: unknown } | null)?.analysisFingerprint;
  if (typeof fingerprint === "string") return fingerprint === analysisFingerprintOf(a, layout);
  const post = a.xPost ? `+${POST_SUMMARIZE_PROMPT_VERSION()}` : "";
  return EARLIER_GEOGRAPHY_DICTIONARIES.some(
    (dictionary) => stored.prompt_version === `${Object.values(promptVersionsWithDictionary(layout, dictionary)).join("+")}${post}`,
  );
}

export const POST_SUMMARIZE_PROMPT_VERSION = () =>
  promptVersion("summarize-short-post", "summarize-short-post-quoted", "summarize-long-post", "summarize-long-post-quoted", "identity-context");
