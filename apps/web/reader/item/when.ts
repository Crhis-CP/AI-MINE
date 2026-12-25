// The moment a report was published or collected, as a reader says it: "10月4日 08:40", "Oct 4, 08:40", in Beijing time and
// with its year only where that is in question.
import { beijingDate, beijingTime } from "../../app/lib/format.ts";
import type { Locale } from "../i18n/locale.ts";
import { dayLabel } from "../lib/dates.ts";

const today = () => beijingDate(new Date().toISOString());
export const dayOf = (date: string, locale: Locale): string => dayLabel(date, today(), locale === "en");
export const momentOf = (iso: string, locale: Locale): string => `${dayOf(beijingDate(iso), locale)}${locale === "en" ? "," : ""} ${beijingTime(iso)}`;
