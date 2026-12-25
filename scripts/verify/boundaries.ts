// TASK-0004 PR1: explicit public entries, module-map §3 edges, and driver / SDK ownership.
// TASK-0005 closes the contracts-to-industry edge; the other transitional edges remain recorded.
// New domains follow the module map. Root tests/ and scripts/ are integration code outside workspaces.
import { readFileSync } from "node:fs";
import path from "node:path";
import { modulePath, readModuleSyntax } from "./boundary-imports.ts";

const amp = (names: readonly string[]) => names.map((name) => `@amp/${name}`);
const PLATFORM = amp(["identity", "ops", "queue", "storage", "config", "telemetry"]);
const L0 = ["@amp/contracts", ...PLATFORM];
const DOMAIN_EDGES: Record<string, readonly string[]> = {
  "ai-gateway": [],
  sources: ["ai-gateway"],
  content: ["sources", "ai-gateway"],
  acquisition: ["sources", "content"],
  entities: ["content", "ai-gateway"],
  enrichment: ["content", "entities", "sources", "ai-gateway"],
  policy: ["content", "entities", "sources", "ai-gateway"],
  events: ["content", "enrichment", "entities", "policy", "ai-gateway"],
  editorial: ["content", "enrichment", "events", "policy"],
  publication: ["sources", "content", "enrichment", "entities", "events", "policy", "editorial"],
  reports: ["publication", "events", "policy", "enrichment", "ai-gateway"],
  feedback: ["publication"],
};
const DOMAINS = amp(Object.keys(DOMAIN_EDGES));
// The extension registry is a named engine interface; arbitrary legacy export expansion remains rejected.
const ENGINE_ENTRIES: Record<string, string> = {
  "./modules": "./src/modules.ts",
  "./http": "./src/http.ts",
  "./admin/http": "./src/admin/http.ts",
  "./sources/evidence": "./src/sources/evidence.ts",
  "./jobs/module-queues": "./src/jobs/module-queues.ts",
  "./acquisition/crawl": "./src/acquisition/crawl.ts",
  "./editorial/translation-readiness": "./src/editorial/translation-readiness.ts",
  "./operations/lane-controls": "./src/operations/lane-controls.ts",
  "./providers/model-fallback": "./src/providers/model-fallback.ts",
  "./providers/model-fallback-permit": "./src/providers/model-fallback-permit.ts",
  "./providers/permissions": "./src/providers/permissions.ts",
  "./sources/permissions": "./src/sources/permissions.ts",
  "./publication/news-links": "./src/publication/news-links.ts",
  // The analysis orchestration and the daily message, which tests drive directly.
  "./editorial/analyze-article": "./src/editorial/analyze-article.ts",
  "./operations/reconcile": "./src/operations/reconcile.ts",
  // The policy exam (TASK-1060) settles what the judges answered by the rule of the other question banks, and sits its
  // documents side by side.
  "./pipeline/accuracy/exam": "./src/accuracy/exam.ts",
  "./lib/concurrency": "./src/lib/concurrency.ts",
  // Document recognition, bought per page from the provider of the site's models: the policy line has scans and annexes
  // read with it (TASK-1062).
  "./providers/deepseek-ocr": "./src/providers/deepseek-ocr.ts",
};
export const ALLOWED_EDGES: Record<string, readonly string[]> = {
  ...Object.fromEntries(PLATFORM.map((name) => [name, L0.filter((other) => other !== name)])),
  ...Object.fromEntries(Object.entries(DOMAIN_EDGES).map(([name, deps]) => [`@amp/${name}`, [...L0, ...amp(deps)]])),
  "@amp/industry": ["@amp/site"],
  "@amp/site": ["@amp/policy", "@amp/metals", "@amp/site-admin"],
  "@amp/policy": [...L0, ...amp(DOMAIN_EDGES.policy!), "@amp/backend", "@amp/industry"],
  "@amp/site-admin": ["@amp/metals", "@amp/backend", "@amp/contracts", "@amp/industry"],
  "@amp/metals": ["@amp/backend", "@amp/contracts"],
  "@amp/contracts": [],
  "@amp/backend": ["@amp/policy", "@amp/contracts", "@amp/industry", "@amp/config", "@amp/site", "@amp/metals", "@amp/site-admin"],
  "@amp/api": ["@amp/backend", "@amp/industry", "@amp/site", ...L0, ...DOMAINS],
  "@amp/worker": ["@amp/backend", "@amp/industry", "@amp/site", ...L0, ...DOMAINS],
  "@amp/web": amp(["contracts", "industry"]),
  "@amp/testkit": L0,
};

const DRIVERS = [/^postgres$/, /^pg$/, /^pg-(?!boss$)[\w-]+$/];
const MODEL_SDKS = [/^openai$/, /^@anthropic-ai\//, /^@google\/(genai|generative-ai)$/, /^@mistralai\//, /^cohere-ai$/, /^groq-sdk$/, /^@ai-sdk\//, /^ai$/];

const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

interface Workspace {
  dir: string;
  name: string;
  deps: Set<string>;
  exports: unknown;
}
export interface BackendBaseline {
  snapshot: Record<string, string>;
  exports: Record<string, string>;
}

const privatePath = (s: string) => /(^|\/)(internal|store)(\/|$)/.test(path.posix.normalize(s));
const strings = (v: unknown): string[] => (typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);
const publicEntries = (v: unknown): Record<string, unknown> => {
  if (v == null) return {};
  if (typeof v === "object" && !Array.isArray(v) && (!Object.keys(v).length || Object.keys(v).some((key) => key.startsWith("."))))
    return v as Record<string, unknown>;
  return { ".": v };
};
const driverAllowed = (w: Workspace, f: string) =>
  ["@amp/backend", "@amp/config", "@amp/queue"].includes(w.name) || (DOMAINS.includes(w.name) && f.startsWith(`${w.dir}/src/store/`));
const providerAllowed = (w: Workspace, f: string) => w.name === "@amp/ai-gateway" && /^src\/(providers|adapters)\//.test(f.slice(w.dir.length + 1));

/** Module specifiers a source file imports (bare and relative), without Vite's `?raw`-style suffixes. */
export function importsOf(text: string): string[] {
  const result = readModuleSyntax({ "source.ts": text }).get("source.ts")!;
  if (result.problems.length) throw new Error(result.problems.join("; "));
  return result.imports;
}

/** The package a bare specifier names: `@scope/name/sub` → `@scope/name`, `name/sub` → `name`. */
const packageOf = (spec: string) =>
  spec
    .split("/")
    .slice(0, spec.startsWith("@") ? 2 : 1)
    .join("/");

function workspaces(root: string, files: readonly string[]): Workspace[] {
  const globs = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { workspaces?: string[] }).workspaces ?? [];
  const dirs = new Set<string>();
  for (const f of files) {
    if (!f.endsWith("/package.json")) continue;
    const dir = f.slice(0, -"/package.json".length);
    if (globs.some((g) => (g.endsWith("/*") ? path.posix.dirname(dir) === g.slice(0, -2) : dir === g))) dirs.add(dir);
  }
  return [...dirs].sort().map((dir) => {
    const pkg = JSON.parse(readFileSync(path.join(root, dir, "package.json"), "utf8"));
    const deps = new Set<string>();
    for (const k of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      for (const d of Object.keys(pkg[k] ?? {})) deps.add(d);
    }
    return { dir, name: pkg.name, deps, exports: pkg.exports };
  });
}

/** Boundary problems in the tracked `files` under `root`. */
export function checkBoundaries(root: string, files: readonly string[], backendBaseline?: BackendBaseline): string[] {
  const problems: string[] = [];
  const spaces = workspaces(root, files);
  const names = new Set(spaces.map((w) => w.name));
  const exportPath = (value: string) => {
    try {
      return modulePath(value);
    } catch {
      problems.push("package export has invalid module path encoding");
      return "";
    }
  };
  const syntax = readModuleSyntax(
    Object.fromEntries(
      files
        .filter((f) => SOURCE.test(f) && !f.includes("/node_modules/") && spaces.some((w) => f.startsWith(`${w.dir}/`)))
        .map((f) => [f, readFileSync(path.join(root, f), "utf8")]),
    ),
  );

  for (const w of spaces) {
    const allowed = ALLOWED_EDGES[w.name];
    if (!allowed) {
      problems.push(`${w.dir}/package.json: ${w.name} is not in the boundaries table (scripts/verify/boundaries.ts); add it with the packages it may use`);
      continue;
    }
    for (const d of w.deps) {
      if (d.startsWith("@amp/") && !allowed.includes(d)) problems.push(`${w.dir}/package.json: ${w.name} may not depend on ${d}`);
      if (MODEL_SDKS.some((re) => re.test(d)) && w.name !== "@amp/ai-gateway") problems.push(`${w.dir}/package.json: model SDK ${d} belongs to ai-gateway`);
      if (DRIVERS.some((re) => re.test(d)) && !driverAllowed(w, `${w.dir}/src/store/index.ts`))
        problems.push(`${w.dir}/package.json: database driver ${d} is not allowed in ${w.name}`);
    }
    const wildcard = JSON.stringify(w.exports ?? {}).includes("*");
    if (wildcard) problems.push(`${w.dir}/package.json: exports may not use a wildcard; list each public entry`);
    const entries = publicEntries(w.exports);
    for (const [entry, target] of Object.entries(entries)) {
      if (privatePath(exportPath(entry)) || strings(target).some((file) => privatePath(exportPath(file))))
        problems.push(`${w.dir}/package.json: ${entry} exposes internal/ or store/`);
    }
    if (w.name === "@amp/backend") {
      const snapshot = JSON.parse(readFileSync(path.join(root, "scripts/verify/backend-exports.json"), "utf8")) as Record<string, string>;
      if (backendBaseline) {
        for (const [entry, target] of Object.entries(snapshot)) {
          if (backendBaseline.snapshot[entry] !== target && ENGINE_ENTRIES[entry] !== target)
            problems.push(`scripts/verify/backend-exports.json: ${entry} expands or retargets the base snapshot`);
        }
      }
      for (const [entry, target] of Object.entries(entries)) {
        if (snapshot[entry] !== target || (backendBaseline && backendBaseline.exports[entry] !== target && ENGINE_ENTRIES[entry] !== target))
          problems.push(`${w.dir}/package.json: ${entry} is not an unchanged backend export; new code belongs in a module`);
      }
    }
  }

  for (const f of files) {
    if (!SOURCE.test(f) || f.includes("/node_modules/")) continue;
    const w = spaces.find((s) => f.startsWith(`${s.dir}/`));
    if (!w) continue;
    const parsed = syntax.get(f)!;
    problems.push(...parsed.problems.map((problem) => `${f}: ${problem}`));
    if (f !== "packages/backend/src/jobs/typed-queue.ts")
      for (const binding of parsed.bindings) {
        const target = binding.spec.startsWith(".") ? path.posix.normalize(path.posix.join(path.posix.dirname(f), binding.spec)) : binding.spec;
        if (
          ["@amp/backend/jobs/queue", "packages/backend/src/jobs/queue.ts", "packages/backend/src/jobs/queue"].includes(target) &&
          binding.names.some((name) => name === "enqueue" || name === "*")
        )
          problems.push(`${f}: raw queue transport is internal; business producers use enqueueJob or enqueueOn`);
      }
    for (const spec of parsed.imports) {
      if (spec.startsWith("#") || ((spec.startsWith("/") || /^[a-z][a-z\d+.-]*:/i.test(spec)) && !spec.startsWith("node:"))) {
        problems.push(`${f}: module URLs, absolute paths and package-import aliases are not public workspace entries`);
        continue;
      }
      if (spec.startsWith(".")) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), spec));
        if (!target.startsWith(`${w.dir}/`)) problems.push(`${f}: imports ${spec}, outside ${w.dir}; use the other package's public entry`);
        // The site and the admin are two builds that share shared/ and nothing else.
        const [from, to] = [f, target].map((file) => /^apps\/web\/(admin|reader|shared)\//.exec(file)?.[1]);
        if (from && to && to !== from && to !== "shared")
          problems.push(`${f}: imports ${spec}; what the reader's pages and the admin both use belongs in apps/web/shared`);
        continue;
      }
      if (spec.startsWith("node:")) continue;
      const pkg = packageOf(spec);
      if (names.has(pkg) && pkg !== w.name && !w.deps.has(pkg)) problems.push(`${f}: imports ${pkg}, which ${w.dir}/package.json does not declare`);
      if (pkg.startsWith("@amp/") && pkg !== w.name) {
        const target = spaces.find((s) => s.name === pkg);
        const entry = spec === pkg ? "." : `.${spec.slice(pkg.length)}`;
        if (
          w.name === "@amp/backend" &&
          pkg === "@amp/metals" &&
          !/^packages\/backend\/src\/publication\/metal-prices\/(read|refresh|change|registry)\.ts$/.test(f)
        )
          problems.push(`${f}: metals implementation is only reachable through the temporary compatibility entries`);

        if (
          w.name === "@amp/backend" &&
          pkg === "@amp/site-admin" &&
          !/^packages\/backend\/src\/(publication\/site-information|sources\/target-catalogue|sources\/coverage-matrix|admin\/source-exports)\.ts$/.test(f)
        )
          problems.push(`${f}: site management is only reachable through its temporary compatibility entries`);

        if (
          w.name === "@amp/backend" &&
          pkg === "@amp/policy" &&
          !/^packages\/backend\/src\/(publication\/(policies|policies-reports)|policy\/(fallback-quality|model-evidence))\.ts$/.test(f)
        )
          problems.push(`${f}: policy implementation is only reachable through its temporary compatibility entries`);

        if (w.name === "@amp/backend" && pkg === "@amp/site" && ![".", "./models"].includes(entry))
          problems.push(`${f}: engine code cannot import the site's extension installation list`);

        if (privatePath(entry)) problems.push(`${f}: imports ${spec}, a private internal/ or store/ path`);
        else if (!target || !strings(publicEntries(target.exports)[entry]).length) problems.push(`${f}: ${spec} is not an explicit public export`);
      }
      if (w.name === "@amp/web" && (DRIVERS.some((re) => re.test(pkg)) || pkg === "pg-boss"))
        problems.push(`${f}: the web app may not import ${pkg} (no database or job queue in the front end)`);
      else if (DRIVERS.some((re) => re.test(pkg)) && !driverAllowed(w, f)) problems.push(`${f}: database driver ${pkg} belongs in a module's store/`);
      if (MODEL_SDKS.some((re) => re.test(pkg)) && !providerAllowed(w, f))
        problems.push(`${f}: imports the model SDK ${pkg}; paid calls go through ai-gateway only`);
    }
  }
  // Follow the complete local/workspace import closure: a helper must not smuggle a store into fetch-runtime.
  const sourceFiles = new Set(files.filter((f) => SOURCE.test(f)));
  const resolveFile = (target: string): string[] => {
    const extensions = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];
    const names = [target, target.replace(/\.([mc]?)js$/, ".$1ts"), target.replace(/\.jsx?$/, ".tsx")];
    if (!path.posix.extname(target)) names.push(...extensions.flatMap((ext) => [`${target}.${ext}`, `${target}/index.${ext}`]));
    // Follow every plausible source: a TS counterpart must not hide a runtime JS/CJS dependency.
    return [...new Set(names)].filter((name) => sourceFiles.has(name));
  };
  const resolveImport = (from: string, spec: string): string[] => {
    if (spec.startsWith(".")) return resolveFile(path.posix.normalize(path.posix.join(path.posix.dirname(from), spec)));
    const target = spaces.find((space) => space.name === packageOf(spec));
    if (!target) return [];
    const entry = spec === target.name ? "." : `.${spec.slice(target.name.length)}`;
    return strings(publicEntries(target.exports)[entry]).flatMap((file) => resolveFile(path.posix.join(target.dir, exportPath(file))));
  };
  const web = spaces.find((space) => space.name === "@amp/web");
  if (web) {
    const pending = [...sourceFiles].filter((file) => file.startsWith(`${web.dir}/`));
    const visited = new Set<string>();
    while (pending.length) {
      const file = pending.pop()!;
      if (visited.has(file)) continue;
      visited.add(file);
      for (const spec of syntax.get(file)?.imports ?? []) {
        const name = packageOf(spec);
        // Direct reader imports already have a precise diagnostic above; this adds the transitive cases.
        if (!file.startsWith(`${web.dir}/`) && (name === "@amp/backend" || name === "pg-boss" || [...DRIVERS, ...MODEL_SDKS].some((rule) => rule.test(name))))
          problems.push(`${file}: web import closure reaches server-only dependency ${spec}`);
        pending.push(...resolveImport(file, spec));
      }
    }
  }
  const acquisition = spaces.find((space) => space.name === "@amp/acquisition");
  if (acquisition) {
    const pending = strings(publicEntries(acquisition.exports)["./fetch-runtime"]).flatMap((file) =>
      resolveFile(path.posix.join(acquisition.dir, exportPath(file))),
    );
    const visited = new Set<string>();
    while (pending.length) {
      const file = pending.pop()!;
      if (visited.has(file)) continue;
      visited.add(file);
      if (/(^|\/)store\//.test(file)) problems.push(`${file}: store/ is reachable from acquisition's fetch-runtime`);
      for (const spec of syntax.get(file)?.imports ?? []) {
        if ([...DRIVERS, ...MODEL_SDKS].some((re) => re.test(packageOf(spec)))) problems.push(`${file}: fetch-runtime reaches forbidden dependency ${spec}`);
        pending.push(...resolveImport(file, spec));
      }
    }
  }
  return problems;
}
