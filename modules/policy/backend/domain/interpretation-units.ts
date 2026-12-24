/**
 * The parts of a revision as its provisions (第X条 / Artículo N / Article N), per resource, by the same splitter as the
 * clause comparison; a part that holds none (preamble, headings) is a unit of its own. Pure code: no database, model or
 * network.
 */
import * as cheerio from "cheerio";
import { locateProvisionBlocks } from "../core/provisions.ts";
import type { PolicyFulltextPlan, PolicyPart } from "./processing-plan.ts";

/** What a part says, without its markup. */
export const originalText = (part: PolicyPart) => (part.format === "html" ? cheerio.load(part.source, null, false).root().text() : part.source);

export type PolicyUnit = {
  /** Unique inside one revision: resource URL plus provision key, or the part of an unnumbered block. */
  id: string;
  label: string | null;
  partIds: string[];
};
export type RevisionUnits = { units: PolicyUnit[]; partUnits: Map<string, string[]> };

/** Group a plan's parts into provisions (per resource, in document order) and unnumbered blocks. */
export function policyUnits(plan: Pick<PolicyFulltextPlan, "parts" | "context">): RevisionUnits {
  const units: PolicyUnit[] = [],
    partUnits = new Map<string, string[]>();
  for (const url of new Set(plan.parts.map((part) => part.resourceUrl))) {
    const parts = plan.parts.filter((part) => part.resourceUrl === url);
    const located = locateProvisionBlocks(
      parts.map((part) => originalText(part)),
      { language: plan.context.language },
    );
    const byOrdinal = new Map<number, PolicyUnit>();
    parts.forEach((part, index) => {
      const owned = located.blocks[index]!.map((ordinal) => {
        let unit = byOrdinal.get(ordinal);
        if (!unit) {
          const { key, label } = located.split.provisions[ordinal]!;
          unit = { id: `${url}#${key}`, label, partIds: [] };
          byOrdinal.set(ordinal, unit);
          units.push(unit);
        }
        return unit;
      });
      if (!owned.length) {
        owned.push({ id: `${url}#part:${part.partId}`, label: null, partIds: [] });
        units.push(owned[0]!);
      }
      for (const unit of owned) unit.partIds.push(part.partId);
      partUnits.set(
        part.partId,
        owned.map(({ id }) => id),
      );
    });
  }
  return { units, partUnits };
}
