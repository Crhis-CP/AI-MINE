// A topic's name on the English interface (TASK-0945). The directory names topics in Chinese only, but the industry
// package already knows the English of most of them: a country's in the jurisdiction dictionary, a company's among its
// aliases. Used by the loaders only, so none of it is sent to the browser. A topic without a known English name keeps
// its Chinese one.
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

export function topicLabel({ slug, name }: Pick<TopicSummary, "slug" | "name">, locale: Locale): string {
  if (locale !== "en") return name;
  if (Object.hasOwn(METALS_EN, slug)) return METALS_EN[slug]!;
  const company = Object.hasOwn(ENTITIES, slug) ? ENTITIES[slug]?.aliases.find((alias) => LATIN.test(alias)) : undefined;
  return company ?? countryName(name, locale);
}
