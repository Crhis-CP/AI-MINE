// A large entry in a card of its own: its name, what shows what is new, and then its lines. A major update finds its
// showcase by version, any other entry its film by its moment, which the reader copy never rewrites as it does the title;
// each keeps its own, and a later one never takes the place of an earlier (Owner 2026-11-21).
import type { ReactNode } from "react";
import { fill, type Locale } from "../i18n/locale.ts";
import { Opens } from "../parts/opens.tsx";
import { Wordmark } from "../shell/Wordmark.tsx";
import { Pipeline, type Station } from "./Pipeline.tsx";
import { Film } from "./player/Film.tsx";
import type { FilmReel } from "./player/types.ts";
import { type Release, releaseKey } from "./release.ts";
import { Showcase202611 } from "./Showcase202611.tsx";
import { dayOf, Inline, kindOf, Points, ReleaseBody } from "./text.tsx";
import type { ChangelogWords } from "./words.ts";

const isTestNotice = ({ kind, title }: Release) => kind === "公告" && title === "目前是测试版";
export const isFeature = (release: Release): boolean => release.kind === "重大更新" || isTestNotice(release);

/** A few lines stand under a showcase as they are; more are opened. */
const FEW = 5;

/** The lines that name a step of the pipeline ("**采集 按来源收**：…"), where it leads to ("出口：…"), and all others. */
function read(lines: string[]): { stations: Station[]; outlets: string[]; rest: string[] } {
  const stations: Station[] = [];
  const outlets: string[] = [];
  const rest = lines.filter((line) => {
    const station = /^\*\*(\S+)\s+(.+?)\*\*[：:]\s*(.+)$/.exec(line);
    if (station) stations.push({ name: station[1]!, kicker: station[2]!, text: station[3]! });
    const out = /^出口[：:]\s*(.+)$/.exec(line);
    if (out) outlets.push(...out[1]!.split(/[、,，]/).map((name) => name.trim()));
    return !station && !out;
  });
  return { stations, outlets, rest };
}

export function FeatureNotice({ release, film, locale, words }: { release: Release; film?: FilmReel; locale: Locale; words: ChangelogWords }) {
  const day = dayOf(release.date, locale);
  const { stations, outlets, rest } = read(release.body);
  const showcase =
    release.version === "2026.11" ? (
      <Showcase202611 locale={locale} words={words} />
    ) : (
      film && <Film script={film.script} data={film.data} id={`film-${releaseKey(release).replace(/\W/g, "")}`} locale={locale} />
    );
  return (
    <section className="card rounded-panel px-[18px] py-5 lg:px-7 lg:py-6">
      <header className="flex items-baseline justify-between gap-4 text-[13px] leading-[18px]">
        <span className="font-semibold text-hot">{kindOf(release, words)}</span>
        <span className="num text-ink-3">
          {day.label} {day.weekday}
          {release.time && (
            <>
              {" · "}
              <span>{release.time}</span>
            </>
          )}
        </span>
      </header>
      {/* The site's mark heads the major updates and the notice of the test version. */}
      {isFeature(release) && (
        <div className="mt-5">
          <Wordmark size={40} />
        </div>
      )}
      <h2 className="mt-3 text-balance text-[22px] font-bold leading-[30px] lg:text-[34px] lg:leading-[43px]">{release.title}</h2>
      {isTestNotice(release) && <Beats names={words.beats} />}
      {showcase ? (
        <Shown lines={rest} words={words}>
          {showcase}
        </Shown>
      ) : (
        <ReleaseBody lines={rest} className="mt-4 text-[17px] leading-[29px]" />
      )}
      {stations.length > 0 && <Pipeline stations={stations} outlets={outlets} words={words} />}
    </section>
  );
}

/** The first line leads, the showcase follows, then every change as a list. */
function Shown({ lines: [lead, ...rest], words, children }: { lines: string[]; words: ChangelogWords; children: ReactNode }) {
  const list = <Points lines={rest} className="max-w-[46em] pt-1 text-[15px] leading-[25px] text-ink-2" />;
  return (
    <>
      {lead && (
        <p className="mt-3 max-w-[42em] text-[17px] leading-[29px] text-ink-2">
          <Inline text={lead} />
        </p>
      )}
      {children}
      {rest.length > FEW ? (
        <Opens name="changes" label={fill(words.allChanges, { count: rest.length })} className="mt-5">
          {list}
        </Opens>
      ) : (
        rest.length > 0 && <div className="mt-5">{list}</div>
      )}
    </>
  );
}

/** How far the test version has come: a line that draws itself from one step to the next. */
function Beats({ names }: { names: string[] }) {
  return (
    <ol className="mt-6 grid max-w-[560px] grid-cols-3">
      {names.map((name, i) => (
        <li key={name} className="relative text-center text-[15px] font-semibold leading-[22px]">
          {i > 0 && <span aria-hidden="true" className="bar-grow absolute right-1/2 top-1.5 h-0.5 w-full bg-accent" />}
          <span aria-hidden="true" className={`pop-in relative mx-auto mb-2 block size-3.5 rounded-full ${i === names.length - 1 ? "bg-hot" : "bg-accent"}`} />
          {name}
        </li>
      ))}
    </ol>
  );
}
