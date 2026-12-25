// What the 2026.11 update brought (Owner 2026-11-06: the news map leads, and the notice shows what is new instead of
// listing it). The map is the home page's own, so its circles are today's real counts and lead to a country's news; the
// tiles under it draw small sketches of the pages, never real articles or prices. Then every change stands there as the
// old and the new screen of the same page.
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { type Locale, localizedPath } from "../i18n/locale.ts";
import { useSeen } from "../lib/seen.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { IntentLink } from "../parts/link.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { Icon } from "../shell/icons.tsx";
import { BeforeAfter, type Comparison } from "./BeforeAfter.tsx";
import type { HomeMap } from "./HomeMap.tsx";
import type { ChangelogWords } from "./words.ts";
import logoBefore from "./compare-202611/logo-before.webp?url&no-inline";
import logoAfter from "./compare-202611/logo-after.webp?url&no-inline";
import homeBefore from "./compare-202611/home-before.webp?url&no-inline";
import homeAfter from "./compare-202611/home-after.webp?url&no-inline";
import allBefore from "./compare-202611/all-before.webp?url&no-inline";
import allAfter from "./compare-202611/all-after.webp?url&no-inline";
import itemBefore from "./compare-202611/item-before.webp?url&no-inline";
import itemAfter from "./compare-202611/item-after.webp?url&no-inline";
import storylineBefore from "./compare-202611/storyline-before.webp?url&no-inline";
import storylineAfter from "./compare-202611/storyline-after.webp?url&no-inline";
import policiesBefore from "./compare-202611/policies-before.webp?url&no-inline";
import policiesAfter from "./compare-202611/policies-after.webp?url&no-inline";
import metalsBefore from "./compare-202611/metals-before.webp?url&no-inline";
import metalsAfter from "./compare-202611/metals-after.webp?url&no-inline";
import moreBefore from "./compare-202611/more-before.webp?url&no-inline";
import moreAfter from "./compare-202611/more-after.webp?url&no-inline";

let loaded: typeof HomeMap | undefined;
/**
 * The home page's map, fetched when the reader comes near it: with all it needs it weighs more than this page's own
 * scripts, and most readers never come this far down. Where it could not be fetched, the next time they come it is
 * asked for again.
 */
function NewsMap({ locale }: { locale: Locale }) {
  const place = useRef<HTMLDivElement>(null);
  const [Shown, show] = useState(() => loaded);
  useEffect(() => {
    if (Shown) return;
    const near = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !import.meta.env.SSR)
          import("./HomeMap.tsx").then(
            (module) => {
              loaded = module.HomeMap;
              show(() => loaded);
            },
            () => {},
          );
      },
      { rootMargin: "100%" },
    );
    near.observe(place.current!);
    return () => near.disconnect();
  }, [Shown]);
  return (
    <div ref={place} className="min-w-0 noscript:hidden">
      {Shown ? (
        <Shown locale={locale} />
      ) : (
        // As high as the card that comes: its margins, the land, and the words round it, with the countries' buttons for a finger.
        <div className="skeleton rounded-panel px-[18px] py-[18px] lg:px-[22px] lg:py-5">
          <div className="mb-[304px] aspect-[360/142] [@media(hover:hover)_and_(pointer:fine)]:mb-20" />
        </div>
      )}
    </div>
  );
}

const after = (ms: number): CSSProperties => ({ animationDelay: `${ms}ms` });

/** Something new: a sketch of it, what it is, and the way there. The whole tile leads there. */
function Tile({ told: [title, text, action], to, children }: { told: string[]; to: string; children: ReactNode }) {
  const sketch = useSeen<HTMLDivElement>();
  return (
    <li className="press-row relative flex flex-col rounded-control bg-bg-sunk p-[18px]">
      <div ref={sketch} className="mb-4 min-h-[88px] text-accent" aria-hidden="true">
        {children}
      </div>
      <h4 className="text-[17px] font-semibold leading-[22px]">{title}</h4>
      <p className="mt-1.5 flex-1 text-[15px] leading-[23px] text-ink-2">{text}</p>
      <IntentLink to={to} className={`feed-title mt-1 self-start ${TEXT_BUTTON} after:absolute after:inset-0`}>
        {action} <Icon name="chevronRight" size={16} />
      </IntentLink>
    </li>
  );
}

/** The nine categories arriving one by one. */
const Categories = ({ names }: { names: string[] }) => (
  <div className="flex flex-wrap gap-1.5">
    {names.map((name, i) => (
      <span key={name} className="pop-in rounded-full bg-accent-soft px-2 py-0.5 text-[13px] font-semibold leading-[18px]" style={after(i * 60)}>
        {name}
      </span>
    ))}
  </div>
);

const SKETCH = { viewBox: "0 0 200 72", className: "h-[88px]", fill: "none", stroke: "currentColor" } as const;

/** An event: its developments one under the other, on a line that draws itself. */
const Storyline = () => (
  <svg {...SKETCH} aria-hidden="true">
    <path d="M20 14 V58" pathLength={1} className="draw-in" strokeWidth={2} />
    {[100, 82, 132].map((width, i) => (
      <g key={width} transform={`translate(20 ${14 + i * 22})`} fill="currentColor" stroke="none">
        <circle r={5} className="pop-in" style={after(i * 200)} />
        <rect x={14} y={-5} width={width} height={10} rx={3} opacity={i === 2 ? 0.85 : 0.25} />
      </g>
    ))}
  </svg>
);

/** Two versions of a clause: what went is struck through, what came is underlined. */
const Compare = () => (
  <svg {...SKETCH} aria-hidden="true">
    {[2, 106].map((x) => (
      <g key={x} transform={`translate(${x} 0)`}>
        <rect y={4} width={92} height={64} rx={5} opacity={0.35} />
        <path d="M10 20h60M10 34h72M10 48h48" opacity={0.25} strokeWidth={3} strokeLinecap="round" />
      </g>
    ))}
    <path d="M12 34h72" pathLength={1} className="draw-in stroke-hot" strokeWidth={1.6} />
    <path d="M116 52h48" pathLength={1} className="draw-in" strokeWidth={1.6} style={after(260)} />
  </svg>
);

/** A metal's card: the line of its price, and what a held quote says. */
const MetalCard = ({ held }: { held: string }) => (
  <div className="relative max-w-[244px]">
    <svg {...SKETCH} aria-hidden="true">
      <rect x={2} y={4} width={196} height={64} rx={6} opacity={0.35} />
      <rect x={12} y={14} width={46} height={9} rx={3} fill="currentColor" stroke="none" opacity={0.85} />
      <path d="M12 58 L42 50 L70 54 L98 42 L126 46 L154 34 L186 38" pathLength={1} className="draw-in" strokeWidth={2} />
    </svg>
    <span className="fade-late absolute right-3 top-3 rounded-full bg-hot px-2 text-[13px] font-semibold leading-5 text-white">{held}</span>
  </div>
);

const desktop = { width: 1200, height: 690 };
/** Same page, same demo data and same viewport in the release of 2026-10-29 and in 2026.11. `side`: how wide the two stand beside each other. */
const CHANGES: Array<{ name: keyof ChangelogWords["changes"]; image: Comparison; side?: string }> = [
  { name: "logo", image: { before: logoBefore, after: logoAfter, width: 600, height: 200 }, side: "min-w-0" },
  { name: "home", image: { before: homeBefore, after: homeAfter, ...desktop } },
  { name: "all", image: { before: allBefore, after: allAfter, ...desktop } },
  { name: "item", image: { before: itemBefore, after: itemAfter, ...desktop } },
  { name: "storyline", image: { before: storylineBefore, after: storylineAfter, ...desktop } },
  { name: "policies", image: { before: policiesBefore, after: policiesAfter, ...desktop } },
  { name: "metals", image: { before: metalsBefore, after: metalsAfter, ...desktop } },
  { name: "more", image: { before: moreBefore, after: moreAfter, width: 780, height: 1688 }, side: "max-w-[460px]" },
];

const TITLE = "text-[22px] font-semibold leading-7";

export function Showcase202611({ locale, words }: { locale: Locale; words: ChangelogWords }) {
  const to = (path: string) => localizedPath(path, locale);
  return (
    <section className="mt-6" aria-label={words.highlights}>
      <div className="@container rounded-[18px] bg-accent-soft/50 p-3 lg:p-5">
        <div className="grid gap-5 @min-[680px]:grid-cols-[minmax(0,17em)_minmax(0,1fr)] @min-[680px]:items-center">
          <div className="px-1.5 pt-1.5 lg:p-0">
            <p className="text-[13px] font-semibold leading-[18px] text-hot">{words.star}</p>
            <h3 className={`mt-1 ${TITLE}`}>{words.map}</h3>
            <p className="mt-1 text-[17px] font-semibold leading-[25px] text-ink-2">{words.mapLead}</p>
            <p className="mt-2 text-[15px] leading-[25px] text-ink-2">{words.mapText}</p>
            <IntentLink to={to("/")} className={`${ACTION} mt-4 bg-accent text-accent-contrast`}>
              {words.toMap}
            </IntentLink>
          </div>
          <NewsMap locale={locale} />
        </div>
      </div>
      <ul className="mt-4 grid gap-4 sm:grid-cols-2">
        <Tile told={words.categories} to={to("/all")}>
          <Categories names={words.nine} />
        </Tile>
        <Tile told={words.storyline} to={to("/hot")}>
          <Storyline />
        </Tile>
        <Tile told={words.laws} to={to("/policies")}>
          <Compare />
        </Tile>
        <Tile told={words.metals} to={to("/metals")}>
          <MetalCard held={words.held} />
        </Tile>
      </ul>
      <section className="@container mt-8" aria-label={words.beforeAfter}>
        <h3 className={TITLE}>{words.beforeAfter}</h3>
        <p className="mt-2 text-[15px] leading-[23px] text-ink-2">{words.beforeAfterText}</p>
        <ol className="mt-5 space-y-7">
          {CHANGES.map(({ name, image, side }) => {
            const { title, text } = words.changes[name];
            return (
              <li key={name} className="grid items-start gap-3 @min-[680px]:grid-cols-[minmax(0,15em)_minmax(0,1fr)] @min-[680px]:gap-5">
                <div>
                  <h4 className="text-[17px] font-semibold leading-[22px]">{title}</h4>
                  <p className="mt-1 text-[15px] leading-[23px] text-ink-2">{text}</p>
                </div>
                <div className={side}>
                  <BeforeAfter value={image} label={title} side={!!side} words={words} />
                </div>
              </li>
            );
          })}
        </ol>
      </section>
    </section>
  );
}
