// The top of the hot list when the film was recorded, with the rule that admits events. Without the figure the block
// names the rule only, with no number at all. The number is said as the top of the list, not as all that qualify: the
// list the recording read is capped.
import { fill } from "../../i18n/locale.ts";
import type { FilmWords } from "../player/words.ts";
import type { FilmHot } from "./types.ts";

export function HotCount({ hot, words }: { hot: FilmHot | null; words: FilmWords }) {
  const [before, after] = words.topOfList.split("{count}");
  return (
    <>
      {hot && (
        <p className="text-[15px] leading-[22px] text-ink-2">
          {before}
          <span className="num mx-0.5 inline-block text-[44px] font-bold leading-[48px] text-hot">{hot.count}</span>
          {after}
        </p>
      )}
      <p className="mt-2 text-[13px] leading-5 text-ink-3">{fill(words.hotRule, { hours: hot?.windowHours ?? 72 })}</p>
    </>
  );
}
