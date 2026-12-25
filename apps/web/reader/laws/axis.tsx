// The days a set of rules changed, in a row (TASK-1071): a bead a day, as large as the number of rules, and today with
// one of its own. The row turns the table under it; what stands at another place is said under it while it is pointed at.
import type { CSSProperties } from "react";
import { ScrubPlot, ScrubTip, type useScrub } from "../parts/scrub.tsx";
import { type AxisPlace, axisLabels } from "./model.ts";
import { useLawView } from "./view.tsx";

/** A bead's area goes with the number of rules, up to where the largest would touch. */
const across = (rules: number) => (rules ? Math.min(24, 6.5 * Math.sqrt(rules)) : 9).toFixed(1);

/** `read` is the place whose rules the table shows, `chosen` the one it was last turned to and let go on. */
export function Axis({ places, chosen, read, scrub }: { places: AxisPlace[]; chosen: number; read: number; scrub: ReturnType<typeof useScrub> }) {
  const { words, date } = useLawView();
  const today = places.findIndex((place) => place.today);
  // Always with its year: the row spans several.
  const said = (place: AxisPlace) =>
    place.rules
      ? `${date(place.date)} · ${(place === places[0] ? words.laidDownThen : place.date > places[today]!.date ? words.changeThen : words.changedThen)(place.rules)}`
      : words.today;
  // Also of the day the table is turned to: deep in it, the heading that names the day is far above.
  const pointed = scrub.at === null ? null : places[scrub.at]!;
  return (
    <ScrubPlot scrub={scrub} label={words.axis} said={said(places[scrub.now]!)} className="law-axis">
      {places.map(({ date: on, rules, x }, i) => (
        <i
          key={on}
          style={{ "--x": x, "--d": across(rules) } as CSSProperties}
          data-begun={i <= read ? "" : undefined}
          data-read={i === read ? "" : undefined}
          data-open={i >= today ? "" : undefined}
        />
      ))}
      {/* The words stay as they are while a hand moves along the row, and settle with it. */}
      {axisLabels(places, chosen, (place) => (place.today ? words.today : date(place.date))).map(({ place, text, wide, phone, desk }) => (
        <span
          key={place}
          aria-hidden="true"
          className={`num ${phone ? (desk ? "" : "lg:hidden") : "hidden lg:block"}`}
          style={{ "--x": places[place]!.x, "--w": `${wide}px` } as CSSProperties}
          data-read={place === read ? "" : undefined}
          data-open={place === today ? "" : undefined}
        >
          {text}
        </span>
      ))}
      {/* Under its bead: the row stands at the very top of the screen while the table is read. */}
      <ScrubTip x={pointed ? pointed.x : null} top="60px" below>
        {pointed && said(pointed)}
      </ScrubTip>
    </ScrubPlot>
  );
}
