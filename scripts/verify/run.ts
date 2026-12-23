import { rehearsalEvidence } from "../../deploy/check-local-release.ts";
import { checkWebSplit } from "./web-split.ts";
// make verify (scripts/verify/README.md; ADR-0017): every check that needs no real
// model, run on a clean checkout of one commit, ending in a receipt bound to that commit. Any executor can run
// it; a hosted CI is only one of them (.github/workflows/verify.yml runs this same command on GitHub-hosted
// runners, TASK-0015; ADR-0017's reversal clause). Stages: install, typecheck, build-web, web tests,
// migrations, smoke, backend tests, later-clock, compose-smoke, and the checks between them.
//   node scripts/verify/run.ts [--task TASK-nnnn] [--sha <40 hex>] [--only a,b] [--skip a,b] [--allow-dirty]
//   node scripts/verify/run.ts --quick          npm run check: the fast subset, no receipt
// Environment (nothing else from the caller's environment reaches the checks, see childEnv):
//   VERIFY_DATABASE_URL  PostgreSQL database named *_ci or *_test, dropped and recreated (default DATABASE_URL)
//   VERIFY_BASE          ref the change is compared with (default origin/main, else main)
//   VERIFY_TASK          task card, when the branch name does not say (agent/<lane>/TASK-nnnn-<slug>)
//   VERIFY_EXECUTOR_ID   a name for this executor in the receipt (never the host name)
//   VERIFY_SKIP          stages to skip, comma-separated (e.g. compose-smoke where Docker cannot pull images)
//   VERIFY_PASS_ENV      extra variable names the checks may see, comma-separated
//   VERIFY_WEB_PORT / VERIFY_API_PORT   smoke ports (default 3000 / 3001 / 3002)
// A stage that is skipped, for any reason, makes the receipt `scope: focused`: it records what ran and cannot
// be used to merge.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkBoundaries } from "./boundaries.ts";
import { checkLegacyZones, type Zone } from "./legacy-zones.ts";
import { laterClock } from "./later-clock.ts";
import { checkDataOwnership, OWNERSHIP_BASELINE, OWNERSHIP_MAP } from "./data-ownership.ts";
import { git, type Log, openLog, probe, ROOT, run, capture, sha256, sha256File, start, stopAll, tryGit } from "./lib.ts";
import { formatLint } from "./lint.ts";
import { checkNames, checkOutputs, checkOutputTree, fetchSiteOutputs } from "./names.ts";
import { cardFromBranch, pathGuard } from "./path-guard.ts";
import { scanSecrets, type SecretScan } from "./secrets.ts";
import { checkProductUpdate } from "./product-update.ts";
import { checkTasks } from "./tasks.ts";
import { checkRoleConfig } from "./role-config.ts";
import { backendTestGroups, runRoleTests } from "./role-tests.ts";
import { siteChildEnvironments } from "./api-harness.ts";
import { checkApiTopology } from "./api-topology.ts";
import { stopSiteProcesses } from "./site-processes.ts";
import { webEnvironment } from "../../apps/web/runtime-env.ts";
import { checkRuntime, checkToolchain, trackedFiles } from "./toolchain.ts";
import { sourceIdentity } from "@amp/backend/admin/sources";

const WEB_PACKAGE = "@amp/web";
const PENDING_STAGES = ["pit-checks (TASK-0011; document-control coverage is not implied by scope:full)"];
const PASS_ENV = [
  "PATH",
  "HOME",
  "USER",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TERM",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "DOCKER_HOST",
  "DOCKER_CONFIG",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "PNPM_HOME",
  "E2E_BROWSER_PATH",
  "PLAYWRIGHT_BROWSERS_PATH",
  "npm_config_registry",
];

type Status = "pass" | "fail" | "skipped";
interface Outcome {
  status: Status;
  note?: string;
}
interface Db {
  url: string;
  name: string;
}
interface Ctx {
  log: Log;
  head: string;
  base: string | null;
  task: string | null;
  db: Db | null;
  quick: boolean;
  env: (extra?: Record<string, string>) => NodeJS.ProcessEnv;
}
interface Stage {
  name: string;
  quick?: boolean;
  /** A check of the change's paperwork and hygiene that needs no build: it runs first, and its failure stops the rest. */
  gate?: boolean;
  after?: string[];
  needsDb?: boolean;
  run: (ctx: Ctx) => Promise<Outcome>;
}

/**
 * The order stages run in: the gates first, then the rest, each group as listed. A missing card, a missing reader
 * note or a broken doc link is then reported in the first minute, not after twenty minutes of builds and tests
 * (November 2026: 214 path-guard failures were each found at the end of a full run).
 */
export function runOrder<T extends { gate?: boolean }>(stages: T[]): T[] {
  return [...stages.filter((s) => s.gate), ...stages.filter((s) => !s.gate)];
}

/** The failed gate that stops `stage` from running in a full run, if any. A gate never stops another gate. */
export function stoppedBy(stage: { gate?: boolean }, results: Array<{ name: string; status: string }>, gates: ReadonlySet<string>): string | null {
  if (stage.gate) return null;
  return results.find((r) => r.status === "fail" && gates.has(r.name))?.name ?? null;
}

// ---------- arguments and environment ----------

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(name);
const option = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const list = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

if (import.meta.main && (flag("--release-check") || flag("--nightly"))) {
  // Skeletons (rules §8.1): they must not pass by accident while their stages do not exist.
  const what = flag("--nightly")
    ? "make nightly: full E2E (TASK-0008) and capacity benchmarks (TASK-0012) — not implemented yet"
    : "make release-check: artifact build, image scan, SBOM, signing, capacity and smoke (TASK-0009) — not implemented yet";
  console.error(what);
  process.exit(2);
}

const quick = flag("--quick");
const allowDirty = flag("--allow-dirty");
const only = list(option("--only"));
const skip = [...list(option("--skip")), ...list(process.env.VERIFY_SKIP)];
const passEnv = [...PASS_ENV, ...list(process.env.VERIFY_PASS_ENV)];
const webPort = Number(process.env.VERIFY_WEB_PORT || 3000);
const apiPort = Number(process.env.VERIFY_API_PORT || 3001);

/** The environment the checks run with: an allowlist of the caller's variables plus what the stage sets. */
function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NO_COLOR: "1", TZ: "UTC" };
  for (const k of passEnv) if (process.env[k] !== undefined) env[k] = process.env[k];
  return { ...env, ...extra };
}

/** psql connection variables for a database URL (so no password appears on a command line). */
function pgEnv(url: string): Record<string, string> {
  const u = new URL(url);
  return {
    PGHOST: u.hostname,
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
  };
}

function databaseFromEnv(): Db | null {
  const url = process.env.VERIFY_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) return null;
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!/_(ci|test)$/.test(name)) {
    console.error(`refusing to run: the verify database must be named *_ci or *_test (got "${name}"); it is dropped and recreated`);
    process.exit(2);
  }
  return { url, name };
}

/** A sibling database for a second, independent check (`amp_ci` → `amp_seed_ci`). */
const sibling = (db: Db, label: string): Db => {
  const name = db.name.replace(/_(ci|test)$/, `_${label}_$1`);
  const u = new URL(db.url);
  u.pathname = `/${encodeURIComponent(name)}`;
  return { url: u.toString(), name };
};

async function recreate(db: Db, log: Log): Promise<boolean> {
  const env = childEnv({ ...pgEnv(db.url), PGDATABASE: "postgres" });
  const quoted = `"${db.name.replaceAll('"', '""')}"`;
  return (
    (await run("psql", ["-qX", "-v", "ON_ERROR_STOP=1", "-c", `DROP DATABASE IF EXISTS ${quoted} WITH (FORCE)`, "-c", `CREATE DATABASE ${quoted}`], {
      log,
      env,
    })) === 0
  );
}

async function dropDb(db: Db, log: Log): Promise<void> {
  const env = childEnv({ ...pgEnv(db.url), PGDATABASE: "postgres" });
  await run("psql", ["-qX", "-c", `DROP DATABASE IF EXISTS "${db.name.replaceAll('"', '""')}" WITH (FORCE)`], { log, env });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(url: string, seconds: number): Promise<boolean> {
  for (let i = 0; i < seconds; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(1000);
  }
  return false;
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

const fail = (note: string): Outcome => ({ status: "fail", note });
const pass = (note?: string): Outcome => ({ status: "pass", note });
const fromCode = (code: number, what: string): Outcome => (code === 0 ? pass() : fail(`${what} exited with ${code}`));
const problems = (lines: string[], log: Log, ok: string): Outcome => {
  for (const l of lines) log.line(l);
  return lines.length ? fail(lines.length === 1 ? lines[0] : `${lines.length} problems (first: ${lines[0]})`) : pass(ok);
};

/** Settings the site needs in the smoke check and the backend tests. */
function siteEnv(db: Db): Record<string, string> {
  return {
    DATABASE_URL: db.url,
    SITE_URL: `http://127.0.0.1:${webPort}`,
    API_BASE_URL: `http://127.0.0.1:${apiPort}`,
    WEB_PORT: String(webPort),
    API_PORT: String(apiPort),
    SESSION_SECRET: randomBytes(24).toString("hex"),
    PUBLIC_RATE_LIMIT_SECRET: randomBytes(24).toString("hex"),
  };
}

/** Reproduce seed identity selection, including held policy entries and same-entry duplicates. */
export function industrySourceIds(root: string): string[] {
  type SeedIdentity = { id: string; kind: string; config: Record<string, unknown> };
  const news = JSON.parse(readFileSync(path.join(root, "industry/sources.json"), "utf8")) as { sources: SeedIdentity[] };
  const policy = JSON.parse(readFileSync(path.join(root, "industry/policy-sources.json"), "utf8")) as {
    sources: Array<{ id: string; status: string; collect: Omit<SeedIdentity, "id"> | null }>;
    pilot_additions?: Array<{ id: string; status: string; collect: Omit<SeedIdentity, "id"> | null }>;
  };
  if (!Array.isArray(news.sources) || !Array.isArray(policy.sources)) throw new Error("Seed catalogues must contain source arrays");
  const sources = new Map<string, SeedIdentity>();
  const identity = (entry: SeedIdentity) => {
    if (
      !entry ||
      typeof entry.id !== "string" ||
      !entry.id.trim() ||
      typeof entry.kind !== "string" ||
      !entry.config ||
      typeof entry.config !== "object" ||
      Array.isArray(entry.config)
    )
      throw new Error("Invalid seed source identity");
    return sourceIdentity(entry.config);
  };
  for (const entry of news.sources) {
    identity(entry);
    if (!sources.has(entry.id)) sources.set(entry.id, entry);
  }
  for (const entry of [...policy.sources, ...(policy.pilot_additions ?? [])]) {
    if (!entry.collect || !["ready", "needs_overseas"].includes(entry.status)) continue;
    if (typeof entry.id !== "string" || !entry.id.trim()) throw new Error("Invalid policy seed identity");
    const source = { ...entry.collect, id: `policy-${entry.id.toLowerCase()}` },
      key = identity(source);
    if (sources.has(source.id)) continue;
    if (key && [...sources.values()].some((existing) => existing.kind === source.kind && sourceIdentity(existing.config) === key)) continue;
    sources.set(source.id, source);
  }
  return [...sources.keys()].sort();
}

/** Equal counts cannot hide a missing catalogue ID replaced by an unexpected source. */
export function seedSourceMismatch(expected: string[], output: string): string | null {
  let actual: unknown;
  try {
    actual = JSON.parse(output);
  } catch {
    return "seed source IDs were not valid JSON";
  }
  if (!Array.isArray(actual) || !actual.every((id): id is string => typeof id === "string")) return "seed source IDs were not a string array";
  const ids = new Set(actual),
    want = new Set(expected);
  const missing = expected.filter((id) => !ids.has(id)),
    unexpected = [...ids].filter((id) => !want.has(id));
  if (actual.length === expected.length && ids.size === actual.length && !missing.length && !unexpected.length) return null;
  return `seeded ${actual.length} sources, catalogues require ${expected.length}; missing: ${missing.slice(0, 10).join(", ") || "none"}; unexpected: ${unexpected.slice(0, 10).join(", ") || "none"}; duplicate IDs: ${actual.length - ids.size}`;
}

const receipt: Record<string, unknown> = {};

// ---------- stages ----------

export const STAGES: Stage[] = [
  {
    name: "product-update",
    gate: true,
    quick: true,
    run: async ({ log, base }) =>
      problems(
        checkProductUpdate(
          ROOT,
          base ? [...git(["diff", "--name-only", base]).trim().split("\n"), ...git(["ls-files", "--others", "--exclude-standard"]).trim().split("\n")] : [],
          base ? tryGit(["show", `${base}:industry/release-note.json`]) : null,
        ),
        log,
        "reader note, fragment types and visible route coverage",
      ),
  },
  {
    name: "install",
    run: async ({ log, env }) => {
      const before = sha256File("package-lock.json");
      const code = await run("npm", ["ci", "--no-audit", "--no-fund"], { log, env: env(), timeoutMs: 15 * 60_000 });
      if (code !== 0) return fail(`npm ci exited with ${code}`);
      return sha256File("package-lock.json") === before ? pass() : fail("npm ci changed package-lock.json");
    },
  },
  {
    name: "toolchain",
    quick: true,
    run: async ({ log }) =>
      problems([...checkToolchain(ROOT, trackedFiles()), ...checkRuntime(probe("npm", ["--version"]))], log, "pins, lockfile, images, workflow shape"),
  },
  {
    name: "format-lint",
    quick: true,
    after: ["install"],
    run: async ({ log, env }) => problems(await formatLint(log, env()), log, "biome ci; warnings at baseline"),
  },
  {
    name: "typecheck",
    quick: true,
    after: ["install"],
    run: async ({ log, env }) => fromCode(await run("npm", ["run", "typecheck"], { log, env: env() }), "npm run typecheck"),
  },
  {
    name: "contracts",
    quick: true,
    after: ["install"],
    run: async ({ log, env }) => fromCode(await run("npm", ["run", "contracts:check"], { log, env: env() }), "generated contracts and migrated route examples"),
  },
  {
    name: "boundaries",
    quick: true,
    run: async ({ log, base }) => {
      const snapshot = base ? tryGit(["show", `${base}:scripts/verify/backend-exports.json`]) : null;
      const backend = snapshot && base ? JSON.parse(git(["show", `${base}:packages/backend/package.json`])) : null;
      const baseline = snapshot ? { snapshot: JSON.parse(snapshot), exports: backend.exports } : undefined;
      const zonesBefore = base ? tryGit(["show", `${base}:scripts/verify/legacy-zones.json`]) : null;
      const baseZones = zonesBefore ? (JSON.parse(zonesBefore) as { zones: Zone[] }).zones : undefined;
      return problems(
        [...checkBoundaries(ROOT, trackedFiles(), baseline), ...checkLegacyZones(ROOT, undefined, undefined, baseZones)],
        log,
        "workspace graph, imports and legacy zones",
      );
    },
  },
  {
    name: "names",
    gate: true,
    quick: true,
    run: async ({ log }) => problems(checkNames(ROOT, trackedFiles()), log, "original name and marks only in the licence notices; no original brand image"),
  },
  {
    name: "data-ownership",
    quick: true,
    run: async ({ log, base }) => {
      const baseline = base ? tryGit(["show", `${base}:${OWNERSHIP_BASELINE}`]) : null;
      const map = base ? tryGit(["show", `${base}:${OWNERSHIP_MAP}`]) : null;
      const previous =
        baseline && map
          ? { baseline: JSON.parse(baseline), map: JSON.parse(map), readSource: (file: string) => tryGit(["show", `${base}:${file}`], ROOT, false) }
          : undefined;
      return problems(checkDataOwnership(ROOT, previous), log, "table owners, role catalogue and no-growth SQL inventory; retained UNKNOWN sites are unproved");
    },
  },
  {
    name: "path-guard",
    gate: true,
    quick: true,
    run: async ({ log, base, head, task, quick }) => {
      if (!base) return { status: "skipped", note: "no base ref to compare with (set VERIFY_BASE)" };
      // npm run check: the working tree as it is, so a file outside the card shows before the commit, not after CI.
      const r = pathGuard(base, quick ? null : head, task);
      for (const l of r.lines) log.line(l);
      return { status: r.status, note: r.lines.length === 1 ? r.lines[0] : `${r.lines.length} lines in the log` };
    },
  },
  {
    name: "secrets",
    gate: true,
    run: async ({ log, env, base, head }) => {
      // The change's own commits; on the base itself (main after a merge), its last commit.
      const from = base && base !== head ? base : tryGit(["rev-parse", "--verify", "-q", `${head}^`]);
      const scan: SecretScan = await scanSecrets(from, head, log, env());
      receipt.secret_scan = scan;
      return scan.findings ? fail(`${scan.findings} possible secrets (see the log for file and line)`) : pass(`${scan.range}: 0 findings`);
    },
  },
  {
    name: "audit",
    after: ["install"],
    run: async ({ log, env }) => {
      const r = await capture("npm", ["audit", "--audit-level=high", "--json"], { log, env: env(), timeoutMs: 5 * 60_000 });
      let v: Record<string, number>;
      try {
        v = (JSON.parse(r.stdout) as { metadata: { vulnerabilities: Record<string, number> } }).metadata.vulnerabilities;
      } catch {
        return fail(`npm audit gave no report (exit ${r.code}); the advisory service may be unreachable from this executor`);
      }
      receipt.audit = {
        tool: "npm audit --audit-level=high",
        version: probe("npm", ["--version"]),
        datasource: `${probe("npm", ["config", "get", "registry"]) ?? "npm registry"} (bulk advisory endpoint)`,
        date: new Date().toISOString().slice(0, 10),
        vulnerabilities: v,
      };
      log.line(JSON.stringify(v));
      const blocking = (v.high ?? 0) + (v.critical ?? 0);
      return blocking
        ? fail(`${blocking} high or critical advisories (dependency-only PR route: rules §8.2)`)
        : pass(`0 high or critical (${v.moderate ?? 0} moderate, ${v.low ?? 0} low)`);
    },
  },
  {
    name: "build-web",
    after: ["install"],
    run: async ({ log, env }) => {
      const code = await run("npm", ["run", "build", "--workspace", WEB_PACKAGE], { log, env: env(), timeoutMs: 15 * 60_000 });
      if (code !== 0) return fail(`web build exited with ${code}`);
      return problems([...checkOutputTree(path.join(ROOT, "apps/web/build")), ...checkWebSplit(ROOT)], log, "brand output and public/private build isolation");
    },
  },
  {
    name: "e2e-smoke",
    after: ["build-web"],
    run: async ({ log, env }) =>
      fromCode(
        await run("npm", ["run", "e2e:smoke"], {
          log,
          env: env({ PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1" }),
          timeoutMs: 5 * 60_000,
        }),
        "production browser and axe smoke",
      ),
  },
  {
    name: "migrations",
    after: ["install"],
    needsDb: true,
    run: async ({ log, env, db }) => {
      // Empty database: all migrations, then the topics (what the backend tests expect).
      if (!(await recreate(db!, log))) return fail(`could not recreate database ${db!.name}`);
      const e = env({ DATABASE_URL: db!.url });
      if ((await run("node", ["scripts/migrate.ts"], { log, env: e })) !== 0) return fail("migrations failed on an empty database");
      if ((await run("node", ["scripts/seed.ts", "--topics-only"], { log, env: e })) !== 0) return fail("topic seed failed");
      // The full seed on a second empty database: exact IDs from both news and eligible policy catalogues.
      const seedDb = sibling(db!, "seed");
      try {
        if (!(await recreate(seedDb, log))) return fail(`could not create database ${seedDb.name}`);
        const se = env({ DATABASE_URL: seedDb.url });
        if ((await run("node", ["scripts/migrate.ts"], { log, env: se })) !== 0) return fail("migrations failed on the seed database");
        if ((await run("node", ["scripts/seed.ts"], { log, env: se })) !== 0) return fail("full seed failed");
        const seeded = await capture("psql", ["-qXAt", "-c", "select coalesce(json_agg(id order by id), '[]'::json) from sources"], {
          log,
          env: env(pgEnv(seedDb.url)),
        });
        if (seeded.code !== 0) return fail("could not read seeded source IDs");
        const want = industrySourceIds(ROOT),
          mismatch = seedSourceMismatch(want, seeded.stdout.trim());
        if (mismatch) return fail(mismatch);
        return pass(`empty-database migrations; ${want.length} seed source IDs matched`);
      } finally {
        await dropDb(seedDb, log);
      }
    },
  },
  {
    name: "role-config",
    quick: true,
    after: ["install", "migrations"],
    run: async ({ log, env, db, quick }) => {
      const invalid = checkRoleConfig(ROOT);
      if (invalid.length) return problems(invalid, log, "role configuration");
      backendTestGroups(ROOT);
      return runRoleTests({
        quick,
        hasDatabase: db !== null,
        execute: (files) =>
          run("node", [...(quick ? ["--test", "--test-timeout=120000"] : ["scripts/verify/test-files.ts"]), ...files], {
            log,
            env: env(!quick && db ? siteEnv(db) : {}),
            timeoutMs: 30 * 60_000,
            shutdownMs: 15_000,
          }),
      });
    },
  },
  {
    name: "smoke",
    after: ["build-web", "migrations"],
    needsDb: true,
    run: async ({ log, env, db }) => {
      for (const port of [webPort, apiPort]) if (!(await portFree(port))) return fail(`port ${port} is in use (set VERIFY_WEB_PORT / VERIFY_API_PORT)`);
      // The site runs with collection and model calls off.
      const e = env({ ...siteEnv(db!), COLLECT_ENABLED: "false", MODEL_CALLS_ENABLED: "false" });
      const childEnvs = siteChildEnvironments(e);
      const children: ReturnType<typeof start>[] = [];
      const base = `http://127.0.0.1:${webPort}`;
      try {
        children.push(start("node", ["apps/api/src/main.ts"], { log, env: childEnvs.api }));
        children.push(start("node", ["server.ts"], { log, env: childEnvs.web, cwd: path.join(ROOT, "apps/web") }));
        for (const origin of [base, e.API_BASE_URL!])
          if (!(await waitFor(`${origin}/api/health`, 60))) return fail("an API did not answer /api/health within 60 s");
        const topologyProblems = await checkApiTopology({
          webUrl: base,
          apiUrl: e.API_BASE_URL!,
          privateHost: childEnvs.web.PRIVATE_HOST,
        });
        if (topologyProblems.length) return problems(topologyProblems, log, "API topology");
        if ((await run("node", ["scripts/smoke.ts", "--base", base], { log, env: e })) !== 0) return fail("smoke check failed");
        // The official MCP client (it calls get_story only when the hot list has a story, so not on this empty
        // database), then the name check on what readers and machines get: whole answers, every MCP tool
        // called once (TASK-0003 :126).
        const mcp = await capture("node", ["scripts/mcp-check.ts", `${base}/api/mcp`], { log, env: e, timeoutMs: 120_000 });
        log.line(mcp.stdout);
        if (mcp.code !== 0) return fail(`MCP check exited with ${mcp.code}`);
        const site = await fetchSiteOutputs(base, childEnvs.web.PRIVATE_HOST!);
        const outputs = [...site.outputs, { label: "scripts/mcp-check.ts output", text: mcp.stdout }];
        for (const o of outputs) log.line(`name check: ${o.label}, ${o.text.length} characters`);
        return problems(
          [...site.problems, ...checkOutputs(outputs)],
          log,
          `smoke and MCP checks; no original name or mark in ${outputs.length} pages and machine outputs`,
        );
      } finally {
        await stopSiteProcesses(children);
      }
    },
  },
  {
    name: "test",
    quick: true,
    after: ["install", "build-web"],
    run: async ({ log, env, db, quick }) => {
      const failed: string[] = [];
      if ((await run("node", ["--test", "scripts/verify/tests/*.test.ts"], { log, env: env() })) !== 0) failed.push("verify self-tests");
      // The web tests start the production server, so they need the build (npm run check runs them when it exists).
      const webTests = !quick || existsSync(path.join(ROOT, "apps/web/build"));
      if (webTests && (await run("node", ["--test", "apps/web/tests/*.test.ts"], { log, env: webEnvironment(env()) })) !== 0) {
        failed.push("web tests");
        // Later backend output must not hide the browser assertion on executors without log artifacts.
        for (const line of readFileSync(log.file, "utf8").trimEnd().split("\n").slice(-160)) console.log(`    | web tests: ${line}`);
      }
      // After the smoke check, which reads an empty database: the backend tests write their own rows.
      if (
        !quick &&
        db &&
        (await run("node", ["scripts/verify/test-files.ts", ...backendTestGroups(ROOT).backend], {
          log,
          env: env(siteEnv(db)),
          timeoutMs: 30 * 60_000,
          shutdownMs: 15_000,
        })) !== 0
      )
        failed.push("backend tests");
      if (failed.length) return fail(`${failed.join(", ")} failed`);
      if (quick) return pass(webTests ? "verify self-tests and web tests" : "verify self-tests (no web build, web tests not run)");
      return db
        ? pass("verify self-tests, web and backend tests")
        : { status: "skipped", note: "verify self-tests and web tests passed; no database for the backend tests" };
    },
  },
  {
    name: "later-clock",
    quick: true,
    after: ["test"],
    run: async ({ log, env, base, quick }) => {
      if (!base) return { status: "skipped", note: "no base ref to compare with (set VERIFY_BASE)" };
      const changed = [git(["diff", "--name-only", base]), git(["ls-files", "--others", "--exclude-standard"])].flatMap((lines) => lines.split("\n"));
      return laterClock({ changed, quick, log, env: env(), databaseEnv: (url) => env(siteEnv({ url, name: "amp_later_ci" })) });
    },
  },
  {
    name: "compose-smoke",
    run: async ({ log, env, head }) => {
      if (probe("docker", ["info", "--format", "{{.ServerVersion}}"]) === null || probe("docker", ["compose", "version"]) === null) {
        return { status: "skipped", note: "no Docker on this executor" };
      }
      // A clean export of the commit, so the build never sees a local .env, node_modules or build output.
      const dir = mkdtempSync(path.join(tmpdir(), "amp-verify-"));
      const project = `amp-verify-${head.slice(0, 12)}`;
      const e = env({ PORT: String(webPort), COMPOSE_PROJECT_NAME: project });
      const compose = (...args: string[]) => run("docker", ["compose", "-p", project, ...args], { log, env: e, cwd: dir, timeoutMs: 30 * 60_000 });
      try {
        if (!(await portFree(webPort))) return fail(`port ${webPort} is in use (set VERIFY_WEB_PORT)`);
        const tar = path.join(dir, "..", `${path.basename(dir)}.tar`);
        if ((await run("git", ["archive", "--format=tar", "-o", tar, head], { log, env: e })) !== 0) return fail("git archive failed");
        const x = await run("tar", ["-xf", tar, "-C", dir], { log, env: e });
        rmSync(tar, { force: true });
        if (x !== 0) return fail("could not unpack the export");
        // A throwaway site: nothing is collected and no model is asked.
        if ((await run("node", ["scripts/init-env.ts", "--llm-key", "ci-not-a-real-key"], { log, env: e, cwd: dir })) !== 0) return fail("init-env failed");
        const dotenv = path.join(dir, ".env");
        const text = readFileSync(dotenv, "utf8")
          .replace(/^COLLECT_ENABLED=.*$/m, "COLLECT_ENABLED=false")
          .replace(/^MODEL_CALLS_ENABLED=.*$/m, "MODEL_CALLS_ENABLED=false");
        writeFileSync(dotenv, `${text}\nMCP_ALLOWED_HOSTS=web\n`);
        if ((await compose("up", "-d", "--build")) !== 0) return fail("docker compose up --build failed");
        if (!(await waitFor(`http://127.0.0.1:${webPort}/api/health`, 180))) return fail("the site did not answer /api/health within 180 s");
        await compose("ps");
        if ((await compose("run", "--rm", "--no-deps", "--entrypoint", "node", "setup", "scripts/smoke.ts", "--base", "http://web:3000")) !== 0) {
          return fail("smoke check inside compose failed");
        }
        if (
          (await compose(
            "run",
            "--rm",
            "--no-deps",
            "--entrypoint",
            "node",
            "setup",
            "scripts/verify/api-topology.ts",
            "http://web:3000",
            "http://api:3001",
          )) !== 0
        )
          return fail("compose API topology check failed");
        const seeded = await capture(
          "docker",
          [
            "compose",
            "-p",
            project,
            "exec",
            "-T",
            "db",
            "psql",
            "-U",
            "amp",
            "-d",
            "amp",
            "-Atc",
            "select coalesce(json_agg(id order by id), '[]'::json) from sources",
          ],
          {
            log,
            env: e,
            cwd: dir,
          },
        );
        if (seeded.code !== 0) return fail("compose could not read seeded source IDs");
        const want = industrySourceIds(dir),
          mismatch = seedSourceMismatch(want, seeded.stdout.trim());
        if (mismatch) return fail(`compose ${mismatch}`);
        const image = await capture("docker", ["--host", "unix:///var/run/docker.sock", "image", "inspect", "amp-app", "--format", "{{.Id}}"], { log, env: e });
        const previous = image.stdout.trim();
        if (image.code !== 0 || !/^sha256:[a-f0-9]{64}$/.test(previous)) return fail("local normal image identity unavailable");
        if ((await compose("down", "-v")) !== 0) return fail("normal Compose cleanup failed before rehearsal");
        const record = `${log.file}.${randomBytes(8).toString("hex")}.local-release.json`;
        const code = await run("node", ["deploy/check-local-release.ts", "--sha", head, "--previous", previous, "--record", record], {
          log,
          env: e,
          timeoutMs: 15 * 60_000,
          shutdownMs: 300_000,
        });
        const evidence = rehearsalEvidence(
          code,
          { sha: head, previous, fixtureSha256: sha256File("deploy/fixtures/unhealthy-api.ts") },
          existsSync(`${record}.images.json`) ? JSON.parse(readFileSync(`${record}.images.json`, "utf8")) : null,
          existsSync(record) ? JSON.parse(readFileSync(record, "utf8")) : null,
        );
        receipt.local_rehearsal = evidence;
        if (!evidence.accepted) return fail(`local fault preparation or rollback checks failed; evidence ${path.relative(ROOT, record)}`);
        return pass(`compose smoke, ${want.length} seed source IDs matched; actual unhealthy candidate recovered and rechecked on this executor`);
      } finally {
        if (existsSync(path.join(dir, "docker-compose.yml"))) {
          await compose("logs", "--tail", "80");
          await compose("down", "-v");
        }
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: "docs",
    gate: true,
    run: async ({ log, env }) => fromCode(await run("python3", ["scripts/docs-check/validate_package.py", "--strict"], { log, env: env() }), "docs check"),
  },
  {
    name: "tasks",
    gate: true,
    quick: true,
    run: async ({ log }) => {
      const r = checkTasks();
      return problems(r.problems, log, `${r.cards} task cards`);
    },
  },
];

// ---------- the run ----------

interface TreeState {
  head: string;
  tree: string;
  status: string;
  lockfile: string;
}
const treeState = (): TreeState => ({
  head: git(["rev-parse", "HEAD"]),
  tree: git(["rev-parse", "HEAD^{tree}"]),
  status: git(["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"]),
  lockfile: sha256File("package-lock.json"),
});

/** Ways a checkout can show different content than the commit says; each makes the run invalid. */
function tampering(): string[] {
  const out: string[] = [];
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_REPLACE_REF_BASE"]) {
    if (process.env[k]) out.push(`${k} is set`);
  }
  if (git(["for-each-ref", "refs/replace/"])) out.push("replacement objects (refs/replace) are present");
  if (existsSync(path.join(git(["rev-parse", "--git-common-dir"]), "info", "grafts"))) out.push(".git/info/grafts is present");
  const hidden = git(["ls-files", "-v"])
    .split("\n")
    .filter((l) => /^[a-zS] /.test(l));
  if (hidden.length) out.push(`${hidden.length} files are marked assume-unchanged or skip-worktree (first: ${hidden[0].slice(2)})`);
  return out;
}

if (import.meta.main) {
  const startState = treeState();
  const head = startState.head;
  const problemsAtStart = tampering();
  if (problemsAtStart.length) {
    for (const p of problemsAtStart) console.error(`refusing to run: ${p}`);
    process.exit(2);
  }
  const sha = option("--sha");
  if (sha && sha !== head) {
    console.error(`refusing to run: HEAD is ${head}, not the requested ${sha}`);
    process.exit(2);
  }
  const cleanAtStart = startState.status === "";
  if (!cleanAtStart && !quick && !allowDirty) {
    console.error("refusing to run: the checkout has uncommitted or untracked files (commit them, or pass --allow-dirty for a focused run)");
    console.error(startState.status.split("\n").slice(0, 10).join("\n"));
    process.exit(2);
  }

  const baseRef = process.env.VERIFY_BASE || (tryGit(["rev-parse", "--verify", "-q", "origin/main"]) ? "origin/main" : "main");
  const baseHead = tryGit(["rev-parse", "--verify", "-q", baseRef]);
  const base = baseHead ? tryGit(["merge-base", baseHead, head]) : null;
  const branch = tryGit(["rev-parse", "--abbrev-ref", "HEAD"]) ?? "";
  const task = option("--task") || process.env.VERIFY_TASK || cardFromBranch(branch);
  const db = quick ? null : databaseFromEnv();
  const onMain = baseHead === head;

  const runId = `${onMain ? "main-" : ""}${head.slice(0, 12)}`;
  const logDir = path.join(ROOT, ".verify", quick ? "check-logs" : "logs", runId);
  rmSync(logDir, { recursive: true, force: true });
  mkdirSync(logDir, { recursive: true });

  const selected = runOrder(STAGES.filter((s) => (quick ? s.quick : true)).filter((s) => !only.length || only.includes(s.name)));
  const gates = new Set(STAGES.filter((s) => s.gate).map((s) => s.name));
  const results: Array<{ name: string; status: Status; duration_s: number; note?: string }> = [];
  let current = "";
  const startedAt = new Date();

  function writeReceipt(exitStatus: number, failedStage: string | null, endState: TreeState | null): string {
    const logs = results.map((r, i) => path.join(logDir, `${String(i + 1).padStart(2, "0")}-${r.name}.log`)).filter((f) => existsSync(f));
    const full = !quick && !only.length && results.length === STAGES.length && results.every((r) => r.status !== "skipped") && cleanAtStart;
    const body = {
      receipt_version: 1,
      command: quick ? "npm run check" : "make verify",
      verify_revision: sha256(git(["ls-files", "-s", "--", "Makefile", "scripts/verify", "scripts/docs-check"])),
      scope: full ? "full" : "focused",
      git: {
        sha: head,
        tree: startState.tree,
        base_ref: baseRef,
        base,
        main_head_at_start: baseHead,
        lockfile_sha256: startState.lockfile,
        tracked_and_untracked_clean_at_start: cleanAtStart,
        tracked_and_untracked_clean_at_end: endState ? endState.status === "" : null,
      },
      task_card: task,
      executor: {
        id: process.env.VERIFY_EXECUTOR_ID || "unnamed",
        os: process.platform,
        arch: process.arch === "x64" ? "amd64" : process.arch,
        docker: probe("docker", ["version", "--format", "{{.Server.Version}}"]),
        node: process.versions.node,
        npm: probe("npm", ["--version"]),
        postgres: db ? probe("psql", ["-XAtqc", "show server_version"], { ...process.env, ...pgEnv(db.url) }) : null,
      },
      started_at: startedAt.toISOString(),
      finished_at: new Date().toISOString(),
      stages: results,
      pending_stages: PENDING_STAGES,
      exit_status: exitStatus,
      failed_stage: failedStage,
      secret_scan: receipt.secret_scan ?? null,
      audit: receipt.audit ?? null,
      local_rehearsal: receipt.local_rehearsal ?? null,
      log_digest: `sha256:${sha256(Buffer.concat(logs.map((f) => readFileSync(f))))}`,
    };
    // No receipt without both supply-chain sections (rules §8.3): it would read as a pass it is not.
    if (!quick && (!body.secret_scan || !body.audit) && body.exit_status === 0) {
      body.exit_status = 1;
      body.failed_stage = body.failed_stage ?? (!body.secret_scan ? "secrets" : "audit");
    }
    const dir = path.join(ROOT, ".verify", "receipts");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${runId}.json`);
    writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
    return path.relative(ROOT, file);
  }

  let interruption: Promise<never> | undefined;
  const interrupt = () => {
    interruption ??= (async () => {
      await stopAll();
      if (!quick) console.error(`interrupted; receipt ${writeReceipt(130, `${current || "start"} (interrupted)`, null)}`);
      process.exit(130);
    })();
  };
  process.on("SIGINT", interrupt).on("SIGTERM", interrupt);

  console.log(
    `${quick ? "npm run check" : "make verify"} on ${head.slice(0, 12)}${base ? ` (base ${base.slice(0, 12)} from ${baseRef})` : ""}${task ? `, ${task}` : ""}`,
  );
  for (const [i, stage] of selected.entries()) {
    current = stage.name;
    const log = openLog(path.join(logDir, `${String(results.length + 1).padStart(2, "0")}-${stage.name}.log`));
    const t0 = performance.now();
    let outcome: Outcome;
    const blocked = (stage.after ?? []).find((n) => results.some((r) => r.name === n && r.status !== "pass"));
    // npm run check goes on past a failed gate: it is the loop before a commit, and all its findings at once help there.
    const failedGate = quick ? null : stoppedBy(stage, results, gates);
    if (skip.includes(stage.name)) outcome = { status: "skipped", note: "skipped on request (VERIFY_SKIP / --skip)" };
    else if (failedGate) outcome = { status: "skipped", note: `${failedGate} failed: fix it first; builds and tests were not run` };
    else if (blocked) outcome = { status: "skipped", note: `${blocked} did not pass` };
    else if (stage.needsDb && !db) outcome = { status: "skipped", note: "no database (set VERIFY_DATABASE_URL to a *_ci or *_test database)" };
    else {
      try {
        outcome = await stage.run({ log, head, base, task, db, quick, env: childEnv });
      } catch (e) {
        outcome = fail((e as Error).message);
      }
    }
    if (interruption) await interruption;
    const duration = Math.round((performance.now() - t0) / 100) / 10;
    log.line(`== ${stage.name}: ${outcome.status}${outcome.note ? ` — ${outcome.note}` : ""}`);
    results.push({ name: stage.name, status: outcome.status, duration_s: duration, ...(outcome.note ? { note: outcome.note } : {}) });
    console.log(`[${i + 1}/${selected.length}] ${stage.name.padEnd(13)} ${outcome.status.padEnd(7)} ${String(duration).padStart(6)} s  ${outcome.note ?? ""}`);
    if (outcome.status === "fail") {
      const tail = readFileSync(log.file, "utf8").trimEnd().split("\n").slice(-25);
      for (const l of tail) console.log(`    | ${l}`);
    }
  }
  current = "";

  const endState = treeState();
  const drift: string[] = [];
  if (endState.head !== startState.head) drift.push("HEAD moved");
  if (endState.tree !== startState.tree) drift.push("the commit's tree changed");
  if (endState.lockfile !== startState.lockfile) drift.push("package-lock.json changed");
  if (cleanAtStart && endState.status !== "") drift.push(`the checks left files behind:\n${endState.status.split("\n").slice(0, 10).join("\n")}`);
  for (const d of drift) console.log(`drift: ${d}`);

  const failedStage = drift.length ? "end-state" : (results.find((r) => r.status === "fail")?.name ?? null);
  const exitStatus = failedStage ? 1 : 0;
  if (quick) {
    console.log(exitStatus ? "npm run check: failed" : "npm run check: passed (fast subset; merging needs a make verify receipt)");
    process.exit(exitStatus);
  }
  const file = writeReceipt(exitStatus, failedStage, endState);
  const scope = (JSON.parse(readFileSync(path.join(ROOT, file), "utf8")) as { scope: string; exit_status: number }).scope;
  const finalStatus = (JSON.parse(readFileSync(path.join(ROOT, file), "utf8")) as { exit_status: number }).exit_status;
  console.log(`receipt ${file}: ${finalStatus === 0 ? "passed" : "FAILED"}, scope ${scope}${scope === "focused" ? " (cannot be used to merge)" : ""}`);
  process.exit(finalStatus === 0 ? 0 : 1);
}
