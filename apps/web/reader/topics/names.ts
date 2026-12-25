// A topic's name on the English interface (TASK-0945). The directory names topics in Chinese only; the old page showed
// those names on /en/topics as they are. The industry package already knows the English of most of them: a country's
// in the jurisdiction dictionary, a company's among its aliases. Used by the loader only, so none of it is sent to the
// browser. A topic without a known English name keeps its Chinese one.
import { ENTITIES } from "@amp/industry/taxonomy";
import type { Locale } from "../i18n/locale.ts";
import { countryName } from "../lib/countries.ts";
import type { TopicSummary } from "./directory.ts";

const METALS_EN: Record<string, string> = {
  copper: "Copper",
  gold: "Gold",
  silver: "Silver",
  zinc: "Zinc",
  lead: "Lead",
  lithium: "Lithium",
  nickel: "Nickel",
  cobalt: "Cobalt",
  molybdenum: "Molybdenum",
  "iron-ore": "Iron ore",
  aluminium: "Aluminium",
  "rare-earths": "Rare earths",
  tungsten: "Tungsten",
  antimony: "Antimony",
  tin: "Tin",
  manganese: "Manganese",
  chromium: "Chromium",
  pgm: "Platinum group",
};

const LATIN = /^[\x20-\x7e]+$/;

export function topicLabel(topic: Pick<TopicSummary, "slug" | "name" | "group">, locale: Locale): string {
  if (locale !== "en") return topic.name;
  if (topic.group === "genre") return countryName(topic.name, locale);
  if (topic.group === "field") return METALS_EN[topic.slug] ?? topic.name;
  if (topic.group === "company")
    return (Object.hasOwn(ENTITIES, topic.slug) ? ENTITIES[topic.slug]?.aliases.find((alias) => LATIN.test(alias)) : undefined) ?? topic.name;
  return topic.name;
}
