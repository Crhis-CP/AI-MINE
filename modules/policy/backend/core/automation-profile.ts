import { z } from "zod";
import { normalizeSourceLanguage } from "@amp/backend/sources/config-keys";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import type { SourceRow } from "@amp/backend/sources/types";
const text = z.string().trim().min(1),
  https = z.url({ protocol: /^https$/ });
const evidence = z.strictObject({ value: text, evidenceUrl: https, basis: text });
/** A place on the page; with a pattern its first group, or `value` with the groups put in ($1 $2/$3); `value` alone is what the place means. */
const place = z.strictObject({ selector: text.max(500), pattern: text.max(300).optional(), value: text.max(200).optional() });
const places = z.array(place).min(1).max(8).optional();
/** No generic government-page profile. Every source names its official responsibility and field evidence. */
export const PolicyAutomationProfile = z
  .strictObject({
    version: z.literal(1),
    officialRole: z.strictObject({ kind: z.literal("official_original"), evidenceUrl: https, basis: text, singleObjectPattern: text }),
    identityMarker: z.strictObject({ selector: text, pattern: text }),
    titleSelector: text,
    numberSelector: text.nullable(),
    originalLinkSelector: text.nullable(),
    officialLanguageLinksSelector: text.optional(),
    versionSelector: text.nullable(),
    /**
     * Optional, per field: a regular expression with one capturing group that takes the stable value (an instrument
     * number, a revision line) out of a longer official element. Whitespace inside the captured value is collapsed.
     */
    fieldPatterns: z.strictObject({ title: text.max(300).optional(), number: text.max(300).optional(), version: text.max(300).optional() }).optional(),
    identity: z.strictObject({ jurisdiction: evidence, authority: evidence, documentType: evidence.nullable() }),
    /**
     * Where the page prints what readers are told of the document (printed-facts.ts), and `link`, the element that links
     * the published original where the page itself cannot be opened. It plays no part in the archived identity.
     */
    printed: z.strictObject({ title: places, number: places, issuer: places, type: places, link: text.max(500).optional() }).optional(),
    language: text.refine((value) => normalizeSourceLanguage(value) === value, "A supported explicit source language is required"),
    kind: z.enum(["original", "official_translation"]),
    recheckMinutes: z.number().int().positive(),
    extraction: z.strictObject({
      bodySelector: text.nullable(),
      omitSelector: text.optional(),
      attachmentSelector: text.nullable(),
      attachmentLink: z.strictObject({ attribute: text.max(60), pattern: text.max(300), url: https }).optional(),
      filesOnlyIf: text.max(300).optional(),
      attachmentReferencePattern: text.max(300).optional(),
      maxBytes: z.number().int().positive(),
      maxResources: z.number().int().positive(),
      maxPages: z.number().int().positive(),
      maxTextBytes: z.number().int().positive(),
    }),
  })
  .superRefine((value, ctx) => {
    for (const pattern of [value.officialRole.singleObjectPattern, value.identityMarker.pattern]) {
      try {
        if (!pattern.startsWith("^") || !pattern.endsWith("$")) throw new Error();
        new RegExp(pattern, "u");
      } catch {
        ctx.addIssue({ code: "custom", message: "Identity patterns must be valid, anchored expressions" });
      }
    }
    for (const [field, pattern] of Object.entries(value.fieldPatterns ?? {})) {
      if (field === "number" && !value.numberSelector) ctx.addIssue({ code: "custom", message: "A number pattern needs a number selector" });
      if (field === "version" && !value.versionSelector) ctx.addIssue({ code: "custom", message: "A version pattern needs a version selector" });
      try {
        if (new RegExp(`${pattern}|`, "u").exec("")!.length !== 2) throw new Error();
      } catch {
        ctx.addIssue({ code: "custom", message: "Field patterns must be valid expressions with exactly one capturing group" });
      }
    }
    const { link: _, ...facts } = value.printed ?? {};
    for (const { pattern, value: says } of Object.values(facts).flat()) {
      if (pattern === undefined) continue;
      try {
        if (new RegExp(`${pattern}|`, "u").exec("")!.length < (says ? 1 : 2)) throw new Error();
      } catch {
        ctx.addIssue({ code: "custom", message: "A printed fact needs a valid expression with a group for what it says" });
      }
    }
  });
export type PolicyAutomationProfile = z.infer<typeof PolicyAutomationProfile>;
export function policyProfile(source: Pick<SourceRow, "kind" | "config">) {
  const parsed = PolicyAutomationProfile.safeParse(source.config.policyProfile);
  if (!parsed.success) return null;
  const profile = parsed.data,
    { printed: _, ...archived } = profile,
    // What the archive depends on. The printed facts are read from the archived page whenever they are asked for.
    profileHash = sha256(stableJson(archived)),
    sourceConfigHash = sha256(
      stableJson({ kind: source.kind, url: source.config.url ?? source.config.feedUrl ?? null, baseUrl: source.config.baseUrl ?? null, profileHash }),
    );
  return {
    profile,
    profileHash,
    sourceConfigHash,
    // All that a stored document and what is told of it go by: once this changes, it is brought up to date.
    settingsHash: sha256(stableJson({ sourceConfigHash, printed: profile.printed ?? null, forms: source.config.forms ?? null })),
  };
}
