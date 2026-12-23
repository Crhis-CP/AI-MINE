// The later-clock stage (TASK-1100): the test files a change adds or edits run once more as if it were a harder moment:
// over a year from now, the first of a month, half past midnight in Beijing. A test that writes a day down while the
// code reads the real clock passes today and fails for good once that day is far enough back; from then on no pull
// request can merge (23 December 2026: nothing merged for more than four hours, and that night a test failed for a
// quarter of an hour after midnight). Everything moves together: the tests, the servers and browsers they start, and a
// database of its own. With one of them left on today's date, correct tests would fail.
//   VERIFY_LATER_TESTS   run these instead of the change's (comma-separated files, or all)
//   VERIFY_LATER_AT      from this moment instead (2027-01-01T00:31+08:00)
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { webEnvironment } from "../../apps/web/runtime-env.ts";
import { composeDbImage } from "./ci-db.ts";
import { capture, type Log, openLog, probe, ROOT, run, start } from "./lib.ts";
import { installPgTools } from "./pg-tools.ts";

/**
 * When the tests run again. Fourteen months on, every "within twelve months" has run out. Half an hour into the day is
 * where "today" and "a little earlier" part: 30 minutes ago is still today, 45 minutes ago is not.
 */
export function laterMoment(now = Date.now()): number {
  const beijing = new Date(now + 8 * 3_600_000);
  return Date.UTC(beijing.getUTCFullYear(), beijing.getUTCMonth() + 14, 1, 0, 31) - 8 * 3_600_000;
}
const DATABASE_TESTS = "tests";
const WEB_TESTS = "apps/web/tests";
const TEST_ROOTS = [DATABASE_TESTS, WEB_TESTS, "packages/contracts/tests", "scripts/verify/tests"];
/** A helper more test files use than this is not followed: editing it would run most of the suite again. */
const WIDE = 40;
/** A change to more test files than this is not run again: all the checks together have 45 minutes on GitHub. */
const MANY = 150;

const rootOf = (file: string) => TEST_ROOTS.find((dir) => file.startsWith(`${dir}/`));
const isTest = (file: string) => file.endsWith(".test.ts");
const allFiles = (root: string) =>
  TEST_ROOTS.filter((dir) => existsSync(path.join(root, dir))).flatMap((dir) =>
    readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" }).map((name) => `${dir}/${name}`),
  );

/** The test files of a change: those it adds or edits, and those that use a helper or fixture it edits. */
export function laterTests(changed: readonly string[], root = ROOT): { files: string[]; wide: string[] } {
  const all = allFiles(root);
  const code = new Map(all.filter((file) => file.endsWith(".ts")).map((file) => [file, readFileSync(path.join(root, file), "utf8")]));
  // Found by name, so that a server started as a program counts like an import; a fixture whose name the test puts
  // together is found by its folder. Too many is only slower.
  const usersOf = (used: string): string[] => {
    for (let at = used; !TEST_ROOTS.includes(at) && path.basename(at) !== "fixtures"; at = path.dirname(at)) {
      const users = [...code].filter(([file, text]) => file !== used && ["/", '"', "'", "`"].some((before) => text.includes(before + path.basename(at))));
      if (users.length || used.endsWith(".ts")) return users.map(([file]) => file);
    }
    return [];
  };
  const files = new Set<string>();
  const wide: string[] = [];
  for (const file of all.filter((name) => changed.includes(name))) {
    const reached = new Set([file]);
    for (const used of reached) if (!isTest(used)) for (const user of usersOf(used)) reached.add(user);
    const tests = [...reached].filter(isTest);
    if (tests.length > WIDE) wide.push(file);
    else for (const test of tests) files.add(test);
  }
  return { files: [...files].sort(), wide };
}

/** The library that moves the clock, or null where there is no way to build it (not Linux, no C compiler). */
export function buildClock(dir: string): string | null {
  if (process.platform !== "linux") return null;
  const library = path.join(dir, "later-clock.so");
  const flags = ["-shared", "-fPIC", "-O2", "-nostdlib", "-fno-stack-protector"];
  const built = spawnSync("cc", [...flags, "-o", library, path.join(import.meta.dirname, "later-clock.c")], { encoding: "utf8" });
  if (built.error) return null;
  if (built.status !== 0) throw new Error(`later-clock.c does not compile:\n${built.stderr}`);
  return library;
}

/** What a program is started with to live `seconds` later. */
export const clockEnv = (library: string, seconds: number) => ({
  LD_PRELOAD: library,
  LATER_CLOCK_SECONDS: String(seconds),
  NODE_OPTIONS: `--import ${pathToFileURL(path.join(import.meta.dirname, "later-clock-children.mjs")).href}`,
});

const secondsTo = (moment: number) => Math.round((moment - Date.now()) / 1_000);

/** A clock that did not move would pass every test: whoever tells the time has to be checked. */
function checkClock(whose: string, told: string | null, seconds: number): void {
  if (!told || !(Math.abs(Number(told) - Date.now() - seconds * 1_000) < 60_000)) throw new Error(`the clock of ${whose} did not move (it says ${told})`);
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

/** An empty server from the site's own image, on the later clock. Its container goes with `stop`, or with this process. */
async function laterDatabase(library: string, seconds: number, dir: string, log: Log, env: NodeJS.ProcessEnv) {
  const image = composeDbImage(readFileSync(path.join(ROOT, "docker-compose.yml"), "utf8"));
  const name = `amp-later-db-${randomBytes(4).toString("hex")}`;
  const port = await freePort();
  const own = openLog(`${log.file}.database.log`);
  const container = ["--rm", "--name", name, "--publish", `127.0.0.1:${port}:5432`, "--volume", `${library}:/later-clock.so:ro`];
  const settings = { LD_PRELOAD: "/later-clock.so", LATER_CLOCK_SECONDS: String(seconds), POSTGRES_HOST_AUTH_METHOD: "trust" };
  const variables = Object.entries(settings).flatMap(([key, value]) => ["--env", `${key}=${value}`]);
  // Nothing in it outlives the stage, so it need not wait for the disk.
  const server = start("docker", ["run", ...container, ...variables, image, "postgres", "-c", "fsync=off", "-c", "synchronous_commit=off"], {
    log: own,
    env,
    shutdownMs: 20_000,
  });
  const stop = async () => void (await run("docker", ["rm", "--force", "--volumes", name], { log, env }));
  try {
    const client = { ...env, PGHOST: "127.0.0.1", PGPORT: String(port), PGUSER: "postgres", PGDATABASE: "postgres" };
    for (let tries = 0; probe("pg_isready", [], client) === null; tries++) {
      if (server.exitCode !== null || tries === 240) throw new Error(`the later database did not start:\n${readFileSync(own.file, "utf8").slice(-2_000)}`);
      await sleep(500);
    }
    checkClock("the database", probe("psql", ["-XAtqc", "SELECT extract(epoch FROM now()) * 1000"], client), seconds);
    const created = await capture("psql", ["-XAtqc", "CREATE DATABASE amp_later_ci"], { log, env: client });
    if (created.code !== 0) throw new Error("could not create a database on the later server");
    return { url: `postgres://postgres@127.0.0.1:${port}/amp_later_ci`, tools: installPgTools(name, port, image, path.join(dir, "bin")), stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

interface LaterRun {
  files: readonly string[];
  /** The moment the tests start at, in milliseconds. */
  at: number;
  library: string;
  dir: string;
  log: Log;
  /** The environment these tests get today, and what the backend tests get for a database. */
  env: NodeJS.ProcessEnv;
  databaseEnv: (url: string) => NodeJS.ProcessEnv;
}
/** The backend tests, on a database that lives at the same moment; returns those that fail. */
async function backendFailures(files: readonly string[], { at, library, dir, log, env, databaseEnv }: LaterRun): Promise<string[]> {
  const seconds = secondsTo(at);
  const database = await laterDatabase(library, seconds, dir, log, env);
  try {
    const own = openLog(path.join(dir, "backend.log"));
    const today = databaseEnv(database.url);
    const code = await run("node", ["scripts/verify/test-files.ts", ...files], {
      log: own,
      env: { ...today, PATH: `${database.tools}${path.delimiter}${today.PATH}`, ...clockEnv(library, seconds) },
      timeoutMs: 30 * 60_000,
      shutdownMs: 15_000,
    });
    const output = readFileSync(own.file, "utf8");
    log.line(output);
    const named = [...output.matchAll(/^Test file failed: (\S+) /gm)].map((match) => match[1]!);
    if (code !== 0 && !named.length) throw new Error(`the backend tests did not run to the end (exit ${code}):\n${output.slice(-1_500)}`);
    return named;
  } finally {
    await database.stop();
  }
}

/** The tests that need no database, a few at a time; returns those that fail. */
async function otherFailures(files: readonly string[], { at, library, dir, log, env }: LaterRun): Promise<string[]> {
  const seconds = secondsTo(at);
  const clock = clockEnv(library, seconds);
  checkClock("a test process", probe(process.execPath, ["-p", "Date.now()"], { ...env, ...clock }), seconds);
  const failed: string[] = [];
  const waiting = [...files];
  const worker = async () => {
    for (let file = waiting.shift(); file; file = waiting.shift()) {
      const own = openLog(path.join(dir, `${path.basename(file)}.log`));
      const today = rootOf(file) === WEB_TESTS ? webEnvironment(env) : env;
      if ((await run("node", ["--test", file], { log: own, env: { ...today, ...clock }, timeoutMs: 10 * 60_000 })) !== 0) failed.push(file);
      log.line(readFileSync(own.file, "utf8"));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 1) }, worker));
  return failed;
}

/** Runs the files from that moment on and returns those it breaks. */
export async function runLater(options: LaterRun): Promise<string[]> {
  const failures = async (files: readonly string[]) => {
    const backend = files.filter((file) => rootOf(file) === DATABASE_TESTS);
    const other = files.filter((file) => !backend.includes(file));
    return [...(backend.length ? await backendFailures(backend, options) : []), ...(other.length ? await otherFailures(other, options) : [])].sort();
  };
  const first = await failures(options.files);
  // The moment breaks a test every time: what passes when asked again failed for another reason, and that is the test stage's to report.
  return first.length ? failures(first) : [];
}

/** The stage. `quick` is npm run check, which has no database: there GitHub runs the backend tests. */
export async function laterClock(options: {
  changed: readonly string[];
  quick: boolean;
  log: Log;
  env: NodeJS.ProcessEnv;
  databaseEnv: (url: string) => NodeJS.ProcessEnv;
}): Promise<{ status: "pass" | "fail" | "skipped"; note: string }> {
  const { changed, quick, log, env, databaseEnv } = options;
  const asked = [...new Set((process.env.VERIFY_LATER_TESTS ?? "").split(",").filter(Boolean))];
  const at = process.env.VERIFY_LATER_AT ? Date.parse(process.env.VERIFY_LATER_AT) : laterMoment();
  const { files, wide } = asked.length ? { files: asked[0] === "all" ? allFiles(ROOT).filter(isTest).sort() : asked, wide: [] } : laterTests(changed);
  const followed = wide.length ? `; not followed, too many tests use it: ${wide.join(", ")}` : "";
  if (!files.length) return { status: "pass", note: `no test file added or edited${followed}` };
  if (!asked.length && files.length > MANY)
    return { status: "pass", note: `${files.length} test files: too many to run again here, do it by hand (scripts/verify/README.md)` };
  const dir = mkdtempSync(path.join(tmpdir(), "amp-later-clock-"));
  try {
    const library = buildClock(dir);
    if (!library) return { status: "skipped", note: "needs Linux and a C compiler" };
    const built = existsSync(path.join(ROOT, "apps/web/build"));
    const docker = !quick && probe("docker", ["info", "--format", "{{.ServerVersion}}"]) !== null;
    const can = (file: string) => (rootOf(file) === WEB_TESTS ? built : rootOf(file) === DATABASE_TESTS ? docker : true);
    const runnable = files.filter(can);
    const left = files.length - runnable.length;
    const rest = `${left ? `; ${left} not run here (${quick ? "GitHub runs them" : "they need Docker or the web build"})` : ""}${followed}`;
    const moment = `${new Date(at + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ")} Beijing time`;
    log.line(`from ${moment}: ${runnable.join(" ") || "none"}`);
    const failed = runnable.length ? await runLater({ files: runnable, at, library, dir, log, env, databaseEnv }) : [];
    if (failed.length)
      return {
        status: "fail",
        note: `at ${moment} these fail: ${failed.join(", ")}. If they pass today, the test or its fixture writes a day down, or takes "today" and "a while ago" from two readings of the clock: count from one now, and hand that now to the code${rest}`,
      };
    return { status: left && !quick ? "skipped" : "pass", note: `${runnable.length} test files also pass at ${moment}${rest}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
