import data from "./policy-instruments.json" with { type: "json" };

// TASK-0576 (Owner 2026-11-07), TASK-0664 (Owner 2026-11-13): the one vocabulary of the policy line's instrument gate.
// Pure data, like ./policy-sources; the deterministic classifier lives in modules/policy/backend/core/instrument-gate.ts.
// No model reads this file.

export type PolicyInstrumentLanguage = "es" | "zh" | "en";
export type PolicyInstrumentNature = "law" | "regulation" | "amendment" | "notice";
export interface PolicyInstrumentKind {
  kind: string;
  nature: PolicyInstrumentNature;
  language: PolicyInstrumentLanguage;
  pattern: string;
  /** Only a recognised instrument with a document number of this shape (Chinese normative notices need a 文号). */
  requires_number?: string;
}
type PerLanguage<T> = Partial<Record<PolicyInstrumentLanguage, T>>;
export interface PolicyDraftShown {
  /** One draft that exists, “el proyecto de reglamento”; not “un proyecto”, nor “todo proyecto”. */
  draft: string;
  /** One that is printed with the act: “… que como Anexo I forma parte de la presente”. */
  attached: string;
  /** How the article begins that shows it: “Póngase a consideración …”, “Convócase a …”, “Remítese a la Legislatura …”. */
  shows: string;
  /** … that approves it, vetoes it, has somebody write it, closes the consultation, or shows something else about it. */
  does_otherwise: string;
}
/** Drafts, consultation texts and bills themselves (“即将出台”). */
export interface PolicyUpcomingVocabulary {
  /** The countries whose drafts are taken in; elsewhere a draft stays out. */
  jurisdictions: string[];
  kinds: Pick<PolicyInstrumentKind, "kind" | "language" | "pattern">[];
  /** What only speaks of a draft, or ends one. */
  not: PerLanguage<string[]>;
  /** The first article of a paper that puts a draft before the public or the legislature. */
  puts_forward: PerLanguage<PolicyDraftShown>;
  /** The words for a draft in any other first article: a final instrument vetoes one, approves one, has somebody write one. */
  spoken_of: PerLanguage<string[]>;
}
export interface PolicyInstrumentVocabulary {
  version: string;
  kinds: PolicyInstrumentKind[];
  not_final: PerLanguage<string[]>;
  upcoming: PolicyUpcomingVocabulary;
  not_normative: PerLanguage<string[]>;
  personnel: PerLanguage<string[]>;
  individual_act: PerLanguage<string[]>;
  /** The tax number of a company in the first article: the instrument decides about this one, whatever regime it does it under. */
  addressee: PerLanguage<string>;
  amendment: PerLanguage<string>;
  repeal: PerLanguage<string>;
  mining_issuers: string[];
  mining_terms: PerLanguage<string[]>;
  strong_mining_terms: PerLanguage<string[]>;
  mining_noise: PerLanguage<string[]>;
}

export const POLICY_INSTRUMENTS: PolicyInstrumentVocabulary = Object.freeze(data as unknown as PolicyInstrumentVocabulary);
