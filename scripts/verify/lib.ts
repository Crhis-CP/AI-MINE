// What the checks share: commands whose output goes to a stage's log, git queries, hashing. Node built-ins only.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, openSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../..");

/** Runs git in the repository (or `cwd`) and returns stdout without the final newline; throws on failure. */
export function git(args: string[], cwd = ROOT, trimTrailingNewline = true): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr || r.error?.message || "").trim()}`);
  return trimTrailingNewline ? r.stdout.replace(/\n$/, "") : r.stdout;
}

/** Like `git`, but returns null instead of throwing (for refs that may not exist). */
export function tryGit(args: string[], cwd = ROOT, trimTrailingNewline = true): string | null {
  try {
    return git(args, cwd, trimTrailingNewline);
  } catch {
    return null;
  }
}

/** Runs a command and returns its trimmed stdout, or null when it is missing or fails (tool versions). */
export function probe(cmd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string | null {
  const r = spawnSync(cmd, args, { cwd: ROOT, env, encoding: "utf8", timeout: 20_000 });
  return r.status === 0 ? r.stdout.trim() : null;
}

export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export const sha256File = (file: string) => sha256(readFileSync(path.resolve(ROOT, file)));

/** One stage's log file: commands append their output to it, the stage adds its own lines. */
export interface Log {
  readonly file: string;
  line(text: string): void;
}

export function openLog(file: string): Log {
  writeFileSync(file, "");
  return { file, line: (text) => appendFileSync(file, text.endsWith("\n") ? text : `${text}\n`) };
}

const running = new Map<ChildProcess, number>();
let stopping = false;

/** Stops a child and everything it started (each child runs in its own process group). */
export function stop(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM"): void {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

/** Stops every child still running (on interrupt). */
async function shutdown(child: ChildProcess): Promise<void> {
  const grace = running.get(child);
  if (grace === undefined) return;
  const finished = new Promise<void>((resolve) => child.once("close", () => resolve()));
  stop(child, grace ? "SIGTERM" : "SIGKILL");
  const timer = setTimeout(() => stop(child, "SIGKILL"), grace);
  try {
    await finished;
  } finally {
    clearTimeout(timer);
  }
}

export async function stopAll(): Promise<void> {
  stopping = true;
  await Promise.all([...running.keys()].map(shutdown));
}

export interface RunOptions {
  log: Log;
  env: NodeJS.ProcessEnv;
  cwd?: string;
  timeoutMs?: number;
  shutdownMs?: number;
}

/** A command line for the log, with any password in a URL masked. */
export const shown = (cmd: string, args: string[]) => [cmd, ...args].join(" ").replace(/(:\/\/[^:/@\s]+):[^@\s]+@/g, "$1:***@");

/** Starts a command in the background with stdout and stderr appended to the log. */
export function start(cmd: string, args: string[], opts: RunOptions): ChildProcess {
  if (stopping) throw new Error("Verification interrupted");
  opts.log.line(`$ ${shown(cmd, args)}`);
  const fd = openSync(opts.log.file, "a");
  const child = spawn(cmd, args, { cwd: opts.cwd ?? ROOT, env: opts.env, stdio: ["ignore", fd, fd], detached: true });
  closeSync(fd);
  running.set(child, opts.shutdownMs ?? 0);
  child.on("close", () => running.delete(child));
  return child;
}

/** Runs a command to completion with its output in the log; resolves to the exit code (124 on timeout). */
export function run(cmd: string, args: string[], opts: RunOptions): Promise<number> {
  return new Promise((resolve) => {
    const child = start(cmd, args, opts);
    let timedOut = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          opts.log.line(`timed out after ${Math.round(opts.timeoutMs! / 1000)} s`);
          void shutdown(child);
        }, opts.timeoutMs)
      : null;
    child.on("error", (e) => opts.log.line(`cannot start ${cmd}: ${e.message}`));
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve(timedOut ? 124 : (code ?? 1));
    });
  });
}

/** Runs a command and returns its stdout; stderr goes to the log. For output the stage has to read. */
export function capture(cmd: string, args: string[], opts: RunOptions): Promise<{ code: number; stdout: string }> {
  if (stopping) return Promise.reject(new Error("Verification interrupted"));
  opts.log.line(`$ ${shown(cmd, args)}`);
  return new Promise((resolve) => {
    const fd = openSync(opts.log.file, "a");
    const child = spawn(cmd, args, { cwd: opts.cwd ?? ROOT, env: opts.env, stdio: ["ignore", "pipe", fd], detached: true });
    closeSync(fd);
    running.set(child, opts.shutdownMs ?? 0);
    const chunks: Buffer[] = [];
    child.stdout!.on("data", (b: Buffer) => chunks.push(b));
    const timer = opts.timeoutMs ? setTimeout(() => void shutdown(child), opts.timeoutMs) : null;
    child.on("error", (e) => opts.log.line(`cannot start ${cmd}: ${e.message}`));
    child.on("close", (code) => {
      running.delete(child);
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: Buffer.concat(chunks).toString("utf8") });
    });
  });
}

/** Stops a site's processes and waits until they are gone, so the next stage finds its ports and database free. */
export async function stopSite(children: readonly ChildProcess[], graceMs = 5000): Promise<void> {
  await Promise.all(
    children.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
      const gone = new Promise((resolve) => child.once("close", resolve));
      const timer = setTimeout(() => stop(child, "SIGKILL"), graceMs);
      stop(child);
      await gone;
      clearTimeout(timer);
    }),
  );
}

/** Tracked paths as they are (`-z`: no quoting of non-ASCII or special characters). */
export const trackedFiles = (root = ROOT) => git(["ls-files", "-z"], root).split("\0").filter(Boolean);
