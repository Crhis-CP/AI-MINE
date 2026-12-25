// The film player, loaded with Three.js only when a reader presses play on a changelog poster: the canvas, the scene's
// words, and the controls (play and pause, progress, replay, close), in a native modal over the page. Space plays and
// pauses. Closing, leaving the page or unmounting frees the engine and its WebGL context.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fill, wordsFor } from "../../i18n/locale.ts";
import { EASE, still, TIME } from "../../lib/motion.ts";
import { useModal } from "../../parts/sheet.tsx";
import { Icon } from "../../shell/icons.tsx";
import { periodLabel, takenOn } from "../blocks/format.ts";
import { Engine } from "./engine.ts";
import type { PlayerProps } from "./Film.tsx";
import { Overlay } from "./Overlay.tsx";
import { BUILDERS, ambient } from "./scenes.ts";
import { scriptMs } from "./types.ts";
import "./player.css";

const MARKS = {
  pause: "M8.5 6v12M15.5 6v12",
  resume: "M8 5.5v13l11-6.5z",
  replay: "M19 12a7 7 0 1 1-2.2-5.1M19 4v4h-4",
};

export function PlayerDialog({ open, script, data, locale, words, onClose, onFail }: PlayerProps) {
  const panel = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const engine = useRef<Engine | null>(null);
  const [index, setIndex] = useState(0);
  const [state, setState] = useState<keyof typeof MARKS>("resume");
  const [size, setSize] = useState({ w: 0, h: 0 });
  const failed = useRef(onFail);
  failed.current = onFail;

  const dialog = useModal(
    open,
    (coming) => {
      const el = dialog.current!;
      const { opacity } = getComputedStyle(el);
      for (const running of el.getAnimations()) running.cancel();
      if (coming) panel.current!.animate([{ transform: "scale(0.96)" }, { transform: "none" }], { duration: still() ? 0 : TIME.move, easing: EASE });
      return el.animate([{ opacity: coming ? 0 : opacity }, { opacity: coming ? 1 : 0 }], {
        duration: still() ? 0 : coming ? TIME.quick : TIME.leave,
        easing: "ease",
        fill: coming ? "backwards" : "forwards",
      });
    },
    onClose,
  );

  useEffect(() => {
    const box = stage.current!;
    const sizer = new ResizeObserver(() => setSize({ w: box.clientWidth, h: box.clientHeight }));
    sizer.observe(box);
    let run: Engine;
    try {
      run = new Engine({
        canvas: canvas.current!,
        overlay: overlay.current!,
        script,
        data,
        builders: BUILDERS,
        ambient,
        period: (point) => periodLabel(point, locale),
        hooks: {
          scene: setIndex,
          progress: (share) => {
            if (bar.current) bar.current.style.transform = `scaleX(${share.toFixed(4)})`;
          },
          playing: (playing) => setState(playing ? "pause" : "resume"),
          end: () => setState("replay"),
        },
      });
    } catch (error) {
      // No uncaught error and no half-open dialog: the page closes it and shows the same scenes still.
      console.warn("changelog film could not start", error);
      sizer.disconnect();
      failed.current();
      return;
    }
    engine.current = run;
    run.play();
    return () => {
      sizer.disconnect();
      run.dispose();
      engine.current = null;
    };
  }, [script, data, locale]);

  // Read on the document, so that it still works after a press on the film itself took the keyboard off a control.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== " " || (event.target as Element | null)?.closest?.("button, a")) return;
      event.preventDefault();
      engine.current?.toggle();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const scene = script.scenes[index]!;
  return createPortal(
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it too (onCancel).
    <dialog
      ref={dialog}
      aria-label={fill(words.dialog, { title: script.title[locale] })}
      className="pl-dialog"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // A browser may close it whatever the page says, on a second Escape.
      onClose={() => open && !dialog.current?.open && onClose()}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <div ref={panel} className="pl-panel">
        <p className="sr-only">{words.about}</p>
        <div ref={stage} className="flow-screen pl-stage">
          <canvas ref={canvas} className="pl-canvas" />
          <div ref={overlay} className="pl-overlay" aria-hidden={scene.kind !== "outro"}>
            {size.w > 0 && (
              <Overlay key={index} script={script} scene={scene} data={data} w={size.w} h={size.h} locale={locale} words={words} onLeave={onClose} />
            )}
          </div>
        </div>
        <div className="pl-controls">
          <button type="button" className="press pl-button" aria-label={words[state]} onClick={() => engine.current?.toggle()}>
            <svg viewBox="0 0 24 24" className="size-5" aria-hidden="true" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
              <path d={MARKS[state]} fill={state === "resume" ? "currentColor" : "none"} />
            </svg>
          </button>
          <div
            className="pl-track"
            role="progressbar"
            aria-label={words.progress}
            aria-valuemin={0}
            aria-valuemax={script.scenes.length}
            aria-valuenow={index + 1}
            aria-valuetext={fill(words.scene, { at: index + 1, count: script.scenes.length })}
          >
            <div ref={bar} className="pl-bar" />
          </div>
          <span className="pl-time">
            {takenOn(data.takenAt, locale, words)} · {fill(words.length, { seconds: Math.round(scriptMs(script) / 1000) })}
          </span>
          <button type="button" className="press pl-button" aria-label={wordsFor(locale).close} onClick={onClose}>
            <Icon name="close" size={20} />
          </button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
