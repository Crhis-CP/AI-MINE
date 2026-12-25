// The laws that go with a list of news: what a search finds of them, and a country's.
import { fill, type Locale, localizedPath, navLabel } from "../i18n/locale.ts";
import { lawPath } from "../laws/address.ts";
import type { LawsFound } from "../laws/found.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Link } from "../parts/link.tsx";
import { Retry } from "../parts/retry.tsx";
import { Icon } from "../shell/icons.tsx";
import { lawSearchWords } from "./words.ts";

/** `laws` is null where they could not be read; `all` is the Chinese site path of the list they are the first of. */
export function LawsCard({ laws, all, locale }: { laws: LawsFound | null; all: string; locale: Locale }) {
  const words = lawSearchWords(locale);
  const to = (path: string) => localizedPath(path, locale);
  return (
    <section aria-label={navLabel("/policies", locale)} className="card my-4 px-4 py-1 text-[15px] leading-[22px]">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-[17px] font-bold leading-6 text-ink">
          {navLabel("/policies", locale)}
          {laws ? fill(words.count, { total: laws.total }) : ""}
        </h2>
        <Link to={to(all)} className={TEXT_BUTTON}>
          {words.all} <Icon name="chevronRight" size={16} />
        </Link>
      </div>
      {laws ? (
        <ul>
          {laws.items.map(({ id, headline, place, label, status }) => (
            <li key={id}>
              <Link to={to(lawPath(id))} className="press-row -mx-2 block rounded-tile px-2 py-2 text-ink hover:text-accent">
                <span lang={locale === "en" ? "zh-CN" : undefined}>{headline}</span>
                <span className="block text-[13px] leading-[18px] text-ink-4">
                  {place} · {label && <span lang={locale === "en" ? "zh-CN" : undefined}>{label} · </span>}
                  {status}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="flex flex-wrap items-center gap-x-3 text-ink-3">
          {words.failed}
          <Retry missing />
        </p>
      )}
    </section>
  );
}
