// The picture an analysis is given: fetched once through the egress route, reduced to one size and kept on disk.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.ts";
import { guardedFetch, type GuardedResponse } from "../lib/http-fetch.ts";
import { pictures } from "./sharp.ts";

const CACHE_DIR = path.join(config.dataDir, "imgcache");
const WIDTH = 720;
const inflight = new Map<string, Promise<{ body: Buffer; type: string }>>();
const failures = new Map<string, { until: number; error: unknown }>();

/** A failed download is not tried again for a minute. */
async function original(url: string): Promise<GuardedResponse> {
  const failed = failures.get(url);
  if (failed && failed.until > Date.now()) throw failed.error;
  failures.delete(url);
  try {
    const res = await guardedFetch(url, { timeoutMs: 20_000, maxBytes: 15 * 1024 * 1024, headers: { accept: "image/avif,image/webp,image/*,*/*;q=0.8" } });
    if (res.status !== 200) throw new Error(`upstream ${res.status}`);
    return res;
  } catch (error) {
    failures.set(url, { until: Date.now() + 60_000, error });
    if (failures.size > 512) failures.delete(failures.keys().next().value!);
    throw error;
  }
}

/**
 * The largest picture in a Windows icon (favicon.ico), as something sharp reads: PNG entries as they
 * are, 32- and 24-bit bitmap entries as raw RGBA. Other depths are skipped.
 */
function decodeIco(buf: Buffer): Buffer | { raw: Buffer; width: number; height: number } | null {
  if (buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return null;
  const entries = Array.from({ length: buf.readUInt16LE(4) }, (_, i) => 6 + i * 16)
    .filter((at) => at + 16 <= buf.length)
    .map((at) => ({ size: buf[at] || 256, bytes: buf.readUInt32LE(at + 8), offset: buf.readUInt32LE(at + 12) }))
    .filter((e) => e.offset + e.bytes <= buf.length)
    .sort((a, b) => b.size - a.size);
  for (const e of entries) {
    const data = buf.subarray(e.offset, e.offset + e.bytes);
    if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return Buffer.from(data);
    if (data.length < 40) continue;
    const width = data.readInt32LE(4);
    const height = Math.abs(data.readInt32LE(8)) / 2;
    const bits = data.readUInt16LE(14);
    if ((bits !== 32 && bits !== 24) || width <= 0 || height <= 0) continue;
    const stride = Math.ceil((width * bits) / 32) * 4;
    const pixels = data.subarray(data.readUInt32LE(0));
    if (pixels.length < stride * height) continue;
    const raw = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      const row = pixels.subarray((height - 1 - y) * stride);
      for (let x = 0; x < width; x++) {
        const p = x * (bits / 8);
        const o = (y * width + x) * 4;
        raw[o] = row[p + 2]!;
        raw[o + 1] = row[p + 1]!;
        raw[o + 2] = row[p]!;
        raw[o + 3] = bits === 32 ? row[p + 3]! : 255;
      }
    }
    return { raw, width, height };
  }
  return null;
}

/** The reduced picture, fetched and resized on first use. */
export function produceImage(url: string): Promise<{ body: Buffer; type: string }> {
  let job = inflight.get(url);
  if (!job) {
    job = produce(url).finally(() => inflight.delete(url));
    inflight.set(url, job);
  }
  return job;
}

async function produce(url: string): Promise<{ body: Buffer; type: string }> {
  // "thumb" named this size when there were several; the files already on disk are found by it.
  const key = createHash("sha256").update(`thumb|${url}`).digest("hex");
  const file = path.join(CACHE_DIR, key.slice(0, 2), key);
  try {
    const [body, meta] = await Promise.all([readFile(file), readFile(`${file}.type`, "utf8")]);
    return { body, type: meta };
  } catch {
    // not cached
  }
  const res = await original(url);
  const image = await resizeImage(res.body, res.headers.get("content-type") ?? "");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, image.body);
  await writeFile(`${file}.type`, image.type);
  return image;
}

export async function resizeImage(body: Buffer, upstreamType: string): Promise<{ body: Buffer; type: string }> {
  const ico = decodeIco(body);
  if (!upstreamType.startsWith("image/") && !ico) throw new Error("upstream is not an image");
  const type = ico ? "image/png" : upstreamType.split(";")[0]!;
  if (/icon$/.test(type) && !ico) throw new Error("unreadable icon");
  const raw = ico && !Buffer.isBuffer(ico) ? { raw: { width: ico.width, height: ico.height, channels: 4 as const } } : {};
  const input = ico && !Buffer.isBuffer(ico) ? ico.raw : (ico ?? body);
  const sharp = await pictures();
  const read = { ...raw, failOn: "none", limitInputPixels: 100_000_000 } as const;
  const meta = await sharp(input, read).metadata();
  // A large animation can be hundreds of frames: do not silently replace it with a still or decode
  // all its frames. Keep frame timing, loop count and transparency unchanged.
  if ((meta.pages ?? 1) > 1 || type === "image/gif") return { body, type };
  // Small vectors are already compact and remain sharp at every zoom level. Rasterize oversized
  // SVGs (often screenshots embedded as base64) at the size they are given in.
  if (type === "image/svg+xml" && body.length <= 128 * 1024) return { body, type };
  const density = type === "image/svg+xml" && meta.width ? Math.max(72, Math.min(300, Math.ceil((WIDTH / meta.width) * 72))) : 72;
  const image = sharp(input, { ...read, density })
    .timeout({ seconds: 20 })
    .rotate()
    .resize({ width: WIDTH, withoutEnlargement: true });
  // Screenshots and transparent PNGs benefit most from modern encoding. Already lossy JPEGs
  // measured larger at WebP 88, so retain their established encoder/quality instead of growing them.
  if (ico || type === "image/png" || type === "image/svg+xml") {
    return { body: await image.webp({ quality: 88, alphaQuality: 100, smartSubsample: true, effort: 4 }).toBuffer(), type: "image/webp" };
  }
  if (type === "image/webp") return { body: await image.webp({ quality: 82 }).toBuffer(), type };
  return { body: await image.jpeg({ quality: 82, mozjpeg: true }).toBuffer(), type: "image/jpeg" };
}
