// The words of the film's current scene: HTML over the canvas, in the reader's language, placed with the
// scene's own layout functions and moved by the scene as it plays (data-k). Hidden from screen readers: they get the
// storyboard on the page, which carries the same scenes, figures and links.
import { type CSSProperties, Fragment } from "react";
import { fill, type Locale, localizedPath } from "../../i18n/locale.ts";
import { countryName } from "../../lib/countries.ts";
import { Link } from "../../parts/link.tsx";
import { priceWord } from "../blocks/format.ts";
import type { FilmData } from "../blocks/types.ts";
import { columns, countArea, feedRows, frame, trendBox } from "./scenes.ts";
import type { Scene, Script } from "./types.ts";
import type { FilmWords } from "./words.ts";

const at = (x: number, y: number, w?: number): CSSProperties => ({ left: x, top: y, width: w });

export function Overlay({
  script,
  scene,
  data,
  w,
  h,
  locale,
  words,
  onLeave,
}: {
  script: Script;
  scene: Scene;
  data: FilmData;
  w: number;
  h: number;
  locale: Locale;
  words: FilmWords;
  onLeave: () => void;
}) {
  const say = (text: string) => priceWord(text, locale);
  const { m } = frame(w, h);
  /** In the margin under the scene. */
  const foot = Math.max(2, (m - 20) / 2);
  const heading = (
    <p className="pl-heading" style={at(m, m, w - 2 * m)}>
      {scene.heading[locale]}
    </p>
  );
  const sketch = (
    <span data-k="sketch" className="pl-tag" style={{ left: m, bottom: foot }}>
      {words.sketch}
    </span>
  );
  switch (scene.kind) {
    case "title":
      return (
        <div className="pl-center">
          <p data-k="kicker" className="pl-kicker">
            {scene.heading[locale]}
          </p>
          <p data-k="title" className="pl-title">
            {script.title[locale]}
          </p>
        </div>
      );
    case "feed": {
      const lists = data.countries.filter((c) => c.items.length);
      const rows = feedRows(w, h);
      return (
        <>
          {heading}
          <div className="pl-tabs" style={at(rows[0]!.x, rows[0]!.y - 40)}>
            {lists.map((c, i) => (
              <span key={c.code} data-t={`tab-${i}`} data-on={i === 0} className="pl-tab">
                {countryName(c.code, locale)}
              </span>
            ))}
          </div>
          {lists.flatMap((c, ci) =>
            c.items.map((item, i) => (
              <p
                key={`${c.code}-${item.at}-${item.title}`}
                data-k={`row-${ci}-${i}`}
                className="pl-row"
                style={{ ...at(rows[i]!.x + 18, rows[i]!.y, rows[i]!.w - 30), height: rows[i]!.h }}
              >
                {item.removed ? (
                  <span className="pl-row-title">{words.withdrawn}</span>
                ) : (
                  <>
                    <span className="pl-row-title">{(locale === "en" && item.titleEn) || item.title}</span>
                    <span className="pl-row-source">{item.source}</span>
                  </>
                )}
              </p>
            )),
          )}
          {!lists.length && sketch}
        </>
      );
    }
    case "trend": {
      const box = trendBox(w, h);
      const metals = data.metals;
      return (
        <>
          {heading}
          {metals.map((metal, i) => (
            <Fragment key={`${metal.metal}-${metal.quote}`}>
              <p data-k={`metal-${i}`} className="pl-sub" style={at(box.x, box.y - 26, box.w)}>
                <b>{say(metal.metal)}</b> {say(metal.quote)} · {say(metal.unit)}
              </p>
              <p data-k={`read-${i}`} className="pl-read" style={at(box.x, box.y + box.h + 8)}>
                <span data-t={`point-${i}`} />
                <b data-t={`value-${i}`} className="mono" />
              </p>
            </Fragment>
          ))}
          {metals.length > 0 && (
            <p className="pl-note" style={{ left: m, bottom: foot, width: w - 2 * m }}>
              {words.official}
            </p>
          )}
          {!metals.length && sketch}
        </>
      );
    }
    case "count": {
      const { number } = countArea(w, h);
      return (
        <>
          {heading}
          <div className="pl-count" style={at(number.x, number.y, number.w)}>
            <p data-k="number">
              {data.hot ? (
                <b data-t="count" className="num">
                  0
                </b>
              ) : (
                <b className="pl-count-none">{words.hot}</b>
              )}
            </p>
            <p data-k="rule" className="pl-rule">
              {data.hot ? fill(words.topRule, { count: data.hot.count, hours: data.hot.windowHours }) : fill(words.hotRule, { hours: 72 })}
            </p>
          </div>
          {!data.hot && sketch}
        </>
      );
    }
    case "sideBySide": {
      const [left, right] = columns(w, h);
      return (
        <>
          {heading}
          <div data-k="labels" className="pl-layer">
            <span className="pl-label" style={at(left.x + 12, left.y - 22)}>
              {words.reading}
            </span>
            <span className="pl-label" style={at(right.x + 12, right.y - 22)}>
              {words.original}
            </span>
          </div>
          <span data-k="revise" className="pl-tag" style={{ right: m, bottom: foot }}>
            {words.revisions}
          </span>
          <span className="pl-tag pl-tag-still" style={{ left: m, bottom: foot }}>
            {words.sketch}
          </span>
        </>
      );
    }
    case "outro":
      return (
        <div className="pl-center">
          <div data-k="links" className="pl-links">
            <p className="pl-kicker">{scene.heading[locale]}</p>
            <nav aria-label={scene.heading[locale]} className="pl-link-row">
              {script.scenes
                .filter((one) => one.to)
                .map((one) => (
                  <Link key={one.kind} to={localizedPath(one.to!, locale)} className="pl-link" onClick={onLeave}>
                    {one.heading[locale]}
                  </Link>
                ))}
            </nav>
          </div>
        </div>
      );
  }
}
