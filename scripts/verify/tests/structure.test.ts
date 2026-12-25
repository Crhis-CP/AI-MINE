// Who may import whom. The map is docs/ARCHITECTURE.md; here are the lines that nothing else would hold: the compiler
// already refuses a path a package does not export.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { importsOf } from "../imports.ts";
import { ROOT, trackedFiles } from "../lib.ts";

/** Each package and the packages of this repository it may use. */
const USES: Record<string, string[]> = {
  "packages/contracts": [],
  "packages/backend": ["contracts", "industry", "metals", "policy", "site", "site-admin"],
  "modules/metals": ["backend", "contracts"],
  "modules/policy": ["backend", "contracts", "industry"],
  "modules/site-admin": ["backend", "contracts", "industry", "metals"],
  industry: ["site"],
  site: ["metals", "policy", "site-admin"],
  "apps/api": ["backend", "contracts", "industry", "site"],
  "apps/worker": ["backend", "contracts", "industry", "site"],
  "apps/web": ["contracts", "industry"],
};
/** The only files of the engine that may call a module by name; everything else goes through the module's hooks. */
const ENGINE_TO_MODULE = [
  "admin/source-exports.ts",
  "policy/fallback-quality.ts",
  "policy/model-evidence.ts",
  "publication/metal-prices/read.ts",
  "publication/metal-prices/refresh.ts",
  "publication/policies-reports.ts",
  "publication/policies.ts",
  "publication/site-information.ts",
  "sources/coverage-matrix.ts",
  "sources/target-catalogue.ts",
].map((file) => `packages/backend/src/${file}`);

const packageOf = (file: string) => Object.keys(USES).find((dir) => file.startsWith(`${dir}/`));
const nameOf = (specifier: string) => specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");
type Manifest = { exports?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
const manifest = (dir: string): Manifest => JSON.parse(readFileSync(path.join(ROOT, dir, "package.json"), "utf8"));
const manifests = new Map(Object.keys(USES).map((dir) => [dir, manifest(dir)]));

/** What one file may not import, given its text. */
function refused(file: string, text: string): string[] {
  const dir = packageOf(file)!;
  const { dependencies, devDependencies } = manifests.get(dir)!;
  return importsOf(text).flatMap((specifier) => {
    const no = (why: string) => [`${file}: ${specifier}: ${why}`];
    if (specifier.startsWith("node:")) return [];
    if (!specifier.startsWith(".")) {
      const name = nameOf(specifier);
      const own = name === `@amp/${path.basename(dir)}`;
      if (!own && !(name in { ...dependencies, ...devDependencies })) return no(`${dir}/package.json does not name it`);
      if (/^@amp\/(policy|metals|site-admin)$/.test(name) && dir === "packages/backend" && !ENGINE_TO_MODULE.includes(file))
        return no("the engine calls a module through its hooks (packages/backend/src/modules.ts)");
      if (dir === "packages/backend" && specifier.startsWith("@amp/site/modules")) return no("the program hands the engine its modules at start");
      if (specifier === "@amp/backend/jobs/queue" && /\benqueue\b/.test(text)) return no("jobs are sent with enqueueJob, which checks what they carry");
      return [];
    }
    const target = path.posix.join(path.posix.dirname(file), specifier);
    if (!target.startsWith(`${dir}/`)) return no("another package's file; import what the package exports");
    const [from, to] = [file, target].map((name) => /^apps\/web\/(admin|reader|shared)\//.exec(name)?.[1]);
    if (from && to && from !== to && to !== "shared") return no("the reader's pages and the admin share apps/web/shared and nothing else");
    // The part of the laws line that is being replaced: its successor may not lean on it (docs/ARCHITECTURE.md).
    if (file.startsWith("modules/policy/backend/pipeline/") && /^modules\/policy\/backend\/(domain\/|(jobs|provider)\.ts)/.test(target))
      return no("the old write side of the laws line");
    if (/\/jobs\/queue\.ts$/.test(target) && !file.endsWith("/jobs/typed-queue.ts") && /import \{[^}]*\benqueue\b[^}]*\} from "[^"]*\/queue\.ts"/.test(text))
      return no("jobs are sent with enqueueJob, which checks what they carry");
    return [];
  });
}

const sources = trackedFiles().filter((file) => /(?<!\.d)\.[cm]?[jt]sx?$/.test(file) && packageOf(file) && !/\/(tests|vendor)\//.test(file));

test("every import stays inside the lines", () => {
  assert.ok(sources.length > 500, `only ${sources.length} files were read`);
  assert.deepEqual(
    sources.flatMap((file) => refused(file, readFileSync(path.join(ROOT, file), "utf8"))),
    [],
  );
});

test("the lines catch what they are there for", () => {
  for (const [file, text] of [
    ["apps/web/reader/x.ts", 'import { db } from "@amp/backend/db";'],
    ["apps/web/reader/x.ts", 'const sql = await import("postgres");'],
    ["apps/web/reader/x.ts", 'import { ui } from "../admin/parts/ui.tsx";'],
    ["apps/web/reader/x.ts", 'import {\n  // the admin\'s "card"; a=1\n  ui, /* `b` */\n} from "../admin/parts/ui.tsx";'],
    ["apps/web/shared/x.ts", 'export * from "../reader/shell/data.ts";'],
    ["apps/api/src/x.ts", 'import { a } from "../../../packages/backend/src/db.ts";'],
    ["packages/backend/src/x.ts", 'import policy from "@amp/policy/server";'],
    ["packages/backend/src/x.ts", 'import { modules } from "@amp/site/modules/server";'],
    ["packages/backend/src/content/x.ts", 'import {\n  QUEUES,\n  enqueue,\n} from "../jobs/queue.ts";'],
    ["modules/policy/backend/x.ts", 'import { enqueue } from "@amp/backend/jobs/queue";'],
    ["modules/policy/backend/pipeline/x.ts", 'import { run } from "../jobs.ts";'],
  ] as const)
    assert.equal(refused(file, text).length, 1, `${file}: ${text}`);
  // A long comment after an export is stepped over once, not in every way it could be split.
  assert.deepEqual(importsOf(`export function a() {\n${'  // taken from "openai" once, a word or two more\n'.repeat(40)}  return 1;\n}`), []);
});

test("packages name only the packages they may use; only the engine names a database driver, and none a model's own library", () => {
  for (const [dir, { dependencies, devDependencies }] of manifests) {
    const names = Object.keys({ ...dependencies, ...devDependencies });
    assert.deepEqual(
      names.filter((name) => name.startsWith("@amp/") && !USES[dir]!.includes(name.slice(5))),
      [],
      dir,
    );
    // Models are called through the gateway, which counts what is spent.
    assert.deepEqual(
      names.filter((name) => /^(openai|ai|cohere-ai|groq-sdk|langchain|@(ai-sdk|anthropic-ai|google|langchain|mistralai|openai)\/.*)$/.test(name)),
      [],
      dir,
    );
    if (dir !== "packages/backend")
      assert.deepEqual(
        names.filter((name) => /^(postgres|pg|pg-(?!boss$).+)$/.test(name)),
        [],
        dir,
      );
  }
  const folders = new Set(trackedFiles().flatMap((file) => /^((?:apps|packages|modules)\/[^/]+)\/package\.json$/.exec(file)?.[1] ?? []));
  assert.deepEqual(
    [...folders].sort(),
    Object.keys(USES)
      .filter((dir) => dir.includes("/"))
      .sort(),
    "a new package is written in this table",
  );
});

test("nothing the web app loads leads to the server's code, however long the chain", () => {
  const known = new Set(sources);
  const file = (target: string) => [target, `${target}.ts`, `${target}.tsx`].find((name) => known.has(name));
  const loads = (from: string) =>
    importsOf(readFileSync(path.join(ROOT, from), "utf8")).flatMap((specifier) => {
      if (specifier.startsWith(".")) return file(path.posix.join(path.posix.dirname(from), specifier)) ?? [];
      const name = nameOf(specifier);
      const dir = Object.keys(USES).find((other) => name === `@amp/${path.basename(other)}`);
      const entry = dir && manifests.get(dir)!.exports?.[`.${specifier.slice(name.length)}`];
      return entry ? (file(path.posix.join(dir, entry)) ?? []) : [];
    });
  /** Every file reached from the ones in `folder`, each with the one that leads to it. */
  const reached = (folder: string) => {
    const via = new Map<string, string>(sources.filter((name) => name.startsWith(folder)).map((name) => [name, ""]));
    for (const from of via.keys()) for (const to of loads(from)) if (!via.has(to)) via.set(to, from);
    return via;
  };
  for (const [side, other] of [
    ["reader", "admin"],
    ["admin", "reader"],
  ] as const)
    assert.deepEqual(
      [...reached(`apps/web/${side}/`)].filter(([name]) => name.startsWith(`apps/web/${other}/`)),
      [],
    );
  const via = reached("apps/web/");
  assert.ok(via.size > 300 && [...via.keys()].some((name) => name.startsWith("packages/contracts/")), "the chain is followed out of the web app");
  assert.deepEqual(
    [...via].filter(([name]) => /^(packages\/backend|apps\/(api|worker))\/|^modules\/[^/]+\/(backend|server)/.test(name)),
    [],
  );
});

test("the tests of who may read and write what in the database are there", () => {
  for (const name of ["db-role-plan", "db-role-grants", "db-role-matrix", "public-role-routes"])
    assert.ok(trackedFiles().includes(`tests/${name}.test.ts`), name);
});
