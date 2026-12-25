// What each step of the analysis asks the model: the text of the request, and nothing about sending it.
import { modelSourceDateLabel } from "./source-time.ts";
import { analysisPromptLayout, selectionRuleset, type AnalysisPromptLayout } from "../config.ts";
import type { SelectionRuleset } from "@amp/industry/selection";
import type { ChatPrefix } from "../providers/llm.ts";
import { chatUserText } from "../providers/chat-text.ts";
import { usableSourceText, postEvidenceText } from "../lib/text.ts";
import type { AnalyzeInputArticle } from "./input.ts";
import {
  articlePromptContext,
  buildArticlePrompt,
  bodyWithin,
  SCORE_BODY_CHARS,
  prefilterSystem,
  prefilterUser,
  publisherLines,
  translateInputOf,
  UNDERSTAND_SYSTEM,
  understandUser,
} from "./writing.ts";
import { promptText } from "./prompts.ts";
import { scoreSystem, sharedMaterial, sharedRequest } from "./analysis-layout.ts";

/** One analysis request in a layout: the system prompt, the shared material (shared layout only) and the step message. */
export type StepRequest = { system: string; prefix?: ChatPrefix; user: string };

/** The source and link lines the prefilter and the content understanding read in the shared layout's step message. */
const publisherContext = (a: AnalyzeInputArticle) => [...publisherLines(a), `【原文链接】${a.url}`].join("\n");

/**
 * The score input: no publisher hints, the confirmed original date with its actual precision, the
 * original title (items are scored before any Chinese copy exists) and the whole body. The shared layout's material
 * carries no publisher either, and its score instruction adds none. Exported for the rule set tests.
 */
export function scoreRequest(a: AnalyzeInputArticle, layout: AnalysisPromptLayout, ruleset: SelectionRuleset = selectionRuleset()): StepRequest {
  if (layout === "shared") return sharedRequest(sharedMaterial(a), "score", {}, ruleset);
  let body = a.xPost ? postEvidenceText(a.xPost) : usableSourceText(a.bodyText, a.excerpt).trim();
  if (!body) body = a.title;
  return {
    system: scoreSystem(ruleset),
    user: [
      "请按系统规则评估以下单篇材料所代表的事件。只输出内容类型、五轴分和噪声类型。",
      `【原文时间】\n${modelSourceDateLabel(a)}`,
      `【标题】\n${a.title.trim()}`,
      `【完整正文】\n${bodyWithin(body, SCORE_BODY_CHARS)}`,
    ].join("\n\n"),
  };
}

/** Everything the scorer reads besides the system prompt, as one text (its request's userHash; SelectBench's sample input). */
export const buildScoreInput = (a: AnalyzeInputArticle, layout: AnalysisPromptLayout = analysisPromptLayout()) => chatUserText(scoreRequest(a, layout));

/** What the prefilter step sends; the rule set tests read it. */
export function prefilterRequest(a: AnalyzeInputArticle, layout: AnalysisPromptLayout, ruleset: SelectionRuleset = selectionRuleset()): StepRequest {
  return layout === "shared"
    ? sharedRequest(sharedMaterial(a), "prefilter", { context: publisherContext(a) }, ruleset)
    : { system: prefilterSystem(ruleset), user: prefilterUser(a) };
}

/** Everything the prefilter reads besides the system prompt, as one text (its request's userHash). */
export const prefilterInput = (a: AnalyzeInputArticle, layout: AnalysisPromptLayout = analysisPromptLayout()) => chatUserText(prefilterRequest(a, layout));

/** The content understanding's request as production sends it without an image, for evaluations that send it themselves. */
export function understandRequest(a: AnalyzeInputArticle, layout: AnalysisPromptLayout = analysisPromptLayout()): StepRequest {
  const quoted = a.xPost?.quoted?.text
    ? `\n【引用说明】资料正文中“[引用 ${a.xPost.quoted.handle ? `@${a.xPost.quoted.handle}` : "原帖"}]：”之后是作者转发/引用的他人内容，不是作者本人的产出。`
    : "";
  return layout === "shared"
    ? sharedRequest(sharedMaterial(a), "understand", { context: publisherContext(a) + quoted })
    : { system: UNDERSTAND_SYSTEM, user: understandUser(a) };
}

/** The title/summary step's request for an article (not a post) as production sends it, for evaluations that send it themselves. */
export function summarizeArticleRequest(a: AnalyzeInputArticle, layout: AnalysisPromptLayout = analysisPromptLayout()): StepRequest {
  const t = translateInputOf(a);
  return layout === "shared"
    ? sharedRequest(sharedMaterial(a), "summarize", {
        ...articlePromptContext(t),
        emptyBody: t.text ? "" : `\n${promptText("summarize-article-empty")}`,
      })
    : { system: "", user: buildArticlePrompt(t) };
}
