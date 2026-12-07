// The two prompt layouts of the per-article analysis (ANALYSIS_PROMPT_LAYOUT, config.ts; design in
// docs/design/model-routing-202611/README.md §三.2):
//   separate: every step has its own system prompt and its own rendering of the article — the earlier layout.
//   shared (default): every analysis request of one article revision starts with the same bytes — one constant system
//     prompt holding every step's rules under its own heading (industry/prompts/analysis-shared.md includes the step
//     prompts unchanged), this revision's material rendered once, and a constant acknowledgement — and only the last
//     message, a short step instruction (industry/prompts/analysis-step-*.md), differs. After the first step (the
//     prefilter) a provider's prefix cache bills the body at the cache-hit price.
// The shared material carries no publisher identity (source name, kind, tier, first-party flag, tags, author, link),
// so the score stays blind to it; the steps that read the publisher get it in their step instruction. The material
// numbers the evidence segments structure's geography is validated against (geographyMaterial) and reads one body
// budget for every step (UNDERSTAND_BODY_CHARS).
// The X-post title/summary prompts (short and long posts, short-post translation) keep the separate layout in both
// modes: they carry the post inline and the stored post translation is bound to their recipe.
// Both layouts take the score rules and the prefilter rules from the selection rule set (SELECTION_RULESET, config.ts;
// the files of each set are named in industry/selection.ts). The shared template names the classic files in its two
// includes and the other set is read in their place, so the classic prompts are rendered exactly as they were before
// the switch existed; each set has its own prompt versions.
// Every step's version (promptVersionsFor) is what receipts and judgements record: in the shared layout it hashes the
// whole shared system prompt. The production score gate reads the narrower score standard (scoreConfirmationVersion,
// TASK-0710), so editing the dictionary, aliases, vocabulary, writing rules or names list does not stop scoring.
import { createHash } from "node:crypto";
import { CATEGORIES } from "@amp/industry/taxonomy";
import { MAJOR_COMPANIES, SELECTION, SELECTION_RULESETS } from "@amp/industry/selection";
import { selectionRuleset, type AnalysisPromptLayout, type SelectionRuleset } from "../config.ts";
import type { ChatPrefix } from "../providers/llm.ts";
import { postEvidenceText, usableSourceText } from "../lib/text.ts";
import { stableJson } from "../lib/ids.ts";
import { GEOGRAPHY_DICTIONARY, geographyMaterial } from "./geography.ts";
import type { AnalyzeInputArticle } from "./input.ts";
import { configuredPromptVersion, promptText, promptVersion } from "./prompts.ts";
import { modelSourceDateLabel } from "./source-time.ts";
import { CATEGORY_GUIDE, CATEGORY_TAGS, ENTITIES, ENTITY_TAGS, TOPIC_TAGS } from "./vocabulary.ts";
import { bodyWithin, materialQuality, mediaLine, prefilterSystem, UNDERSTAND_BODY_CHARS, UNDERSTAND_CONFIG } from "./writing.ts";

const ZH_COUNT = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];

/** The structure step's prompt values (it writes nothing a reader sees), from the pack's vocabulary. */
export const STRUCTURE_CONFIG = {
  categoryCount: ZH_COUNT[CATEGORIES.length] ?? String(CATEGORIES.length),
  categoryGuide: CATEGORY_GUIDE,
  categoryTags: CATEGORY_TAGS.join("、"),
  topicTags: TOPIC_TAGS.join("、"),
  entityTags: ENTITY_TAGS.join("、"),
  jurisdictions: GEOGRAPHY_DICTIONARY,
  entities: Object.entries(ENTITIES)
    .map(([id, e]) => `${id}（${e.aliases.slice(0, 3).join("/")}）`)
    .join("，"),
};
/** The score prompt's values: the industry's major companies. */
export const SCORE_CONFIG = { majorCompanies: MAJOR_COMPANIES.join("、") };
/** The wording mend's values. */
export const MEND_CONFIG = { reasonLabel: "推荐理由" };

export type AnalysisStep = "prefilter" | "score" | "understand" | "summarize" | "wording" | "structure";

// ── The shared layout ──────────────────────────────────────────────────────────────────────

function sharedValues(): Record<string, string> {
  const values: Record<string, string> = { ...STRUCTURE_CONFIG };
  // One rendering serves both rule sets, so a value they share must agree.
  for (const [key, value] of Object.entries({ ...UNDERSTAND_CONFIG, ...SCORE_CONFIG, ...MEND_CONFIG })) {
    if (key in values && values[key] !== value) throw new Error(`shared analysis prompt: conflicting values for {{${key}}}`);
    values[key] = value;
  }
  // The title/summary rules end with the article's own context; in the shared rules those lines point at the
  // material and the step instruction, which carry the values.
  const pointer = promptText("analysis-shared-pointer").trim();
  for (const key of ["publishedDate", "sourceName", "identity", "title", "body"]) values[key] = pointer;
  return values;
}

/** One value per rule set, made on first use; without an argument, the configured set's (read on every call). */
function perRuleset<T>(make: (ruleset: SelectionRuleset) => T): (ruleset?: SelectionRuleset) => T {
  const made = new Map<SelectionRuleset, T>();
  return (ruleset = selectionRuleset()) => {
    if (!made.has(ruleset)) made.set(ruleset, make(ruleset));
    return made.get(ruleset)!;
  };
}

/** The score rules of a selection rule set: the industry's taste, as the separate layout's score step sends it. */
export const scoreSystem = perRuleset((ruleset) => promptText(SELECTION_RULESETS[ruleset].score, SCORE_CONFIG));

/**
 * The one system prompt of every shared-layout analysis request in a rule set: a preamble and every step's rules. The
 * template (analysis-shared.md) includes the classic prefilter and score files; another set's files are read in their
 * place. A set whose rules are not in the result exactly once is an error: no rule set may silently send another's.
 */
export const sharedAnalysisSystem = perRuleset((ruleset) => {
  const rules = SELECTION_RULESETS[ruleset],
    template = SELECTION_RULESETS.classic;
  const system = promptText("analysis-shared", sharedValues(), { [template.prefilter]: rules.prefilter, [template.score]: rules.score });
  for (const [step, text] of [
    ["prefilter", prefilterSystem(ruleset)],
    ["score", scoreSystem(ruleset)],
  ] as const)
    if (system.split(text).length !== 2) throw new Error(`shared analysis prompt: the ${ruleset} ${step} rules are not included exactly once`);
  return system;
});
/** The shared system prompt of the rule set configured when this module loaded; requests are built from sharedAnalysisSystem(). */
export const SHARED_ANALYSIS_SYSTEM = sharedAnalysisSystem();
/** The constant assistant turn between the material and the step instruction. */
export const MATERIAL_ACKNOWLEDGEMENT = promptText("analysis-material-ack").trim();

/** Bumped when the material rendering below or the message layout changes; neither lives in a prompt file. */
const SHARED_RECIPE = "analysis-shared-v1/geography-22000/body-20000/prefix-v1";
/** The shared layout's material recipe: the rendering and message layout, and the acknowledgement between them. */
export const sharedMaterialRecipe = () => stableJson([SHARED_RECIPE, MATERIAL_ACKNOWLEDGEMENT]);

export interface SharedMaterial {
  /** The material message, byte-identical for every step of one article revision. */
  text: string;
  /** The evidence segments the material numbers; structure's geography is validated against these. */
  geography: ReturnType<typeof geographyMaterial>;
}

/** The body as the shared material cuts it, before it is rendered (sharedBody). */
export interface SharedBody {
  /** The evidence segments (title, body_head, body_tail at the full geography budget, cut by UTF-8 bytes). */
  geography: ReturnType<typeof geographyMaterial>;
  /** The text the segments were cut from: the page body, else the feed summary; a post with its quote. */
  evidence: string;
  head: string;
  /** The body between body_head and body_tail, as far as UNDERSTAND_BODY_CHARS reaches in all (〔正文续〕). */
  continuation: string;
  tail: string;
  /** The evidence's length and how much between head and tail is left out, in characters. */
  length: number;
  omitted: number;
}

/**
 * The body as every shared-layout step reads it: the evidence segments' body_head and body_tail, and the body between
 * them up to UNDERSTAND_BODY_CHARS characters in all. sharedMaterial renders it; the per-article checks read the same
 * cut (pipeline/understand/checks.ts).
 */
export function sharedBody(a: Pick<AnalyzeInputArticle, "title" | "bodyText" | "excerpt" | "bodyStatus" | "xPost">): SharedBody {
  const geography = geographyMaterial(a);
  const segment = (id: string) => geography.segments.find((s) => s.id === id)?.text ?? "";
  // The same evidence text geographyMaterial cut its segments from.
  const evidence = a.xPost ? postEvidenceText(a.xPost) : (a.bodyText ?? a.excerpt ?? "");
  const head = segment("body_head"),
    tail = segment("body_tail"),
    chars = Array.from(evidence),
    headLength = Array.from(head).length,
    tailLength = Array.from(tail).length;
  const between = chars.slice(headLength, chars.length - tailLength);
  const kept = between.slice(0, Math.max(0, UNDERSTAND_BODY_CHARS - headLength - tailLength));
  return { geography, evidence, head, continuation: kept.join(""), tail, length: chars.length, omitted: between.length - kept.length };
}

/**
 * The article as every shared-layout step reads it: the original time, media, material quality and the evidence
 * segments (title, body_head, body_tail at the geography budget) with the body between head and tail as 〔正文续〕, up
 * to UNDERSTAND_BODY_CHARS in all (sharedBody); a cut is stated. No source name, tier, first-party flag, author or link.
 */
export function sharedMaterial(a: AnalyzeInputArticle): SharedMaterial {
  const body = sharedBody(a);
  const title = body.geography.segments.find((s) => s.id === "title")?.text ?? "";
  const lines = [`【原文时间】${modelSourceDateLabel(a)}`];
  const media = mediaLine(a);
  if (media) lines.push(media);
  lines.push(`【材料质量】${materialQuality(a)}`, "", "〔title〕", title, "", "〔body_head〕", body.head);
  if (body.continuation) lines.push("", "〔正文续〕", body.continuation);
  if (body.omitted) lines.push(`……（正文共 ${body.length} 字，此处省略中间 ${body.omitted} 字）`);
  if (body.tail) lines.push("", "〔body_tail〕", body.tail);
  // A usable feed summary beside a page body without text: the steps still read it, though it is no evidence segment.
  const usable = a.xPost ? "" : usableSourceText(a.bodyText, a.excerpt);
  if (usable && !usableSourceText(body.evidence)) lines.push("", "〔正文（不是可引用的段）〕", bodyWithin(usable, UNDERSTAND_BODY_CHARS));
  return { text: lines.join("\n"), geography: body.geography };
}

/**
 * The shared system prompt with other score rules in place of a rule set's (rules experiments only): the same
 * preamble and other sections, so only the score rules differ from that set's production prompt.
 */
export function sharedSystemWithScoreRules(rules: string, ruleset: SelectionRuleset = selectionRuleset()): string {
  const parts = sharedAnalysisSystem(ruleset).split(scoreSystem(ruleset));
  if (parts.length !== 2) throw new Error("shared analysis prompt: the score rules are not included exactly once");
  return parts.join(rules);
}

/** A shared-layout request: the shared system prompt, the material and the step's instruction. */
export function sharedRequest(
  material: SharedMaterial,
  step: AnalysisStep,
  values: Record<string, string> = {},
  ruleset: SelectionRuleset = selectionRuleset(),
) {
  return {
    system: sharedAnalysisSystem(ruleset),
    prefix: { material: material.text, acknowledgement: MATERIAL_ACKNOWLEDGEMENT } satisfies ChatPrefix,
    user: promptText(`analysis-step-${step}`, values),
  };
}

// ── Versions ───────────────────────────────────────────────────────────────────────────────

/** The hash of the weights and caps that turn the score's axes into the score, and of the major companies its rules name. */
export function weightsVersion(
  selection: Pick<typeof SELECTION, "weights" | "unusableMaterialCap" | "noiseCaps"> = SELECTION,
  majorCompanies: readonly string[] = MAJOR_COMPANIES,
) {
  return createHash("sha256")
    .update(JSON.stringify([selection.weights, selection.unusableMaterialCap, selection.noiseCaps, majorCompanies]))
    .digest("hex")
    .slice(0, 10);
}
/** The score recipe is the prompt plus the weights and caps that turn its axes into the score. */
const WEIGHTS = weightsVersion();
/** A step's name in its version: the selection steps are named after their rule set's files. */
const stepNames = (ruleset: SelectionRuleset): Record<AnalysisStep, string> => ({
  prefilter: SELECTION_RULESETS[ruleset].prefilter,
  score: SELECTION_RULESETS[ruleset].score,
  understand: "understand",
  summarize: "summarize-article",
  wording: "mend-wording",
  structure: "structure",
});
/** Prompt files a step instruction may add to the rendered text besides its own file. */
const STEP_FILES: Partial<Record<AnalysisStep, string[]>> = { summarize: ["summarize-article-empty", "identity-context"] };

/**
 * `<step>-shared@hash` over the rendered shared system, the acknowledgement, the step instruction and the recipe. The
 * shared system holds the rule set's rules, so every step's shared version differs between rule sets.
 */
function sharedStepVersion(step: AnalysisStep, ruleset: SelectionRuleset, system = sharedAnalysisSystem(ruleset)): string {
  const hash = createHash("sha256")
    .update(stableJson([SHARED_RECIPE, system, MATERIAL_ACKNOWLEDGEMENT, promptVersion(`analysis-step-${step}`, ...(STEP_FILES[step] ?? []))]))
    .digest("hex")
    .slice(0, 10);
  return `${stepNames(ruleset)[step]}-shared@${hash}`;
}

/**
 * The score prompt as the layout sends it, without the weights (SelectBench's standard version, and the first part of
 * the score step's version on receipts and judgements). In the shared layout it hashes the whole shared system prompt,
 * so it moves with any section; the confirmation gate reads scoreConfirmationVersion instead.
 */
export function scoreStandardVersion(layout: AnalysisPromptLayout, ruleset: SelectionRuleset = selectionRuleset()): string {
  return layout === "shared" ? sharedStepVersion("score", ruleset) : promptVersion(SELECTION_RULESETS[ruleset].score);
}

// ── The score standard (what SELECTION_CONFIRMED_VERSION confirms) ─────────────────────────

/** A shared system prompt taken apart: the preamble, and each step's heading and rules. */
export interface SharedSections {
  preamble: string;
  headings: Record<AnalysisStep, string>;
  rules: Record<AnalysisStep, string>;
}

/** Each step's rules as the shared system prompt includes them: its file, rendered with the shared values. */
export const sharedSectionRules = perRuleset((ruleset): Record<AnalysisStep, string> => {
  const names = stepNames(ruleset),
    values = sharedValues();
  return Object.fromEntries((Object.keys(names) as AnalysisStep[]).map((step) => [step, promptText(names[step], values)])) as Record<AnalysisStep, string>;
});

/**
 * Takes a rendered shared system prompt apart into the preamble and, per step, the heading line above its rules and
 * the rules. The prompt must be exactly that (whitespace aside): the preamble, then for each step one heading starting
 * with "# " and its rules once. Anything else is an error, so text added between sections must be placed on purpose.
 */
export function splitSharedSystem(system: string, rules: Record<AnalysisStep, string>): SharedSections {
  const placed = (Object.keys(rules) as AnalysisStep[])
    .map((step) => {
      const at = system.indexOf(rules[step]);
      if (at < 0 || system.indexOf(rules[step], at + 1) >= 0) throw new Error(`shared analysis prompt: the ${step} rules are not included exactly once`);
      return { step, at, end: at + rules[step].length };
    })
    .sort((a, b) => a.at - b.at);
  const headings = {} as Record<AnalysisStep, string>;
  let preamble = "",
    from = 0;
  for (const [i, { step, at, end }] of placed.entries()) {
    if (at < from) throw new Error(`shared analysis prompt: the ${step} rules overlap another section`);
    const gap = system.slice(from, at).trimEnd(),
      cut = gap.lastIndexOf("\n"),
      heading = gap.slice(cut + 1).trim(),
      before = cut < 0 ? "" : gap.slice(0, cut).trim();
    if (!heading.startsWith("# ")) throw new Error(`shared analysis prompt: the ${step} rules have no "# " heading above them`);
    if (i === 0) preamble = before;
    else if (before) throw new Error(`shared analysis prompt: text outside any section before the ${step} rules`);
    headings[step] = heading;
    from = end;
  }
  if (!preamble) throw new Error("shared analysis prompt: no preamble before the first section");
  if (system.slice(from).trim()) throw new Error("shared analysis prompt: text outside any section after the last one");
  return { preamble, headings, rules: Object.fromEntries(placed.map(({ step }) => [step, rules[step]])) as Record<AnalysisStep, string> };
}

/** Bumped when what the score standard hashes changes (the list in sharedScoreStandard). */
const SCORE_STANDARD_RECIPE = "score-standard-v1";

/**
 * The hash of what defines the score in the shared layout (TASK-0710): the score rules, the preamble that tells the
 * model how the conversation is laid out and to run only the named section, the score section's heading, the score
 * step instruction, and the material recipe (SHARED_RECIPE: how the article is rendered and the messages laid out,
 * with the constant acknowledgement). The other sections — the prefilter, structure (the jurisdiction dictionary,
 * company aliases, category and tag vocabulary), content understanding, title and summary (the writing rules and the
 * names list), wording — are not in it: they are sent alongside but do not define the score.
 */
export function sharedScoreStandard(sections: SharedSections): string {
  return createHash("sha256")
    .update(
      stableJson([
        SCORE_STANDARD_RECIPE,
        sharedMaterialRecipe(),
        sections.preamble,
        sections.headings.score,
        sections.rules.score,
        promptText("analysis-step-score"),
      ]),
    )
    .digest("hex")
    .slice(0, 10);
}

/** The shared system prompt of a rule set, taken apart (made once per set). */
export const sharedSections = perRuleset((ruleset) => splitSharedSystem(sharedAnalysisSystem(ruleset), sharedSectionRules(ruleset)));

/**
 * The score standard of a layout and rule set: the value SELECTION_CONFIRMED_VERSION must name for production to
 * score (analyze.ts scoringConfirmed). Shared layout: `<score file>-shared-standard@<sharedScoreStandard>+weights@…`,
 * so editing the dictionary, aliases, vocabulary, writing rules or names list leaves it as it is, while the receipts
 * and judgements keep recording the full step version (promptVersionsFor) of what was actually sent. Separate layout:
 * the score rules are the score request's whole system prompt, so the standard is the score step's version itself
 * (`<score file>@…+weights@…`, unchanged by TASK-0710).
 */
export function scoreConfirmationVersion(layout: AnalysisPromptLayout, ruleset: SelectionRuleset = selectionRuleset()): string {
  if (layout === "separate") return promptVersionsFor(layout, ruleset).score;
  // Read on every scoringConfirmed call, so made once per rule set (prompt files are read once per process anyway).
  let found = confirmations.get(ruleset);
  if (!found) {
    found = `${SELECTION_RULESETS[ruleset].score}-shared-standard@${sharedScoreStandard(sharedSections(ruleset))}+weights@${WEIGHTS}`;
    confirmations.set(ruleset, found);
  }
  return found;
}
const confirmations = new Map<SelectionRuleset, string>();

const versions = new Map<string, Readonly<Record<AnalysisStep, string>>>();
/** Every step's prompt version in a layout and rule set (the configured set unless named), as receipts and judgements record it. */
export function promptVersionsFor(layout: AnalysisPromptLayout, ruleset: SelectionRuleset = selectionRuleset()): Readonly<Record<AnalysisStep, string>> {
  const key = `${layout}/${ruleset}`;
  let found = versions.get(key);
  if (!found) {
    found = Object.freeze(
      layout === "shared"
        ? {
            prefilter: sharedStepVersion("prefilter", ruleset),
            score: `${scoreStandardVersion(layout, ruleset)}+weights@${WEIGHTS}`,
            understand: sharedStepVersion("understand", ruleset),
            summarize: sharedStepVersion("summarize", ruleset),
            wording: sharedStepVersion("wording", ruleset),
            structure: sharedStepVersion("structure", ruleset),
          }
        : {
            prefilter: promptVersion(SELECTION_RULESETS[ruleset].prefilter),
            score: `${scoreStandardVersion(layout, ruleset)}+weights@${WEIGHTS}`,
            understand: configuredPromptVersion("understand", UNDERSTAND_CONFIG),
            summarize: promptVersion("summarize-article", "summarize-article-empty", "identity-context"),
            wording: promptVersion("mend-wording"),
            structure: configuredPromptVersion("structure", STRUCTURE_CONFIG),
          },
    );
    versions.set(key, found);
  }
  return found;
}

// ── Dictionary-only changes (TASK-0653) ───────────────────────────────────────────────────

/**
 * Every step's version as it was recorded while the structure step's jurisdiction dictionary was `dictionary`, all
 * other rules as they are now. The dictionary is one value inside the structure rules (STRUCTURE_CONFIG.jurisdictions);
 * in the shared layout those rules are part of the one system prompt every step hashes, so a dictionary change moves
 * every step's version although no step's rules changed. Same key order as promptVersionsFor (analysis versions join
 * the values in order).
 */
export function promptVersionsWithDictionary(
  layout: AnalysisPromptLayout,
  dictionary: string,
  ruleset: SelectionRuleset = selectionRuleset(),
): Readonly<Record<AnalysisStep, string>> {
  const current = promptVersionsFor(layout, ruleset);
  if (dictionary === GEOGRAPHY_DICTIONARY) return current;
  if (layout === "separate") return { ...current, structure: configuredPromptVersion("structure", { ...STRUCTURE_CONFIG, jurisdictions: dictionary }) };
  const parts = sharedAnalysisSystem(ruleset).split(GEOGRAPHY_DICTIONARY);
  if (parts.length !== 2) throw new Error("shared analysis prompt: the jurisdiction dictionary is not included exactly once");
  const system = parts.join(dictionary);
  return {
    prefilter: sharedStepVersion("prefilter", ruleset, system),
    score: `${sharedStepVersion("score", ruleset, system)}+weights@${WEIGHTS}`,
    understand: sharedStepVersion("understand", ruleset, system),
    summarize: sharedStepVersion("summarize", ruleset, system),
    wording: sharedStepVersion("wording", ruleset, system),
    structure: sharedStepVersion("structure", ruleset, system),
  };
}

/** Stands in for the jurisdiction dictionary in the dictionary-free fingerprint. */
const DICTIONARY_PLACEHOLDER = "〔法域词典〕";
/** Bumped when what the dictionary-free fingerprint hashes changes. */
const FINGERPRINT_RECIPE = "analysis-without-dictionary-v1";

/**
 * The analysis rules with the jurisdiction dictionary left out (TASK-0653): every step's version with a fixed
 * placeholder in the dictionary's place, hashed, plus `extra` (the X-post writing rules, analyze.ts). Stored on each new
 * analysis so that a later dictionary change (a country or province added) does not count as a change of the rules an
 * original post's copy was written under. It is only that compatibility check's key: the score gate, receipts and
 * judgement reuse keep the full versions.
 */
export function analysisFingerprint(layout: AnalysisPromptLayout, extra: string | null = null, ruleset: SelectionRuleset = selectionRuleset()): string {
  const versions = promptVersionsWithDictionary(layout, DICTIONARY_PLACEHOLDER, ruleset);
  const hash = createHash("sha256")
    .update(stableJson([FINGERPRINT_RECIPE, layout, Object.values(versions), extra]))
    .digest("hex")
    .slice(0, 16);
  return `without-dictionary@${hash}`;
}
