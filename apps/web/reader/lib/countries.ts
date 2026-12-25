// What a country is called: one name for each, on every list, filter and heading. The dictionary's names, except where
// its English is the formal one and too long for a chip or a row.
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import type { Locale } from "../i18n/locale.ts";

const SHORT_EN: Record<string, string> = { CD: "DR Congo" };

/** `place`: a code, or the Chinese name the site's data carries. One the dictionary does not know keeps what it came as. */
export function countryName(place: string, locale: Locale): string {
  const row = JURISDICTIONS.find(({ id, name_zh }) => id === place || name_zh === place);
  if (!row) return place;
  return locale === "en" ? (SHORT_EN[row.id] ?? row.name_en) : row.name_zh;
}

export type Place = { code: string; label: string; kind?: string };
/** Names places in the page's language; one the site has no name for keeps the one it came with. */
export function placeNamer(locale: Locale): (place: Place) => string {
  return ({ code, label }) => {
    const name = countryName(code, locale);
    return name === code ? label : name;
  };
}
