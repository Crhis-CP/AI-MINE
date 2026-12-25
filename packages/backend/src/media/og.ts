// 1200×630 share images. satori lays out text with Noto Sans SC (assets/og-fonts) and emits glyphs
// as paths, so rasterising with sharp needs no system fonts. Output is cached on disk by content.
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import { SITE } from "@amp/industry/site";
import { config, REPO_ROOT } from "../config.ts";
import { turns } from "../lib/turns.ts";
import type { Drawing, Drawn } from "./draw.ts";
import { pictures } from "./sharp.ts";

const OG_TEMPLATE_VERSION = "og-2026-11-05.1";
const WIDTH = 1200;
const HEIGHT = 630;
const CACHE_DIR = path.join(config.dataDir, "ogcache");

export interface OgCard {
  kicker: string;
  title: string;
  subtitle?: string | null;
  meta?: string | null;
  accent?: "brand" | "hot" | "amber";
}

/**
 * Text is laid out in a thread of its own: it takes tens of milliseconds a card, which the pages would wait for, and the
 * two fonts taken apart hold some sixty megabytes, which are given back with the thread a minute after its last card.
 */
let drawer: { thread: Worker; asked: Map<number, PromiseWithResolvers<string>> } | null = null;
let unused: ReturnType<typeof setTimeout> | undefined;
let last = 0;
function start() {
  // Without this process's own flags: some, such as those of a program given as text, are refused by a thread.
  const thread = new Worker(new URL("./draw.ts", import.meta.url), { execArgv: [], workerData: path.join(REPO_ROOT, "assets/og-fonts") });
  const started = { thread, asked: new Map<number, PromiseWithResolvers<string>>() };
  const gone = (error: unknown) => {
    if (drawer === started) drawer = null;
    for (const { reject } of started.asked.values()) reject(error);
    started.asked.clear();
  };
  thread.on("message", ({ id, svg, error }: Drawn) => {
    const asked = started.asked.get(id)!;
    started.asked.delete(id);
    if (!started.asked.size) thread.unref();
    if (svg === undefined) asked.reject(error);
    else asked.resolve(svg);
  });
  thread.on("error", gone);
  thread.on("exit", () => gone(new Error("the drawing thread ended")));
  return started;
}
function layOut(view: Node, size: Drawing["size"]): Promise<string> {
  const { thread, asked } = (drawer ??= start());
  const answer = Promise.withResolvers<string>(),
    id = ++last;
  asked.set(id, answer);
  thread.ref();
  thread.postMessage({ id, view, size } satisfies Drawing);
  clearTimeout(unused);
  unused = setTimeout(() => {
    drawer = null;
    void thread.terminate();
  }, 60_000).unref();
  return answer.promise;
}

/** The site's host as shown on cards. */
export const SITE_HOST = new URL(config.siteUrl).host;

/** The site lockup (industry/brand/lockup*.svg): galaxy mark and gold name, as on the site. */
const LOCKUP = (() => {
  const dir = path.join(REPO_ROOT, "industry/brand");
  const uri = (file: string) => `data:image/svg+xml;base64,${readFileSync(path.join(dir, file)).toString("base64")}`;
  const { aspect } = JSON.parse(readFileSync(path.join(dir, "lockup.json"), "utf8")) as { aspect: number };
  return { light: uri("lockup.svg"), dark: uri("lockup-dark.svg"), aspect };
})();

/** The lockup `height` px tall, in its light-paper or dark-paper cut. */
export function nameMark(height: number, paper: "light" | "dark"): Node {
  return h("img", { width: Math.round(height * LOCKUP.aspect), height }, undefined, { src: LOCKUP[paper], alt: SITE.name });
}

export type Node = { type: string; props: Record<string, unknown> & { style?: Record<string, unknown>; children?: unknown } };
export const h = (type: string, style: Record<string, unknown>, children?: unknown, extra: Record<string, unknown> = {}): Node => ({
  type,
  props: { style, children, ...extra },
});

// Brand gold of the galaxy logo on warm charcoal (DEC-78), as the site's dark theme.
const BRAND = "#e2b04f";
const ACCENTS = { brand: BRAND, hot: "#ff7a5f", amber: "#e2b454" } as const;

function clamp(text: string, max: number) {
  const chars = [...text.replace(/\s+/g, " ").trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}

async function tree(card: OgCard): Promise<Node> {
  const accent = ACCENTS[card.accent ?? "brand"];
  const title = clamp(card.title, 64);
  const titleSize = [...title].length > 40 ? 50 : [...title].length > 24 ? 58 : 66;
  return h(
    "div",
    {
      width: WIDTH,
      height: HEIGHT,
      display: "flex",
      flexDirection: "column",
      padding: "64px 72px",
      fontFamily: "Noto Sans SC",
      color: "#ece6da",
      backgroundColor: "#15130f",
      // Two warm-gold glows, the logo's core light.
      backgroundImage:
        "radial-gradient(circle at 88% 8%, rgba(240,202,110,0.18), rgba(21,19,15,0) 46%), radial-gradient(circle at 0% 100%, rgba(160,106,30,0.28), rgba(21,19,15,0) 50%)",
    },
    [
      h("div", { display: "flex", alignItems: "center", justifyContent: "space-between" }, [
        nameMark(46, "dark"),
        h("div", { display: "flex", fontSize: 24, color: "#948c7d" }, SITE_HOST),
      ]),
      h("div", { display: "flex", marginTop: 56, alignItems: "center" }, [
        h("div", { width: 10, height: 10, borderRadius: 999, backgroundColor: accent, marginRight: 14 }),
        h("div", { display: "flex", fontSize: 28, fontWeight: 700, color: accent, letterSpacing: 1 }, clamp(card.kicker, 30)),
      ]),
      h("div", { display: "flex", flex: 1, marginTop: 22, gap: 40 }, [
        h(
          "div",
          { display: "flex", flexDirection: "column", flex: 1 },
          [
            h("div", { display: "flex", fontSize: titleSize, fontWeight: 700, lineHeight: 1.25, color: "#fbf7ef" }, title),
            // Long titles take three lines; the summary then gets one line so nothing reaches the footer.
            card.subtitle
              ? h(
                  "div",
                  { display: "flex", marginTop: 22, fontSize: 28, lineHeight: 1.5, color: "#ada595" },
                  clamp(card.subtitle, [...title].length > 40 ? 26 : [...title].length > 24 ? 50 : 78),
                )
              : null,
          ].filter(Boolean),
        ),
      ]),
      card.meta
        ? h("div", { display: "flex", fontSize: 24, color: "#948c7d", borderTop: "1px solid rgba(236,230,218,0.12)", paddingTop: 22 }, clamp(card.meta, 70))
        : null,
    ].filter(Boolean),
  );
}

/**
 * Palette PNG at full quality with dithering: the flat card and its soft glow look the same as a
 * truecolour PNG at about half the bytes (117 → 62 KB for a typical article card). Share crawlers
 * keep getting PNG.
 */
const OG_PNG = { compressionLevel: 9, palette: true, quality: 100, dither: 1, effort: 10 } as const;

export function ogEtag(card: OgCard): string {
  return createHash("sha256").update(OG_TEMPLATE_VERSION).update(SITE.name).update(SITE_HOST).update(JSON.stringify(card)).digest("hex").slice(0, 24);
}

/** Drawing takes whole processor cores, so new pictures never crowd out the pages. */
const drawing = turns({ atOnce: 2, waiting: 8, ms: 10_000, busy: () => Object.assign(new Error("too many new pictures at once"), { statusCode: 503 }) });

/** Coalesce identical image requests and atomically cache their completed bytes. */
const inflight = new Map<string, Promise<Buffer>>();
export function renderPng(name: string, size: { width: number; height: number }, view: () => Promise<Node>): Promise<Buffer> {
  if (!/^[a-z0-9-]{1,80}$/.test(name)) throw new Error("Invalid image cache name");
  let job = inflight.get(name);
  if (!job) {
    job = render(path.join(CACHE_DIR, `${name}.png`), size, view).finally(() => inflight.delete(name));
    inflight.set(name, job);
  }
  return job;
}
async function render(file: string, size: { width: number; height: number }, view: () => Promise<Node>): Promise<Buffer> {
  try {
    return await readFile(file);
  } catch {
    /* Not cached yet. */
  }
  const png = await drawing(async () => {
    const [svg, sharp] = await Promise.all([view().then((node) => layOut(node, size)), pictures()]);
    return sharp(Buffer.from(svg)).png(OG_PNG).toBuffer();
  });
  await mkdir(CACHE_DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, png);
  await rename(tmp, file);
  return png;
}
export async function renderOg(card: OgCard): Promise<{ png: Buffer; etag: string }> {
  const etag = ogEtag(card);
  return { png: await renderPng(etag, { width: WIDTH, height: HEIGHT }, () => tree(card)), etag };
}
