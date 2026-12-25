// What a reader chooses on /agent (TASK-1011) and the sentence it becomes. Pure, so the page, the server render and the
// tests build the same address and words. The choices live in the page's address (?country=AR&metal=cu,li…): the
// server keeps none, and a shared or reloaded page shows the same sentence.
import { AGENT_BRIEF_MAX, AGENT_METAL_CODES, AGENT_METALS, type AgentMetal, briefPath } from "@amp/contracts/agent-brief";
import { COUNTRIES } from "@amp/industry/jurisdictions";
import { fill, type Locale } from "../i18n/locale.ts";
import type { AgentWords } from "./words.ts";

export const TIMES = [7, 8, 12, 18] as const;
export type Time = (typeof TIMES)[number];
export interface Choices {
  countries: string[];
  metals: AgentMetal[];
  mode: "selected" | "all";
  law: boolean;
  at: Time;
}
export const DEFAULT_CHOICES: Choices = { countries: [], metals: [], mode: "selected", law: true, at: 8 };

/** The countries shown first (the news lane's busiest and the Owner's order: Argentina, China, then the copper belt); the rest behind “more”. */
export const FIRST_COUNTRIES = ["AR", "CN", "CL", "PE", "CD", "AU", "CA", "ZA"];
export const FIRST_METALS: AgentMetal[] = ["cu", "au", "li", "ni", "co", "ree", "iron-ore", "ag"];
export const ALL_COUNTRIES = [...FIRST_COUNTRIES, ...COUNTRIES.map((row) => row.id).filter((id) => !FIRST_COUNTRIES.includes(id))];
export const ALL_METALS = [...FIRST_METALS, ...AGENT_METAL_CODES.filter((code) => !FIRST_METALS.includes(code))];

const METAL_EN: Record<AgentMetal, string> = {
  cu: "copper",
  au: "gold",
  ag: "silver",
  zn: "zinc",
  pb: "lead",
  li: "lithium",
  ni: "nickel",
  co: "cobalt",
  mo: "molybdenum",
  "iron-ore": "iron ore",
  fe: "iron",
  bauxite: "bauxite",
  al: "aluminium",
  ree: "rare earths",
  w: "tungsten",
  sb: "antimony",
  sn: "tin",
  mn: "manganese",
  cr: "chromium",
  pgm: "platinum group metals",
};
export function countryName(code: string, locale: Locale): string {
  const row = COUNTRIES.find((c) => c.id === code);
  return (locale === "en" ? row?.name_en : row?.name_zh) ?? code;
}
export function metalName(code: AgentMetal, locale: Locale): string {
  return locale === "en" ? METAL_EN[code] : AGENT_METALS[code];
}

/** The choices an address gives; anything unknown, repeated or over the limit is dropped rather than refused. */
export function choicesOf(params: URLSearchParams): Choices {
  const list = <T extends string>(name: "country" | "metal", known: readonly string[]) =>
    [...new Set((params.get(name) ?? "").split(","))].filter((value) => known.includes(value)).slice(0, AGENT_BRIEF_MAX[name]) as T[];
  const at = Number(params.get("at"));
  return {
    countries: list("country", ALL_COUNTRIES),
    metals: list<AgentMetal>("metal", ALL_METALS),
    mode: params.get("mode") === "all" ? "all" : "selected",
    law: params.get("law") !== "0",
    at: (TIMES as readonly number[]).includes(at) ? (at as Time) : DEFAULT_CHOICES.at,
  };
}
/** The page's own address query for the choices: only what differs from the defaults. */
export function choicesSearch(c: Choices): string {
  const path = briefPath(c);
  const query = path.includes("?") ? path.slice(path.indexOf("?") + 1) : "";
  const parts = [query, c.at !== DEFAULT_CHOICES.at ? `at=${c.at}` : ""].filter(Boolean);
  return parts.length ? `?${parts.join("&")}` : "";
}
export const briefAddress = (base: string, c: Choices) => `${base}${briefPath(c)}`;
/** The RSS feed for the same countries, metals and picks-or-everything (TASK-1013): what the brief reads, as a feed. */
export function feedAddress(base: string, c: Choices): string {
  const query = [c.countries.length ? `country=${c.countries.join(",")}` : "", c.metals.length ? `metal=${c.metals.join(",")}` : ""].filter(Boolean);
  return `${base}${c.mode === "all" ? "/feed/all.xml" : "/feed.xml"}${query.length ? `?${query.join("&")}` : ""}`;
}

/** The one sentence a reader sends to their AI. */
export function sentence(c: Choices, words: AgentWords, locale: Locale, base: string): string {
  const places = c.countries.map((code) => countryName(code, locale));
  const metals = c.metals.map((code) => metalName(code, locale));
  const what = `${c.mode === "selected" ? words.whatNews : words.whatAll}${c.law ? words.whatLaws : ""}`;
  const time = c.at === 12 ? words.atNoon : c.at === 18 ? words.atEvening : fill(words.at, { h: c.at });
  let subject: string;
  if (locale === "en") {
    const on = [...places, ...metals];
    subject = on.length ? `${what} on ${on.join(words.join)}` : `${words.globalNews} ${what}`;
  } else {
    // 阿根廷、智利的铜、锂精选新闻 · 阿根廷的精选新闻 · 铜、锂的精选新闻 · 全球精选新闻
    const where = places.join(words.join),
      which = metals.join(words.join);
    subject = where && which ? `${where}的${which}${what}` : where || which ? `${where || which}的${what}` : `${words.globalNews}${what}`;
  }
  return fill(words.sentence, { time, url: briefAddress(base, c), what: subject });
}
