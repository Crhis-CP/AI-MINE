// One other report of the same thing, in the list a card or an article opens: its title over who it is from, and the
// original beside them. And how more of them come.
import { flushSync } from "react-dom";
import type { z } from "zod";
import type { V3GroupReports } from "@amp/contracts/http/v3";
import { shortSourceName } from "../../app/lib/format.ts";
import { type Locale, localizedPath } from "../i18n/locale.ts";
import { Icon } from "../shell/icons.tsx";
import { Link } from "./link.tsx";

export type Report = z.infer<typeof V3GroupReports>["reports"][number];

/**
 * Makes `change`, which brings rows to a list in `area`, at once. Where a button there asked for them, which now goes or
 * moves on, the keyboard goes on with the first of them; the page itself does not move.
 */
export function bring(area: Element | null, change: () => void): void {
  const links = () => area?.querySelectorAll<HTMLElement>("li a") ?? [];
  const before = links().length;
  const pressed = area?.querySelector("button:focus");
  flushSync(change);
  if (pressed) links()[before]?.focus({ preventScroll: true });
}

export function OtherReport({ report, read, words, locale }: { report: Report; read: boolean; words: { read: string; openOriginal: string }; locale: Locale }) {
  return (
    <li className="flex items-center gap-1">
      <Link
        to={localizedPath(`/items/${report.id}`, locale)}
        className={`min-w-0 flex-1 py-2.5 text-[15px] leading-[22px] hover:text-accent ${read ? "text-ink-3" : "text-ink"}`}
      >
        <span lang={locale === "en" ? "zh-CN" : undefined}>{report.title}</span>
        <span className="block text-[13px] leading-[18px] text-ink-4">
          {shortSourceName(report.publisher.name)}
          {read && ` · ${words.read}`}
        </span>
      </Link>
      <a
        href={report.original_url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={words.openOriginal}
        className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-ink-4 hover:text-accent"
      >
        <Icon name="external" size={16} />
      </a>
    </li>
  );
}
