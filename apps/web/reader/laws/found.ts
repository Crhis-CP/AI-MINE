// The laws another page names in passing, the first of what their own list finds, in the page's language.
import type { LawListed } from "@amp/contracts/http/laws";
import type { Locale } from "../i18n/locale.ts";
import { placeName } from "./model.ts";
import { lawWords } from "./words.ts";

/** Its own name only where the headline is not that. */
const lawFound = ({ id, headline, label, place, status }: LawListed, locale: Locale) => ({
  id,
  headline,
  label: label === headline ? null : label,
  place: placeName(place, locale === "en"),
  status: lawWords(locale).status[status],
});
export type LawsFound = { total: number; items: ReturnType<typeof lawFound>[] };
export const lawsFound = ({ total, items }: { total: number; items: LawListed[] }, locale: Locale): LawsFound => ({
  total,
  items: items.map((law) => lawFound(law, locale)),
});
