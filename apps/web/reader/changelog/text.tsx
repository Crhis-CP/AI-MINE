// What an entry says, as it is written, and how its kind and its day are named in the page's language.
import { beijingWeekday } from "../../shared/format.ts";
import type { Locale } from "../i18n/locale.ts";
import type { Release } from "./release.ts";
import type { ChangelogWords } from "./words.ts";

/** Entries carry a little Markdown: **bold** runs. */
export function Inline({ text }: { text: string }) {
  return text.split(/\*\*(.+?)\*\*/g).map((part, i) =>
    i % 2 ? (
      <b key={part} className="font-semibold text-ink">
        {part}
      </b>
    ) : (
      part
    ),
  );
}

export function Points({ lines, className = "" }: { lines: string[]; className?: string }) {
  return (
    <ul className={`space-y-1.5 ${className}`}>
      {lines.map((line) => (
        <li key={line} className="relative pl-4 before:absolute before:left-0 before:top-[0.7em] before:size-1 before:rounded-full before:bg-ink-4">
          <Inline text={line} />
        </li>
      ))}
    </ul>
  );
}

/** An entry's lines in their order: paragraphs, and lists of those that begin with "- ". */
export function ReleaseBody({ lines, className }: { lines: string[]; className: string }) {
  const blocks: Array<string | string[]> = [];
  for (const line of lines) {
    const last = blocks.at(-1);
    if (!line.startsWith("- ")) blocks.push(line);
    else if (Array.isArray(last)) last.push(line.slice(2));
    else blocks.push([line.slice(2)]);
  }
  return (
    <div className={`max-w-[46em] space-y-2 text-ink-2 ${className}`}>
      {blocks.map((block) =>
        Array.isArray(block) ? (
          <Points key={block[0]} lines={block} />
        ) : (
          <p key={block}>
            <Inline text={block} />
          </p>
        ),
      )}
    </div>
  );
}

/** "重大更新 2.0". */
export const kindOf = ({ kind, version }: Release, words: ChangelogWords): string => (version ? `${words.kinds[kind]} ${version}` : words.kinds[kind]);

/** "2026 年 11 月 15 日" and "周日", or "Nov 15, 2026" and "Sun". */
export function dayOf(date: string, locale: Locale): { label: string; weekday: string } {
  if (locale === "zh") {
    const [y, m, d] = date.split("-").map(Number);
    return { label: `${y} 年 ${m} 月 ${d} 日`, weekday: beijingWeekday(date).replace("星期", "周") };
  }
  const written = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en", { ...options, timeZone: "UTC" }).format(new Date(date));
  return { label: written({ month: "short", day: "numeric", year: "numeric" }), weekday: written({ weekday: "short" }) };
}
