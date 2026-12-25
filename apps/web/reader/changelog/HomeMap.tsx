// The home page's news map on the changelog, where the 2026.11 update shows it.
import { Places } from "../home/places.tsx";
import { HomeViewProvider } from "../home/view.tsx";
import type { Locale } from "../i18n/locale.ts";

/** The map names no day, so it needs none to count from. */
export const HomeMap = ({ locale }: { locale: Locale }) => (
  <HomeViewProvider locale={locale} today="">
    <Places selected={null} local={false} />
  </HomeViewProvider>
);
