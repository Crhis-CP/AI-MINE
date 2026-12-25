// The way back at the head of a page that is read by itself: one button for every such page, under one word. Opened from
// a link that someone sent, the page has nothing before it; the button then leads into its section, and names it.
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { useEntrance } from "../../shared/hydration.ts";
import { localeOf, localizedPath, navLabel, type Section, wordsFor } from "../i18n/locale.ts";
import { cameFromSite, useBack } from "../lib/back.ts";
import { Icon } from "../shell/icons.tsx";
import { Link } from "./link.tsx";

const BACK = { zh: "返回", en: "Back" } as const;

/** `to`: the section or list this page belongs to, as a Chinese site path; `name` is what to call it, for all but a section or where that name does not do. */
export type Parent = { to: Section; name?: string } | { to: string; name: string };
export function BackButton({ to, name, className = "" }: Parent & { className?: string }) {
  const locale = localeOf(useLocation().pathname);
  const parent = localizedPath(to, locale);
  const back = useBack(parent);
  // A page met as a document of its own was, as a rule, opened from outside; its first sight says so already.
  const [came, setCame] = useState(useEntrance());
  useEffect(() => setCame(cameFromSite()), []);
  return (
    <Link
      to={parent}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        back();
      }}
      className={`press -ml-2 inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-full px-2 text-[15px] text-ink-2 hover:text-ink ${className}`}
    >
      <Icon name="arrowLeft" size={17} className="shrink-0" />
      <span className="truncate">{came ? BACK[locale] : (name ?? (to === "/" ? wordsFor(locale).homeLabel : navLabel(to, locale)))}</span>
    </Link>
  );
}
