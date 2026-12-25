// make verify: every check that needs no real model, run on a clean checkout of one commit, ending in a receipt bound to
// that commit (scripts/verify/README.md). Any machine can run all of it; GitHub Actions runs the same stages on several
// machines at once and the last one puts the receipt together (.github/workflows/verify.yml).
//   node scripts/verify/run.ts [--sha <40 hex>] [--only a,b] [--allow-dirty]
//   node scripts/verify/run.ts --quick               npm run check: the fast subset, no receipt
//   node scripts/verify/run.ts --part web --shard 1/2    one machine's share, written to .verify/parts/
//   node scripts/verify/run.ts --parts .verify/parts     the rest, with the other machines' shares read from there
// Environment (nothing else from the caller's environment reaches the checks, see childEnv):
//   VERIFY_DATABASE_URL  PostgreSQL database named *_ci or *_test, dropped and recreated (default DATABASE_URL)
//   VERIFY_BASE          ref the change is compared with (default origin/main, else main)
//   VERIFY_EXECUTOR_ID   a name for this machine in the receipt (never the host name)
//   VERIFY_PASS_ENV      extra variable names the checks may see, comma-separated
//   VERIFY_WEB_PORT / VERIFY_API_PORT   ports of the site the smoke stage starts (default 3000 / 3001)
// The receipt says `scope: full` only when every stage ran and passed; nothing else can be merged or released.
import { randomBytes } from "node:crypto";
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { webEnvironment } from "../../apps/web/runtime-env.ts";
import { rehearsalEvidence } from "../../deploy/check-local-release.ts";
import { siteChildEnvironments } from "./api-harness.ts";
import { checkApiTopology } from "./api-topology.ts";
import { laterClock } from "./later-clock.ts";
import { capture, git, type Log, openLog, probe, ROOT, run, sha256, sha256File, start, stopAll, stopSite, tryGit } from "./lib.ts";
import { foreignNames } from "./names.ts";
import { changedSince, prProblems } from "./pr-check.ts";
import { scanSecrets } from "./secrets.ts";
import { checkWebSplit } from "./web-split.ts";

const PASS_ENV = [
  ...["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "TERM", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME"],
  ...["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR"],
  ...["DOCKER_HOST", "DOCKER_CONFIG", "E2E_BROWSER_PATH", "PLAYWRIGHT_BROWSERS_PATH", "npm_config_registry"],
];

/** Where a stage runs on GitHub: `main` is the job that writes the receipt, the others are machines of their own. */
type Part = "main" | "code" | "web" | "db";
type Status = "pass" | "fail" | "skipped";
interface Outcome {
  status: Status;
  note?: string;
}
interface Ctx {
  log: Log;
  head: string;
  base: string | null;
  /** The database's URL; null when there is none. */
  db: string | null;
  quick: boolean;
  /** This machine's share of the tests, e.g. 1/2. */
  shard: string;
}
interface Stage {
  name: string;
  part: Part;
  quick?: boolean;
  /** Seconds, needs no build: runs first, and a failure stops the rest of a full run. */
  gate?: boolean;
  after?: string[];
  needsDb?: boolean;
  run: (ctx: Ctx) => Promise<Outcome>;
}

const option = (name: string) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const list = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const webPort = Number(process.env.VERIFY_WEB_PORT || 3000);
const apiPort = Number(process.env.VERIFY_API_PORT || 3001);

/** The environment the checks run with: an allowlist of the caller's variables plus what the stage sets. */
function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NO_COLOR: "1", TZ: "UTC" };
  for (const key of [...PASS_ENV, ...list(process.env.VERIFY_PASS_ENV)]) if (process.env[key] !== undefined) env[key] = process.env[key];
  return { ...env, ...extra };
}

/** psql connection variables for a database URL (so no password appears on a command line). */
function pgEnv(url: string, database?: string): Record<string, string> {
  const u = new URL(url);
  const of = decodeURIComponent;
  return { PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: of(u.username), PGPASSWORD: of(u.password), PGDATABASE: database ?? of(u.pathname.slice(1)) };
}

function databaseUrl(): string | null {
  const url = process.env.VERIFY_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) return null;
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!/^\w+_(ci|test)$/.test(name)) throw new Error(`the verify database must be named *_ci or *_test (got "${name}"); it is dropped and recreated`);
  return url;
}

/** Settings the site needs in the smoke check and the backend tests. */
const siteEnv = (url: string): Record<string, string> => ({
  DATABASE_URL: url,
  SITE_URL: `http://127.0.0.1:${webPort}`,
  API_BASE_URL: `http://127.0.0.1:${apiPort}`,
  WEB_PORT: String(webPort),
  API_PORT: String(apiPort),
  SESSION_SECRET: randomBytes(24).toString("hex"),
  PUBLIC_RATE_LIMIT_SECRET: randomBytes(24).toString("hex"),
});

async function healthy(origin: string, seconds: number): Promise<boolean> {
  for (let i = 0; i < seconds; i++) {
    if (
      await fetch(`${origin}/api/health`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return true;
    await sleep(1000);
  }
  return false;
}

const portFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });

const fail = (note: string): Outcome => ({ status: "fail", note });
const pass = (note?: string): Outcome => ({ status: "pass", note });
const problems = (lines: string[], log: Log, ok: string): Outcome => {
  for (const line of lines) log.line(line);
  return lines.length ? fail(lines.length === 1 ? lines[0] : `${lines.length} problems (first: ${lines[0]})`) : pass(ok);
};
const MINUTE = 60_000;
/** A stage that is one command. */
const command =
  (cmd: string, args: string[], ok?: string, timeoutMs = 15 * MINUTE) =>
  async ({ log }: Ctx): Promise<Outcome> => {
    const code = await run(cmd, args, { log, env: childEnv(), timeoutMs });
    return code === 0 ? pass(ok) : fail(`${[cmd, ...args].join(" ")} exited with ${code}`);
  };

/** What the receipt says besides the stages. */
const evidence: Record<string, unknown> = { secret_scan: null, audit: null, local_rehearsal: null };

export const STAGES: Stage[] = [
  {
    name: "migrations-kept",
    part: "main",
    gate: true,
    quick: true,
    run: async ({ log, base }) =>
      base
        ? problems(prProblems(changedSince(base), null), log, "no merged migration is changed or deleted")
        : fail("no base commit to compare with: fetch main, or set VERIFY_BASE"),
  },
  {
    name: "secrets",
    part: "main",
    gate: true,
    run: async ({ log, base, head }) => {
      // The change's own commits; on the base itself (main after a merge), its last commit.
      const from = base && base !== head ? base : tryGit(["rev-parse", "--verify", "-q", `${head}^`]);
      const scan = await scanSecrets(from, head, log, childEnv());
      evidence.secret_scan = scan;
      return scan.findings ? fail(`${scan.findings} possible secrets (see the log for file and line)`) : pass(`${scan.range}: 0 findings`);
    },
  },
  {
    // What holds of the repository itself: folders and imports, names, pinned tools, the workflow, links in the docs.
    name: "rules",
    part: "code",
    quick: true,
    run: command("node", ["--test", "scripts/verify/tests/*.test.ts", "deploy/preview/reader.test.mjs"], "folders, names, pins, workflow and documents"),
  },
  {
    name: "format-lint",
    part: "code",
    quick: true,
    run: command("npx", ["biome", "ci", "--error-on-warnings", "--colors=off", "."]),
  },
  { name: "typecheck", part: "code", quick: true, run: command("npm", ["run", "typecheck"]) },
  { name: "contracts", part: "code", quick: true, run: command("npm", ["run", "contracts:check"], "generated contracts and route examples") },
  {
    name: "audit",
    part: "main",
    run: async ({ log }) => {
      const { code, stdout } = await capture("npm", ["audit", "--audit-level=high", "--json"], { log, env: childEnv(), timeoutMs: 5 * MINUTE });
      let found: Record<string, number>;
      try {
        found = (JSON.parse(stdout) as { metadata: { vulnerabilities: Record<string, number> } }).metadata.vulnerabilities;
      } catch {
        return fail(`npm audit gave no report (exit ${code}); the advisory service may be unreachable from here`);
      }
      evidence.audit = { tool: "npm audit --audit-level=high", date: new Date().toISOString().slice(0, 10), vulnerabilities: found };
      const blocking = (found.high ?? 0) + (found.critical ?? 0);
      return blocking ? fail(`${blocking} high or critical advisories: update the packages`) : pass(`0 high or critical (${JSON.stringify(found)})`);
    },
  },
  {
    name: "build-web",
    part: "main",
    run: async (ctx) => {
      const built = await command("npm", ["run", "build", "--workspace", "@amp/web"])(ctx);
      if (built.status !== "pass") return built;
      const output = globSync("apps/web/build/**/*.*", { cwd: ROOT }).filter((file) => statSync(path.join(ROOT, file)).isFile());
      return problems([...foreignNames(output), ...checkWebSplit(ROOT)], ctx.log, "nothing of the admin in what readers download");
    },
  },
  { name: "e2e-smoke", part: "code", after: ["build-web"], run: command("npm", ["run", "e2e:smoke"], "the built site in a browser, with axe") },
  {
    name: "test-web",
    part: "web",
    after: ["build-web"],
    // The tests start the production server, so they need the build.
    run: async ({ log, shard }) => {
      const files = readdirSync(path.join(ROOT, "apps/web/tests"), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".test.ts"));
      const args = ["--test", `--test-shard=${shard}`, "--test-reporter=spec", ...files.map((name) => `apps/web/tests/${name}`).sort()];
      const code = await run("node", args, { log, env: webEnvironment(childEnv()), timeoutMs: 20 * MINUTE });
      return code === 0 ? pass(shares(shard)) : fail(`web tests exited with ${code}`);
    },
  },
  {
    name: "migrations",
    part: "main",
    needsDb: true,
    run: async ({ log, db }) => {
      const env = childEnv({ DATABASE_URL: db! });
      const name = pgEnv(db!).PGDATABASE;
      const admin = { log, env: childEnv(pgEnv(db!, "postgres")) };
      const recreate = ["-qX", "-v", "ON_ERROR_STOP=1", "-c", `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`, "-c", `CREATE DATABASE "${name}"`];
      if ((await run("psql", recreate, admin)) !== 0) return fail(`could not recreate database ${name}`);
      if ((await run("node", ["scripts/migrate.ts"], { log, env })) !== 0) return fail("migrations failed on an empty database");
      return (await run("node", ["scripts/seed.ts"], { log, env })) === 0 ? pass("an empty database, migrated and seeded") : fail("the seed failed");
    },
  },
  {
    name: "smoke",
    part: "main",
    after: ["build-web", "migrations"],
    needsDb: true,
    run: async ({ log, db }) => {
      for (const port of [webPort, apiPort]) if (!(await portFree(port))) return fail(`port ${port} is in use (set VERIFY_WEB_PORT / VERIFY_API_PORT)`);
      // Nothing is collected and no model is asked.
      const site = siteChildEnvironments(childEnv({ ...siteEnv(db!), COLLECT_ENABLED: "false", MODEL_CALLS_ENABLED: "false" }));
      const [web, api] = [`http://127.0.0.1:${webPort}`, `http://127.0.0.1:${apiPort}`];
      const children: ReturnType<typeof start>[] = [];
      try {
        children.push(start("node", ["apps/api/src/main.ts"], { log, env: site.api }));
        children.push(start("node", ["server.ts"], { log, env: site.web, cwd: path.join(ROOT, "apps/web") }));
        for (const origin of [web, api]) if (!(await healthy(origin, 60))) return fail(`${origin} did not answer /api/health within 60 s`);
        const topology = await checkApiTopology({ webUrl: web, apiUrl: api, privateHost: site.web.PRIVATE_HOST });
        if (topology.length) return problems(topology, log, "");
        const env = childEnv({ PRIVATE_HOST: site.web.PRIVATE_HOST! });
        if ((await run("node", ["scripts/smoke.ts", "--base", web], { log, env })) !== 0) return fail("smoke check failed");
        const mcp = await run("node", ["scripts/mcp-check.ts", `${web}/api/mcp`], { log, env, timeoutMs: 2 * MINUTE });
        return mcp === 0 ? pass("pages, feeds, interfaces and every MCP tool answer") : fail(`MCP check exited with ${mcp}`);
      } finally {
        await stopSite(children);
      }
    },
  },
  {
    name: "test-db",
    part: "db",
    after: ["build-web"],
    needsDb: true,
    run: async ({ log, db, shard }) => {
      const code = await run("node", ["scripts/verify/test-files.ts", "--shard", shard], {
        log,
        env: childEnv(siteEnv(db!)),
        timeoutMs: 30 * MINUTE,
        shutdownMs: 15_000,
      });
      return code === 0 ? pass(shares(shard)) : fail(`backend tests exited with ${code}`);
    },
  },
  {
    name: "later-clock",
    part: "code",
    quick: true,
    after: ["build-web"],
    run: async ({ log, base, quick }) => {
      if (!base) return { status: "skipped", note: "no base ref to compare with (set VERIFY_BASE)" };
      const changed = [git(["diff", "--name-only", base]), git(["ls-files", "--others", "--exclude-standard"])].flatMap((lines) => lines.split("\n"));
      return laterClock({ changed, quick, log, env: childEnv(), databaseEnv: (url) => childEnv(siteEnv(url)) });
    },
  },
  {
    name: "compose-smoke",
    part: "main",
    run: async ({ log, head }) => {
      if (probe("docker", ["info", "--format", "{{.ServerVersion}}"]) === null || probe("docker", ["compose", "version"]) === null)
        return { status: "skipped", note: "no Docker here" };
      if (!(await portFree(webPort))) return fail(`port ${webPort} is in use (set VERIFY_WEB_PORT)`);
      // A clean export of the commit, so the build never sees a local .env, node_modules or build output.
      const dir = mkdtempSync(path.join(tmpdir(), "amp-verify-"));
      const project = `amp-verify-${head.slice(0, 12)}`;
      const env = childEnv({ PORT: String(webPort), COMPOSE_PROJECT_NAME: project });
      const at = { log, env, cwd: dir, timeoutMs: 30 * MINUTE };
      const compose = (...args: string[]) => run("docker", ["compose", "-p", project, ...args], at);
      const inside = (...args: string[]) => compose("run", "--rm", "--no-deps", "--entrypoint", "node", "setup", ...args);
      try {
        if ((await run("sh", ["-c", `git archive --format=tar "$1" | tar -xf - -C "$2"`, "sh", head, dir], { log, env })) !== 0) return fail("export failed");
        // A throwaway site: nothing is collected and no model is asked.
        if ((await run("node", ["scripts/init-env.ts", "--llm-key", "ci-not-a-real-key"], at)) !== 0) return fail("init-env failed");
        const dotenv = path.join(dir, ".env");
        const settings = readFileSync(dotenv, "utf8")
          .replace(/^COLLECT_ENABLED=.*$/m, "COLLECT_ENABLED=false")
          .replace(/^MODEL_CALLS_ENABLED=.*$/m, "MODEL_CALLS_ENABLED=false");
        writeFileSync(dotenv, `${settings}\nMCP_ALLOWED_HOSTS=web\n`);
        if ((await compose("up", "-d", "--build")) !== 0) return fail("docker compose up --build failed");
        if (!(await healthy(`http://127.0.0.1:${webPort}`, 180))) return fail("the site did not answer /api/health within 180 s");
        if ((await inside("scripts/smoke.ts", "--base", "http://web:3000")) !== 0) return fail("smoke check inside compose failed");
        if ((await inside("scripts/verify/api-topology.ts", "http://web:3000", "http://api:3001")) !== 0) return fail("API topology inside compose failed");
        const image = await capture("docker", ["--host", "unix:///var/run/docker.sock", "image", "inspect", "amp-app", "--format", "{{.Id}}"], { log, env });
        const previous = image.stdout.trim();
        if (image.code !== 0 || !/^sha256:[a-f0-9]{64}$/.test(previous)) return fail("the image built here has no identity");
        if ((await compose("down", "-v")) !== 0) return fail("clean-up failed before the rehearsal");
        // The release tool installs a version that does not start, notices, and goes back.
        const record = `${log.file}.${randomBytes(8).toString("hex")}.local-release.json`;
        const code = await run("node", ["deploy/check-local-release.ts", "--sha", head, "--previous", previous, "--record", record], {
          log,
          env,
          timeoutMs: 15 * MINUTE,
          shutdownMs: 300_000,
        });
        const read = (file: string) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
        const input = { sha: head, previous, fixtureSha256: sha256File("deploy/fixtures/unhealthy-api.ts") };
        const rehearsal = rehearsalEvidence(code, input, read(`${record}.images.json`), read(record));
        evidence.local_rehearsal = rehearsal;
        return rehearsal.accepted
          ? pass("the image starts and answers; a version that does not start was rolled back")
          : fail(`the rollback rehearsal failed; evidence ${path.relative(ROOT, record)}`);
      } finally {
        if (existsSync(path.join(dir, "docker-compose.yml"))) {
          await compose("logs", "--tail", "80");
          await compose("down", "-v");
        }
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
];
const shares = (shard: string) => (shard === "1/1" ? undefined : `share ${shard}`);

// ---------- the run ----------

type Result = { name: string; status: Status; duration_s: number; note?: string };
interface PartFile {
  part: string;
  shard: string;
  git: { sha: string; tree: string; lockfile_sha256: string };
  stages: Result[];
}
const treeState = () => ({
  sha: git(["rev-parse", "HEAD"]),
  tree: git(["rev-parse", "HEAD^{tree}"]),
  lockfile_sha256: sha256File("package-lock.json"),
  changes: git(["status", "--porcelain=v1", "--untracked-files=all"]),
});
/** What a failed stage wrote: its end on a developer's screen; all of it on GitHub, where no file is kept. */
function show(text: string) {
  if (!process.env.GITHUB_ACTIONS)
    return console.log(
      text
        .trimEnd()
        .split("\n")
        .slice(-60)
        .map((line) => `    | ${line}`)
        .join("\n"),
    );
  // stop-commands: nothing in it is read as a command to GitHub.
  const end = randomBytes(16).toString("hex");
  console.log(`::stop-commands::${end}\n${text}\n::${end}::`);
}
const logName = (index: number, name: string) => `${String(index + 1).padStart(2, "0")}-${name}.log`;

/**
 * What the other machines found for one stage: every share present once, from this very commit. A machine writes its
 * share only when everything on it passed, so one that failed or never ran is missing here.
 */
export function fromParts(stage: string, files: PartFile[], here: PartFile["git"]): { outcome: Outcome; seconds: number } {
  const found = files.flatMap((file) => file.stages.filter(({ name }) => name === stage).map((result) => ({ ...result, file })));
  const total = Number(found[0]?.file.shard.split("/")[1] ?? 1);
  const shards = found.map(({ file }) => file.shard).sort();
  const wanted = Array.from({ length: total }, (_, i) => `${i + 1}/${total}`).sort();
  const seconds = Math.max(0, ...found.map(({ duration_s }) => duration_s));
  const bad = (note: string) => ({ outcome: fail(note), seconds });
  if (!found.length || shards.join() !== wanted.join()) return bad(`shares of ${stage}: ${shards.join(", ") || "none"}; a machine failed or did not run`);
  if (found.some(({ status }) => status !== "pass")) return bad("a share did not pass");
  if (found.some(({ file: { git: at } }) => at.sha !== here.sha || at.tree !== here.tree || at.lockfile_sha256 !== here.lockfile_sha256))
    return bad("a share is of another commit");
  const notes = [...new Set(found.map(({ note }) => note).filter((note) => note && !/^share /.test(note)))];
  return { outcome: pass([`on ${total === 1 ? "a machine of its own" : `${total} machines`}`, ...notes].join("; ")), seconds };
}

/**
 * The stage that decides, or null. Run by hand, a stage this machine cannot run (no Docker, no database) is only
 * skipped; over the shares of the other machines (`strict`) the result lets a pull request in, so a skip fails too.
 */
export const failedStage = (results: Pick<Result, "name" | "status">[], strict: boolean): string | null =>
  results.find(({ status }) => status === "fail" || (strict && status === "skipped"))?.name ?? null;

async function main() {
  const quick = process.argv.includes("--quick");
  const only = list(option("--only"));
  const part = option("--part") as Part | undefined;
  const partsDir = option("--parts");
  const shard = option("--shard") ?? "1/1";
  if (!/^([1-9]\d?)\/([1-9]\d?)$/.test(shard)) throw new Error(`--shard is written 1/2, not ${shard}`);
  const before = treeState();
  const wanted = option("--sha");
  if (wanted && wanted !== before.sha) throw new Error(`HEAD is ${before.sha}, not the requested ${wanted}`);
  if (before.changes && !quick && !process.argv.includes("--allow-dirty"))
    throw new Error(`uncommitted or untracked files (commit them, or pass --allow-dirty):\n${before.changes.split("\n").slice(0, 10).join("\n")}`);
  const unknown = only.filter((name) => !STAGES.some((s) => s.name === name && (!quick || s.quick)));
  if (unknown.length) throw new Error(`no such stage${quick ? " in the quick subset" : ""}: ${unknown.join(", ")}`);

  const baseRef = process.env.VERIFY_BASE || (tryGit(["rev-parse", "--verify", "-q", "origin/main"]) ? "origin/main" : "main");
  const main = tryGit(["rev-parse", "--verify", "-q", baseRef]);
  const base = main ? tryGit(["merge-base", main, before.sha]) : null;
  const db = quick ? null : databaseUrl();
  const id = `${main === before.sha ? "main-" : ""}${before.sha.slice(0, 12)}`;
  const logDir = path.join(ROOT, ".verify", quick ? "check-logs" : "logs", part ? `${id}-${part}-${shard.replace("/", "-")}` : id);
  rmSync(logDir, { recursive: true, force: true });
  mkdirSync(logDir, { recursive: true });

  // A machine of its own also needs what its stages build on.
  const needed = new Set<string>();
  const need = (name: string) => {
    if (needed.has(name)) return;
    needed.add(name);
    for (const other of STAGES.find((s) => s.name === name)!.after ?? []) need(other);
  };
  for (const s of STAGES) if (s.part === part) need(s.name);
  const chosen = STAGES.filter((s) => (part ? needed.has(s.name) : (!quick || s.quick) && (!only.length || only.includes(s.name))));
  const stages = [...chosen.filter((s) => s.gate), ...chosen.filter((s) => !s.gate)];
  const parts = partsDir ? readdirSync(partsDir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".json")) : [];
  const shareFiles = parts.map((name) => ({ name, value: JSON.parse(readFileSync(path.join(partsDir!, name), "utf8")) as PartFile }));

  const results: Result[] = [];
  const startedAt = new Date();
  const title = quick ? "npm run check" : "make verify";
  console.log(`${title} on ${before.sha.slice(0, 12)}${part ? `, ${part} ${shard}` : ""}${base ? ` (base ${base.slice(0, 12)} from ${baseRef})` : ""}`);
  for (const [i, stage] of stages.entries()) {
    const log = openLog(path.join(logDir, logName(i, stage.name)));
    const t0 = performance.now();
    const blocked = (stage.after ?? []).find((name) => results.some((r) => r.name === name && r.status !== "pass"));
    // npm run check goes on past a failed gate: it is the loop before a commit, and all its findings at once help there.
    const gate = quick || stage.gate ? undefined : results.find((r) => r.status === "fail" && STAGES.some((s) => s.gate && s.name === r.name))?.name;
    let seconds: number | null = null;
    let outcome: Outcome;
    if (partsDir && stage.part !== "main") {
      ({ outcome, seconds } = fromParts(
        stage.name,
        shareFiles.map(({ value }) => value),
        before,
      ));
      for (const { name, value } of shareFiles)
        if (value.stages.some((s) => s.name === stage.name)) log.line(readFileSync(path.join(partsDir, name.replace(/\.json$/, ".log")), "utf8"));
    } else if (gate) outcome = { status: "skipped", note: `${gate} failed: fix it first; builds and tests were not run` };
    else if (blocked) outcome = { status: "skipped", note: `${blocked} did not pass` };
    else if (stage.needsDb && !db) outcome = { status: "skipped", note: "no database (set VERIFY_DATABASE_URL to a *_ci or *_test database)" };
    else outcome = await stage.run({ log, head: before.sha, base, db, quick, shard }).catch((error: Error) => fail(error.message));
    if (interrupted) return;
    seconds ??= Math.round((performance.now() - t0) / 100) / 10;
    log.line(`== ${stage.name}: ${outcome.status}${outcome.note ? ` — ${outcome.note}` : ""}`);
    results.push({ name: stage.name, status: outcome.status, duration_s: seconds, ...(outcome.note ? { note: outcome.note } : {}) });
    console.log(`[${i + 1}/${stages.length}] ${stage.name.padEnd(15)} ${outcome.status.padEnd(7)} ${String(seconds).padStart(6)} s  ${outcome.note ?? ""}`);
    if (outcome.status === "fail") show(readFileSync(log.file, "utf8"));
  }

  const after = treeState();
  const drift = Object.entries(before).filter(([key, value]) => after[key as keyof typeof after] !== value);
  for (const [key] of drift) console.log(`the checks changed the checkout: ${key}\n${after.changes.split("\n").slice(0, 10).join("\n")}`);
  const failed = drift.length ? "end-state" : failedStage(results, !!partsDir);
  const { changes: dirty, ...commit } = before;
  if (quick) console.log(failed ? "npm run check: failed" : "npm run check: passed (the fast subset; the pull request runs everything)");
  else if (part) {
    const complete = !failed && !dirty && results.every((r) => r.status === "pass");
    const file = path.join(ROOT, ".verify/parts", `${part}-${shard.replace("/", "-")}`);
    if (complete) {
      mkdirSync(path.dirname(file), { recursive: true });
      const own = results.filter((r) => STAGES.some((s) => s.name === r.name && s.part === part));
      writeFileSync(`${file}.json`, `${JSON.stringify({ part, shard, git: commit, stages: own } satisfies PartFile, null, 2)}\n`);
      writeFileSync(`${file}.log`, Buffer.concat(results.map((r, i) => readFileSync(path.join(logDir, logName(i, r.name))))));
    }
    console.log(complete ? `share written: ${path.relative(ROOT, file)}.json` : "no share written: not everything passed");
    if (!complete) return 1;
  } else {
    const full = !only.length && !dirty && results.length === STAGES.length && results.every((r) => r.status !== "skipped");
    const receipt = {
      receipt_version: 1,
      command: title,
      scope: full ? "full" : "focused",
      git: { ...commit, base_ref: baseRef, base, tracked_and_untracked_clean_at_start: !dirty, tracked_and_untracked_clean_at_end: !after.changes },
      executor: {
        id: process.env.VERIFY_EXECUTOR_ID || "unnamed",
        node: process.versions.node,
        npm: probe("npm", ["--version"]),
        docker: probe("docker", ["version", "--format", "{{.Server.Version}}"]),
        postgres: db ? probe("psql", ["-XAtqc", "show server_version"], { ...process.env, ...pgEnv(db) }) : null,
      },
      started_at: startedAt.toISOString(),
      finished_at: new Date().toISOString(),
      stages: results,
      exit_status: failed ? 1 : 0,
      failed_stage: failed,
      ...evidence,
      log_digest: `sha256:${sha256(Buffer.concat(results.map((r, i) => readFileSync(path.join(logDir, logName(i, r.name))))))}`,
    };
    const file = path.join(ROOT, ".verify/receipts", `${id}.json`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(receipt, null, 2)}\n`);
    console.log(`receipt ${path.relative(ROOT, file)}: ${failed ? "FAILED" : "passed"}, scope ${receipt.scope}${full ? "" : " (cannot be used to merge)"}`);
  }
  return failed ? 1 : 0;
}

let interrupted = false;
if (import.meta.main) {
  const interrupt = async () => {
    interrupted = true;
    await stopAll();
    console.error("interrupted: nothing is recorded");
    process.exit(130);
  };
  process.on("SIGINT", interrupt).on("SIGTERM", interrupt);
  process.exitCode = await main().catch((error: Error) => {
    console.error(`refusing to run: ${error.message}`);
    return 2;
  });
}
