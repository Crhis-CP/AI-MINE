// The first five of the hot ranking (TASK-1043), beside the list on a wide screen; phones have the ranking one tap away in
// the switch above. Heat and trend are the site's web form only (AC-OUT-22): the page reads them from /api/site/hot.
import { type HotEntry, hotPath, rankColor, TrendMark } from "../feed/hot.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { IntentLink } from "../parts/link.tsx";
import { Icon } from "../shell/icons.tsx";
import { Aside, ROW_LINK } from "./coming.tsx";
import { useHomeView } from "./view.tsx";

export function Trending({ entries }: { entries: HotEntry[] }) {
  const { words, feed, contentLang, to } = useHomeView();
  return (
    <Aside
      id="trending"
      title={words.hot}
      className="hidden lg:block"
      end={
        <IntentLink to={to("/hot")} className={`${TEXT_BUTTON} !-my-2.5`}>
          {words.fullRanking} <Icon name="chevronRight" size={16} />
        </IntentLink>
      }
    >
      {entries.length === 0 ? (
        <p className="mt-2 text-[15px] leading-[22px] text-ink-3">{feed.hotEmpty}</p>
      ) : (
        <ol className="mt-1.5">
          {entries.map((entry, i) => (
            <li key={entry.rank}>
              <IntentLink to={to(hotPath(entry))} className={`${ROW_LINK} group grid grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-x-3.5 py-[9px]`}>
                <span className={`num text-center text-[17px] font-bold leading-6 ${rankColor(i)}`}>{entry.rank}</span>
                <span lang={contentLang} className="text-pretty text-[15px] font-semibold leading-[22px] text-ink transition-colors group-hover:text-accent">
                  {entry.title}
                </span>
                <span className="flex items-center gap-1.5 text-[13px] text-ink-4">
                  {entry.heat > 0 && (
                    <span title={feed.heatIndex}>
                      <span className="sr-only">{feed.heat} </span>
                      <span className="num text-[15px] font-semibold text-ink-2">{Math.round(entry.heat)}</span>
                    </span>
                  )}
                  <TrendMark trend={entry.trend} words={feed} />
                </span>
              </IntentLink>
            </li>
          ))}
        </ol>
      )}
    </Aside>
  );
}
