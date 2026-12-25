// Lays out the site's pictures, in a thread of its own (og.ts): text in, glyphs as paths out.
import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import satori from "satori";

export type Drawing = { id: number; view: unknown; size: { width: number; height: number } };
export type Drawn = { id: number; svg?: string; error?: unknown };

const font = (weight: 400 | 700) => ({
  name: "Noto Sans SC",
  data: readFileSync(`${workerData}/noto-sans-sc-${weight}.ttf`),
  weight,
  style: "normal" as const,
});
const fonts = [font(400), font(700)];
parentPort!.on("message", async ({ id, view, size }: Drawing) => {
  const drawn: Drawn = await satori(view as never, { ...size, fonts }).then(
    (svg) => ({ id, svg }),
    (error: unknown) => ({ id, error }),
  );
  parentPort!.postMessage(drawn);
});
