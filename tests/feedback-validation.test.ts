import "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { after, test } from "node:test";
import sharp from "sharp";
import { config } from "@amp/backend/config";
import { closeDb, feedbackSql as sql } from "@amp/backend/db";
import { submitFeedback } from "@amp/backend/operations/feedback";

const dir = await mkdtemp(path.join(tmpdir(), "feedback-validation-"));
config.dataDir = dir;
config.siteUrl = "https://trusted.example.test";
after(async () => {
  await closeDb();
  await rm(dir, { recursive: true, force: true });
});
let source = 0;
const request = () => ({
  idempotencyKey: randomUUID(),
  content: "合成反馈用于核对文件与页面输入边界",
  ip: `synthetic-image-${source++}`,
  userAgent: "fixture",
});
const image = () => sharp({ create: { width: 12, height: 10, channels: 3, background: "#ad2211" } });

test("actual PNG/JPEG/WebP/GIF are decoded and privately re-encoded without EXIF even when MIME is false", async () => {
  for (const format of ["png", "jpeg", "webp", "gif"] as const) {
    const bytes = await image()
      .withExif({ IFD0: { Copyright: "PRIVATE EXIF" } })
      .toFormat(format)
      .toBuffer();
    const { id } = await submitFeedback({ ...request(), screenshot: { mime: "image/gif", data: bytes } });
    const [row] = await sql`SELECT screenshot_key FROM feedback WHERE id=${id}`;
    assert.match(row!.screenshot_key, new RegExp(`^local:[a-f0-9-]{36}\\.${format}$`));
    const stored = await readFile(path.join(dir, "feedback-screenshots", row!.screenshot_key.slice(6)));
    const metadata = await sharp(stored).metadata();
    assert.equal(metadata.format, format);
    assert.equal(metadata.width, 12);
    assert.equal(metadata.height, 10);
    assert.equal(metadata.exif, undefined);
    assert.equal(metadata.icc, undefined);
  }
});

test("an animated screenshot keeps only its first frame after metadata removal", async () => {
  const pixels = Buffer.from([...Array(4).fill([255, 0, 0, 255]).flat(), ...Array(4).fill([0, 0, 255, 255]).flat()]);
  const gif = await sharp(pixels, { raw: { width: 2, height: 4, channels: 4, pageHeight: 2 } })
    .gif({ loop: 0, delay: [80, 160] })
    .toBuffer();
  const { id } = await submitFeedback({ ...request(), screenshot: { mime: "image/gif", data: gif } });
  const [row] = await sql`SELECT screenshot_key FROM feedback WHERE id=${id}`;
  const metadata = await sharp(await readFile(path.join(dir, "feedback-screenshots", row!.screenshot_key.slice(6))), { animated: true }).metadata();
  assert.equal(metadata.pages, 1);
  assert.deepEqual(
    await sharp(gif).raw().toBuffer(),
    await sharp(await readFile(path.join(dir, "feedback-screenshots", row!.screenshot_key.slice(6))))
      .raw()
      .toBuffer(),
  );
});

test("image decoding holds no transaction; a second image waits at most three seconds and a banned request skips the slot", async (t) => {
  const bytes = await image().png().toBuffer();
  let release!: () => void,
    reached!: () => void,
    calls = 0;
  const gate = new Promise<void>((resolve) => (release = resolve)),
    entered = new Promise<void>((resolve) => (reached = resolve)),
    metadata = sharp.prototype.metadata;
  t.mock.method(sharp.prototype, "metadata", async function (this: ReturnType<typeof sharp>) {
    calls++;
    reached();
    await gate;
    return metadata.call(this);
  });
  const first = submitFeedback({ ...request(), screenshot: { mime: "image/png", data: bytes } });
  try {
    await entered;
    assert.equal((await sql`SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND state='idle in transaction'`)[0]!.n, 0);
    const blocked = request();
    const { feedbackSourceHash } = await import("@amp/backend/operations/feedback");
    await sql`INSERT INTO feedback_bans(source_hash) VALUES(${feedbackSourceHash(blocked.ip, blocked.userAgent)})`;
    const started = performance.now();
    await assert.rejects(submitFeedback({ ...blocked, screenshot: { mime: "image/png", data: bytes } }), (e) => (e as { status: number }).status === 403);
    assert.ok(performance.now() - started < 2000, "a banned request does not wait for the occupied decoder");
    const busy = request();
    await assert.rejects(submitFeedback({ ...busy, screenshot: { mime: "image/png", data: bytes } }), (e) => {
      const error = e as { status: number; code: string; retryAfter: number };
      return error.status === 503 && error.code === "busy" && error.retryAfter === 10;
    });
    assert.equal(calls, 1);
    const busySource = feedbackSourceHash(busy.ip, busy.userAgent);
    assert.equal(
      (await sql`SELECT attempts FROM feedback.submission_state WHERE source_hash=${busySource}`)[0]?.attempts.length ?? 0,
      0,
      "a busy decoder spends no attempt",
    );
  } finally {
    release();
    await first;
  }
});

test("a ban lifted after precheck retries with a prepared image and records one attempt", async (t) => {
  const { feedbackSourceHash } = await import("@amp/backend/operations/feedback"),
    input = { ...request(), screenshot: { mime: "image/png", data: await image().png().toBuffer() } },
    source = feedbackSourceHash(input.ip, input.userAgent),
    begin = sql.begin;
  await sql`INSERT INTO feedback_bans(source_hash) VALUES(${source})`;
  let first = true;
  t.mock.method(sql, "begin", async (...args: unknown[]) => {
    if (first) {
      first = false;
      await sql`DELETE FROM feedback_bans WHERE source_hash=${source}`;
    }
    return Reflect.apply(begin, sql, args);
  });
  const result = await submitFeedback(input);
  assert.ok((await sql`SELECT screenshot_key FROM feedback WHERE id=${result.id}`)[0]!.screenshot_key);
  assert.equal((await sql`SELECT attempts FROM feedback.submission_state WHERE source_hash=${source}`)[0]!.attempts.length, 1);
});

test("a busy decoder on the retry after a lifted ban spends no attempt either", async (t) => {
  const { feedbackSourceHash } = await import("@amp/backend/operations/feedback"),
    bytes = await image().png().toBuffer(),
    input = { ...request(), screenshot: { mime: "image/png", data: bytes } },
    source = feedbackSourceHash(input.ip, input.userAgent),
    begin = sql.begin,
    metadata = sharp.prototype.metadata;
  let release!: () => void, reached!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve)),
    entered = new Promise<void>((resolve) => (reached = resolve));
  // Another reader's image holds the only decoder slot.
  t.mock.method(sharp.prototype, "metadata", async function (this: ReturnType<typeof sharp>) {
    reached();
    await gate;
    return metadata.call(this);
  });
  const occupant = submitFeedback({ ...request(), screenshot: { mime: "image/png", data: bytes } });
  try {
    await entered;
    // Banned at the precheck (no image prepared), lifted before the transaction: the retry needs the busy decoder.
    await sql`INSERT INTO feedback_bans(source_hash) VALUES(${source})`;
    let first = true;
    t.mock.method(sql, "begin", async (...args: unknown[]) => {
      if (first) {
        first = false;
        await sql`DELETE FROM feedback_bans WHERE source_hash=${source}`;
      }
      return Reflect.apply(begin, sql, args);
    });
    await assert.rejects(submitFeedback(input), (e) => (e as { code: string }).code === "busy");
    assert.equal((await sql`SELECT attempts FROM feedback.submission_state WHERE source_hash=${source}`)[0]?.attempts.length ?? 0, 0);
    assert.equal((await sql`SELECT count(*)::int n FROM feedback WHERE source_hash=${source}`)[0]!.n, 0);
  } finally {
    release();
    await occupant;
  }
});

test("forged MIME, SVG, empty/truncated data and excessive pixels never enter the inbox", async () => {
  const samples = [
    Buffer.alloc(0),
    Buffer.from("<svg></svg>"),
    Buffer.from("<html>fake png</html>"),
    Buffer.from("GIF89a"),
    (await image().png().toBuffer()).subarray(0, 32),
    await sharp({ create: { width: 8000, height: 7600, channels: 3, background: "white" } })
      .png()
      .toBuffer(),
  ];
  const before = (await sql`SELECT count(*)::int n FROM feedback`)[0]!.n;
  for (const data of samples) await assert.rejects(submitFeedback({ ...request(), screenshot: { mime: "image/png", data } }), /PNG、JPEG、WebP 或 GIF/);
  assert.equal((await sql`SELECT count(*)::int n FROM feedback`)[0]!.n, before);
  const long = await sharp({ create: { width: 1, height: 20_000, channels: 3, background: "white" } })
    .png()
    .toBuffer();
  assert.ok((await submitFeedback({ ...request(), screenshot: { mime: "image/png", data: long } })).id);
});

test("page URLs use only configured site origin and preserve the full supported 2048-character value", async () => {
  const userInfoUrl = new URL("/a", config.siteUrl);
  userInfoUrl.username = "synthetic-user";
  userInfoUrl.password = randomUUID();
  for (const pageUrl of ["/daily", "https://trusted.example.test/all?q=铜矿", `/${"a".repeat(2047)}`]) {
    const { id } = await submitFeedback({ ...request(), pageUrl });
    assert.equal((await sql`SELECT page_url FROM feedback WHERE id=${id}`)[0]!.page_url, pageUrl);
  }
  for (const pageUrl of [
    "https://evil.example/daily",
    "//evil.example/a",
    "/\\evil.example/a",
    "javascript:alert(1)",
    "data:text/plain,x",
    "ftp://trusted.example.test/a",
    userInfoUrl.href,
    "http://trusted.example.test/a",
    "https://trusted.example.test:999/a",
    "https://trusted.example.test.evil/a",
    "relative",
    `/${"a".repeat(2048)}`,
  ]) {
    await assert.rejects(submitFeedback({ ...request(), pageUrl }), /AI矿策网站地址/);
  }
});
