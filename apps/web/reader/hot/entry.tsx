// The entries of the ranking: the first with its day of heat, the next two beside it, and a row for each of the rest. The
// whole card opens the event; what is said of it is in the words of the ranking on 全部动态 (feed/hot.tsx).
import { shortSourceName } from "../../shared/format.ts";
import { rankColor } from "../feed/hot.tsx";
import { type Locale, localizedPath } from "../i18n/locale.ts";
import { IntentLink } from "../parts/link.tsx";
import { Swap } from "../parts/motion.tsx";
import { Icon } from "../shell/icons.tsx";
import { HeatDay, HeatLine, hasLine } from "./heat.tsx";
import type { HotEntry } from "./read.server.ts";
import type { HotWords } from "./words.ts";

type Props = { entry: HotEntry; words: HotWords; locale: Locale };

const CARD = "press-row relative flex flex-col rounded-panel bg-surface px-[18px] shadow-[var(--shadow-card)]";
const TONE = { surge: "bg-hot-soft text-hot", new: "bg-accent-soft text-accent", rising: "bg-amber-soft text-amber-ink" };

export function Badge({ kind, words }: { kind: keyof typeof TONE; words: HotWords }) {
  return (
    <span title={words.badgeMeans[kind]} className={`whitespace-nowrap rounded-full px-1.5 text-[13px] font-semibold leading-[18px] ${TONE[kind]}`}>
      {words.badge[kind]}
    </span>
  );
}

/** Against six hours before (TASK-0931); nothing while the sources are behind, or where a badge has said that it is new. */
function Change({ entry: { trend, trendPct, badges }, words }: { entry: HotEntry; words: HotWords }) {
  if (trend === "unknown") return null;
  if (trend === "new" || trendPct === null)
    return badges.includes("new") ? null : <span className="text-[13px] font-semibold leading-[18px] text-accent">{words.entered}</span>;
  const percent = Math.round(Math.abs(trendPct));
  if (trend === "up")
    return (
      <span title={words.up} className="num inline-flex items-center gap-1 text-[13px] font-semibold leading-[18px] text-hot">
        <Icon name="trendUp" size={14} strokeWidth={2.2} />
        <span className="sr-only">{words.upBy(percent)}</span>
        <span aria-hidden="true">{percent}%</span>
      </span>
    );
  return (
    <span title={trend === "flat" ? words.flatMeans : words.downMeans} className="inline-flex items-center gap-1 text-[13px] leading-[18px] text-ink-4">
      <Icon name={trend === "flat" ? "minus" : "trendDown"} size={14} strokeWidth={2.2} />
      {words[trend]}
    </span>
  );
}

function Heat({ entry, words, className }: { entry: HotEntry; words: HotWords; className: string }) {
  const heat = Math.round(entry.heat);
  return (
    <span title={words.heatIndex} className="whitespace-nowrap text-[13px] leading-[18px] text-ink-4">
      <span className={`num text-ink ${className}`}>
        <Swap id={heat} roll>
          {heat}
        </Swap>
      </span>{" "}
      {words.heat}
    </span>
  );
}

function Title({ entry, locale }: { entry: HotEntry; locale: Locale }) {
  return (
    <IntentLink
      to={localizedPath(`/story/${entry.story.publicId}`, locale)}
      className="feed-title after:absolute after:inset-0 after:content-[''] hover:text-accent"
    >
      {entry.story.title}
    </IntentLink>
  );
}

/** Its place, what is remarkable about it, and how it moved. */
function Head({ entry, words }: { entry: HotEntry; words: HotWords }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2">
      <span aria-label={words.rank(entry.rank)} role="img" className={`num mr-1 text-[22px] font-bold leading-7 ${rankColor(entry.rank - 1)}`}>
        {entry.rank}
      </span>
      {entry.badges.map((kind) => (
        <Badge key={kind} kind={kind} words={words} />
      ))}
      <span className="ml-auto flex">
        <Change entry={entry} words={words} />
      </span>
    </div>
  );
}

const contentLang = (locale: Locale) => (locale === "en" ? "zh-CN" : undefined);

export function Lead({ entry, words, locale }: Props) {
  const line = hasLine(entry.spark);
  const names = entry.sourceNames.slice(0, 2).map(shortSourceName);
  const [named, inAll] = words.outlets(names, entry.sourceCount);
  const figure = <Heat entry={entry} words={words} className="text-[34px] font-bold leading-[41px]" />;
  return (
    <article data-glide={entry.story.publicId} className={`${CARD} h-full py-5 lg:px-7 lg:py-6`}>
      <Head entry={entry} words={words} />
      <div className={`mt-2.5 grid gap-x-8 gap-y-5 ${line ? "xl:grid-cols-[minmax(0,1fr)_minmax(0,0.75fr)]" : ""}`}>
        <div lang={contentLang(locale)}>
          <h2 className="text-pretty text-[22px] font-bold leading-[30px] text-ink">
            <Title entry={entry} locale={locale} />
          </h2>
          {entry.summary && <p className="mt-2.5 line-clamp-3 text-[15px] leading-[25px] text-ink-3">{entry.summary}</p>}
          {entry.latest && (
            <p className="mt-2.5 line-clamp-2 text-[15px] leading-[25px] text-ink-2">
              <b lang={locale} className="mr-2 font-semibold text-accent">
                {words.latest}
              </b>
              {entry.latest}
            </p>
          )}
        </div>
        {line && (
          <HeatDay spark={entry.spark} words={words}>
            {figure}
          </HeatDay>
        )}
      </div>
      <div className="mt-auto flex flex-wrap items-end justify-between gap-x-6 gap-y-2 pt-5">
        {/* Two names may be wider than a phone and wrap; the counts stay whole. */}
        <p className="min-w-0 text-[13px] leading-[18px] text-ink-4">
          {names.length ? (
            <>
              <span lang={contentLang(locale)} className="text-ink-3">
                {named}
              </span>{" "}
              <span className="whitespace-nowrap">{inAll}</span>
            </>
          ) : (
            words.sources(entry.sourceCount)
          )}
          <span className="whitespace-nowrap"> · {words.voices(entry.participantCount)}</span>
        </p>
        {!line && figure}
      </div>
    </article>
  );
}

export function Runner({ entry, words, locale }: Props) {
  return (
    <article data-glide={entry.story.publicId} className={`${CARD} h-full py-[18px] lg:px-[22px] lg:py-5`}>
      <Head entry={entry} words={words} />
      <div lang={contentLang(locale)}>
        <h2 className="mt-2 line-clamp-2 text-pretty text-[17px] font-bold leading-[26px] text-ink">
          <Title entry={entry} locale={locale} />
        </h2>
        {entry.summary && <p className="mt-1.5 line-clamp-2 text-[15px] leading-6 text-ink-3 lg:line-clamp-1">{entry.summary}</p>}
      </div>
      <div className="mt-auto flex flex-wrap items-end justify-between gap-x-4 gap-y-1.5 pt-3">
        <p className="text-[13px] leading-[22px] text-ink-4">
          <span className="whitespace-nowrap">{words.sources(entry.sourceCount)}</span>
          <span className="whitespace-nowrap"> · {words.voices(entry.participantCount)}</span>
        </p>
        <span className="ml-auto flex items-end gap-3">
          <HeatLine spark={entry.spark} />
          <Heat entry={entry} words={words} className="text-[22px] font-bold leading-7" />
        </span>
      </div>
    </article>
  );
}

export function HotRow({ entry, words, locale }: Props) {
  return (
    <li
      data-glide={entry.story.publicId}
      className="press-row relative grid grid-cols-[26px_minmax(0,1fr)] gap-x-3 px-[18px] py-3.5 lg:grid-cols-[26px_minmax(0,1fr)_max-content_104px_96px] lg:items-center lg:gap-x-6 lg:px-[22px]"
    >
      <span aria-label={words.rank(entry.rank)} role="img" className={`num text-[17px] font-bold leading-[26px] ${rankColor(entry.rank - 1)}`}>
        {entry.rank}
      </span>
      <div className="min-w-0">
        <h2 className="text-pretty text-[17px] font-bold leading-[26px] text-ink">
          <span lang={contentLang(locale)}>
            <Title entry={entry} locale={locale} />
          </span>
          {entry.badges.map((kind) => (
            <span key={kind} className="ml-2 inline-flex align-[2px]">
              <Badge kind={kind} words={words} />
            </span>
          ))}
        </h2>
        {entry.summary && (
          <p lang={contentLang(locale)} className="mt-0.5 line-clamp-2 text-[15px] leading-6 text-ink-3 lg:line-clamp-1">
            {entry.summary}
          </p>
        )}
      </div>
      <div className="contents max-lg:col-start-2 max-lg:mt-1.5 max-lg:flex max-lg:items-center max-lg:gap-x-3">
        <span className="whitespace-nowrap text-[13px] leading-[18px] text-ink-4">{words.sources(entry.sourceCount)}</span>
        <span className="max-lg:hidden">
          <HeatLine spark={entry.spark} />
        </span>
        <span className="flex items-center gap-x-3 max-lg:ml-auto lg:flex-col lg:items-end">
          <Heat entry={entry} words={words} className="text-[17px] font-semibold leading-6" />
          <Change entry={entry} words={words} />
        </span>
      </div>
    </li>
  );
}
