// The film's place on the page: a poster frame with a play button, and under it the storyboard, every scene drawn still
// with the figures the film recorded. Pressing play loads the player (and Three.js) for the first time; with reduced
// motion, or where the browser cannot draw WebGL, the button leads to the storyboard instead. Nothing of the player is in
// the page's own scripts or in the server's render.
import { type ComponentType, useEffect, useState, useSyncExternalStore } from "react";
import { fill, type Locale, localizedPath } from "../../i18n/locale.ts";
import { countryName } from "../../lib/countries.ts";
import { lessMotion } from "../../lib/motion.ts";
import { goTo } from "../../lib/scroll.ts";
import { useSeen } from "../../lib/seen.ts";
import { TEXT_BUTTON } from "../../parts/buttons.ts";
import { IntentLink } from "../../parts/link.tsx";
import { usePresence } from "../../parts/motion.tsx";
import { Icon } from "../../shell/icons.tsx";
import { CountryLatest } from "../blocks/CountryLatest.tsx";
import { priceLabel, priceWord, takenOn } from "../blocks/format.ts";
import { HotCount } from "../blocks/HotCount.tsx";
import { MetalTrend } from "../blocks/MetalTrend.tsx";
import type { FilmData } from "../blocks/types.ts";
import { PolicySketch } from "../PolicySketch.tsx";
import { type FilmReel, type Scene, scriptMs } from "./types.ts";
import { type FilmWords, filmWords } from "./words.ts";

interface Told extends FilmReel {
  locale: Locale;
  words: FilmWords;
}
export interface PlayerProps extends Told {
  open: boolean;
  onClose: () => void;
  /** The player could not start (no drawing context, a scene that would not build): the page shows the storyboard. */
  onFail: () => void;
}

/**
 * Whether this browser can play the film, asked once (each probe takes a drawing context of its own). Three.js draws with
 * WebGL 2 only; a browser whose player failed to start gets the storyboard too.
 */
let webglSupport: boolean | undefined;
function webgl(): boolean {
  if (webglSupport === undefined) {
    const gl = document.createElement("canvas").getContext("webgl2");
    webglSupport = !!gl;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return webglSupport;
}

/** Whether less motion is asked for; the server cannot tell. */
const useLessMotion = () =>
  useSyncExternalStore(
    (changed) => {
      const media = matchMedia("(prefers-reduced-motion: reduce)");
      media.addEventListener("change", changed);
      return () => media.removeEventListener("change", changed);
    },
    lessMotion,
    () => false,
  );

/** The still form of a scene. */
function Still({ scene, data, locale, words }: { scene: Scene; data: FilmData; locale: Locale; words: FilmWords }) {
  const said = { locale, words };
  if (scene.kind === "feed") {
    const countries = data.countries.filter(({ items }) => items.length);
    return countries.length > 0 && <CountryLatest countries={countries} {...said} />;
  }
  if (scene.kind === "trend")
    return (
      <div className="space-y-4">
        {data.metals.map((metal) => (
          <MetalTrend key={`${metal.metal}-${metal.quote}`} metal={metal} {...said} />
        ))}
      </div>
    );
  return scene.kind === "count" ? <HotCount hot={data.hot} words={words} /> : <PolicySketch words={words} />;
}

function Storyboard({ script, data, id, locale, words }: Told & { id: string }) {
  const seen = useSeen<HTMLOListElement>();
  // The title and the closing scene have nothing of their own to show.
  const scenes = script.scenes.filter(({ kind }) => kind !== "title" && kind !== "outro");
  return (
    <div className="@container">
      <p className="mt-4 text-[13px] leading-[18px] text-ink-3">{takenOn(data.takenAt, locale, words)}</p>
      <ol
        ref={seen}
        id={id}
        tabIndex={-1}
        aria-label={words.storyboard}
        className="mt-2 grid scroll-mt-16 gap-3 outline-none @min-[560px]:grid-cols-2 @min-[760px]:grid-cols-3 lg:scroll-mt-6"
      >
        {scenes.map((scene, i) => (
          <li key={scene.kind} className={`flex min-w-0 flex-col rounded-control bg-bg-sunk p-[18px] ${scene.kind === "feed" ? "col-span-full" : ""}`}>
            <h3 className="flex items-baseline gap-2 text-[17px] font-semibold leading-[22px]">
              <span className="mono text-[13px] text-ink-3">{`0${i + 1}`}</span>
              {scene.heading[locale]}
            </h3>
            {scene.text && <p className="mt-1.5 text-[15px] leading-[23px] text-ink-2">{scene.text[locale]}</p>}
            <div className="mt-3 flex-1">
              <Still scene={scene} data={data} locale={locale} words={words} />
            </div>
            {scene.to && (
              <IntentLink to={localizedPath(scene.to, locale)} className={`${TEXT_BUTTON} mt-1 self-start`}>
                {words.ways[scene.to]} <Icon name="chevronRight" size={16} />
              </IntentLink>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * The poster frame: the film's title and the figures it shows (the day it was recorded is said once, above the
 * storyboard). Wide screens keep a film's proportions; on phones and tablets the frame has a fixed height that holds the
 * longest title and the figures, so nothing below moves while the web font arrives.
 */
function Poster({ script, data, still, onPlay, locale, words }: Told & { still: boolean; onPlay: () => void }) {
  const seconds = Math.round(scriptMs(script) / 1000);
  const title = script.title[locale];
  const metal = data.metals[0];
  const chips = [
    ...data.countries.map(({ code, items }) => `${countryName(code, locale)} · ${fill(words.items, { count: items.length })}`),
    ...(metal ? [`${priceWord(metal.metal, locale)} ${priceLabel(metal.points.at(-1)!.value, metal.decimals)}`] : []),
    ...(data.hot ? [fill(words.topOf, { count: data.hot.count })] : []),
    `${words.reading} | ${words.original}`,
  ];
  return (
    <button
      type="button"
      onClick={onPlay}
      aria-label={fill(still ? words.view : words.play, { title, seconds })}
      className="press flow-screen film-poster flex h-[23rem] w-full flex-col justify-between gap-6 overflow-hidden rounded-[18px] border p-5 text-left sm:p-7 xl:aspect-[16/7] xl:h-auto"
    >
      <span>
        <span className="film-kicker block text-[13px] font-semibold leading-[18px]">{still ? words.storyboard : fill(words.demo, { seconds })}</span>
        <span className="film-title mt-1.5 line-clamp-4 max-w-[20em] text-[22px] font-bold leading-[30px] sm:text-[34px] sm:leading-[43px]">{title}</span>
      </span>
      <span className="flex items-end justify-between gap-4">
        <span className="film-chips flex flex-wrap gap-1.5">
          {chips.map((chip) => (
            <span key={chip} className="film-chip rounded-full border px-2.5 py-0.5 text-[13px] font-semibold leading-[18px]">
              {chip}
            </span>
          ))}
        </span>
        <span
          className="ml-auto grid size-14 shrink-0 place-items-center rounded-full bg-hot text-white shadow-[var(--shadow-pop)] sm:size-16"
          aria-hidden="true"
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="size-7"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {still ? <path d="M12 5v14M6 13l6 6 6-6" /> : <path d="M8.5 5.5v13l11-6.5z" fill="currentColor" stroke="none" />}
          </svg>
        </span>
      </span>
    </button>
  );
}

/** The poster, the storyboard, and the player once asked for. */
export function Film({ script, data, id, locale }: FilmReel & { id: string; locale: Locale }) {
  const words = filmWords(locale);
  const told = { script, data, locale, words };
  const still = useLessMotion();
  /** What the press led to instead of the film, and why; said anew with every press. */
  const [instead, setInstead] = useState<{ why?: string } | null>(null);
  const [Player, setPlayer] = useState<ComponentType<PlayerProps> | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const { mounted } = usePresence<HTMLElement>(open);
  const board = `${id}-board`;
  // After a player that could not start is gone, and has given the keyboard back to the poster.
  useEffect(() => {
    const el = instead && document.getElementById(board);
    if (!el) return;
    goTo(el);
    el.focus({ preventScroll: true });
  }, [instead, board]);
  const play = () => {
    if (still) return setInstead({});
    if (!webgl()) return setInstead({ why: words.cannotPlay });
    setInstead(null);
    if (Player) return setOpen(true);
    if (import.meta.env.SSR) return;
    setLoading(true);
    import("./runtime.tsx")
      .then(
        (module) => {
          setPlayer(() => module.PlayerDialog);
          setOpen(true);
        },
        () => setInstead({ why: words.failed }),
      )
      .finally(() => setLoading(false));
  };
  return (
    <section className="mt-5" aria-label={words.highlights}>
      <div data-waiting={loading} className="waiting noscript:hidden">
        <Poster {...told} still={still} onPlay={play} />
      </div>
      {instead?.why && (
        <p role="status" className="fade-in mt-2 text-[15px] leading-[22px] text-ink-2">
          {instead.why}
        </p>
      )}
      <Storyboard {...told} id={board} />
      {Player && mounted && (
        <Player
          {...told}
          open={open}
          onClose={() => setOpen(false)}
          onFail={() => {
            webglSupport = false;
            setPlayer(null);
            setOpen(false);
            setInstead({ why: words.cannotPlay });
          }}
        />
      )}
    </section>
  );
}
