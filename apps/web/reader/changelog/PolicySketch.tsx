// The regulation page's two columns as a drawing: the reading on the left, the official text on the right, and a clause
// number pressed on the left lighting its clause on the right. An interface sketch only: no document's text.
import type { FilmWords } from "./player/words.ts";

export function PolicySketch({ words }: { words: FilmWords }) {
  return (
    <figure>
      <svg viewBox="0 0 240 100" className="h-auto w-full text-accent" aria-hidden="true">
        {[0, 124].map((x, col) => (
          <g key={x}>
            <rect x={x + 1} y={1} width={114} height={98} rx={6} className="fill-none stroke-current" opacity={0.35} />
            {[0, 1, 2, 3, 4].map((r) => (
              <rect
                key={r}
                x={x + (col ? 10 : 24)}
                y={14 + r * 16}
                width={(col ? 92 : 78) - (r % 2) * 18}
                height={6}
                rx={3}
                className="fill-current"
                opacity={col && r === 2 ? 0.9 : 0.22}
              />
            ))}
          </g>
        ))}
        <rect x={8} y={44} width={12} height={8} rx={2} className="fill-hot" />
        <path d="M20 48 H134" pathLength={1} className="draw-in fill-none stroke-hot" strokeWidth={1.4} />
      </svg>
      <figcaption className="mt-1.5 flex justify-between text-[13px] leading-[18px] text-ink-3">
        <span>{words.reading}</span>
        <span>{words.sketch}</span>
        <span>{words.original}</span>
      </figcaption>
    </figure>
  );
}
