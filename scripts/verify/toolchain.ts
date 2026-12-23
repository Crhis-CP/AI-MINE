// Reproducible npm workspaces, pinned container images and the read-only verification executor.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { git, ROOT } from "./lib.ts";

// The full release version (PostgreSQL's is major.minor, e.g. 17.11; most others are x.y.z) plus the digest.
export const PINNED_IMAGE = /^[\w./-]+:\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?@sha256:[0-9a-f]{64}$/;
/** The workflow that runs the checks and, by hand, a release (TASK-0015). The only other file allowed is REVOKE_WORKFLOW. */
export const WORKFLOW = ".github/workflows/verify.yml";
// Rule 14 (TASK-0760, TASK-1051): the jobs that push a release and put it in front of the server's own updater, and the
// workflow that takes one back, hold the only write permissions, the token and the right to sign for the server. They are
// compared whole: the sha256 of the parsed value, so comments and layout stay free, and no line of them changes unnoticed.
// A change needs an independent review first; then its new value is written here. They come together or not at all, and
// nothing around them (rule 2, TOP_LEVEL) may change what their commands do.
export const REVOKE_WORKFLOW = ".github/workflows/release-revoke.yml";
const REVIEWED: Record<string, string> = {
  [REVOKE_WORKFLOW]: "017b9fea1c23a76313ad17e790f35960ce9f30186dd8e456f31aa6980da7e086",
  "publish-image": "4240b20e951c308c3050ba2509c00040558b35e0bbb418a0579e9936890a9473",
  "rehearse-release": "79ba713369995acf298c3e2d16b4ff5385e8b04110ff2e75dbf60c60f6900ebb",
  "offer-release": "3edf8edd30fe78af30672f56e102b4a3c9609af89578e04fb8a93c06ac2cafff",
  "watch-release": "6d00b3fdd6b7884b3129a6427eb9b56e43d7c2992dfe82d3d0e8a1d912e1cc7b",
};
/** A top-level env, defaults or run-name would reach into every job, the signing ones included. */
const TOP_LEVEL = ["name", "on", "permissions", "concurrency", "jobs"];
// What a release is made of is typed by a person each time: no input has a default but publish (TASK-0771), and that is off.
const DISPATCH_INPUTS: Record<string, Mapping> = {
  task: { type: "string" },
  publish: { type: "boolean", default: false },
  basis: { type: "string" },
  review: { type: "string" },
  selection: { type: "string" },
};
const RELEASE_JOBS = Object.keys(REVIEWED).filter((name) => name !== REVOKE_WORKFLOW);
const PR_TYPES = new Set(["opened", "synchronize", "reopened", "edited"]);
const ALLOWED_ACTION = /^actions\/(?:checkout|setup-node|upload-artifact)@[0-9a-f]{40}$/;
const RELEASE_FILES = ["source.tar.gz", "image.tar.gz", "verify-receipt.json", "release-manifest.json"].map((name) => `.verify/release/${name}`).join("\n");
// The names say what ran before: the manual release takes a registry-release file as proof that publish-image pushed a verified image (TASK-1051).
// biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, compared as text
const RELEASE_NAME = "verified-release-${{ github.event.pull_request.head.sha || github.sha }}-attempt-${{ github.run_attempt }}";
/** A step says what it does in these words; a key GitHub adds later is not one that anybody has looked at. */
const STEP_KEYS = ["name", "id", "if", "uses", "with", "run", "env"];
// biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, compared as text
const CHECKOUT = { ref: "${{ github.event.pull_request.head.sha || github.sha }}", "fetch-depth": 0, "persist-credentials": false };
const HOSTED_UBUNTU = /^ubuntu-\d+\.\d+$/;
const PUBLIC_ONLY = "github.event.repository.visibility == 'public'";
// biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, compared as text
const CANCEL_PULL_REQUESTS_ONLY = "${{ github.event_name == 'pull_request' }}";
// biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, compared as text
const GROUP = "verify-${{ github.event_name == 'pull_request' && github.event.pull_request.number || github.sha }}";
const VERIFY_STEP = 'make verify SHA="$HEAD_SHA"';
const OTHER_LOCKFILES = new Set(["pnpm-lock.yaml", "pnpm-workspace.yaml", "npm-shrinkwrap.json", "yarn.lock", "bun.lock", "bun.lockb"]);
const MIN_RELEASE_AGE_DAYS = 1;

const isDockerfile = (f: string) => /(^|\/)Dockerfile[^/]*$|\.dockerfile$/i.test(f);
const isComposeFile = (f: string) => /(^|\/)(docker-)?compose[^/]*\.ya?ml$/.test(f);

/** Problems with the repository's toolchain rules; `files` are the tracked paths under `root`. */
export function checkToolchain(root: string, files: readonly string[]): string[] {
  const problems: string[] = [];
  const read = (f: string) => readFileSync(path.join(root, f), "utf8");
  const tracked = files.filter((f) => !f.startsWith("docs/"));

  const pkg = JSON.parse(read("package.json")) as { packageManager?: string; engines?: { node?: string }; workspaces?: string[] };
  if (!/^npm@\d+\.\d+\.\d+$/.test(pkg.packageManager ?? "")) {
    problems.push(`package.json: packageManager must pin an exact npm version (got "${pkg.packageManager ?? ""}")`);
  }
  if (!pkg.engines?.node) problems.push("package.json: engines.node is missing");

  for (const f of tracked) {
    const base = path.posix.basename(f);
    if (OTHER_LOCKFILES.has(base)) problems.push(`${f}: only package-lock.json is allowed (one root npm lockfile)`);
    if (base === "package-lock.json" && f !== "package-lock.json") problems.push(`${f}: the workspace has one lockfile, at the root`);
    if (f.startsWith(".github/workflows/")) {
      problems.push(
        ...(f === WORKFLOW
          ? workflowProblems(f, read(f))
          : f === REVOKE_WORKFLOW
            ? reviewedProblems(f, f, parse(read(f)))
            : [
                `${f}: the only workflows are ${WORKFLOW}, which runs make verify (ADR-0017; TASK-0015), and ${REVOKE_WORKFLOW}; move this file out of .github/workflows`,
              ]),
      );
    }
  }
  if (files.includes(WORKFLOW) && !files.includes(REVOKE_WORKFLOW) && "offer-release" in mapping(mapping(parse(read(WORKFLOW))).jobs))
    problems.push(`${REVOKE_WORKFLOW} is missing: what can be offered to the server must also be possible to take back`);
  if (!files.includes("package-lock.json")) problems.push("package-lock.json is missing");

  if (!Array.isArray(pkg.workspaces) || !pkg.workspaces.length || pkg.workspaces.some((value) => typeof value !== "string" || !value))
    problems.push("package.json: explicit workspaces are required");
  const config = Object.fromEntries(
    read(".npmrc")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#") && !line.startsWith(";"))
      .map((line) => line.split("=").map((part) => part.trim())),
  );
  const age = Number(config["min-release-age"]);
  if (!Number.isFinite(age) || age < MIN_RELEASE_AGE_DAYS) problems.push(".npmrc: min-release-age must be at least 1 day");
  if (config["ignore-scripts"] !== "true") problems.push(".npmrc: ignore-scripts must be true");

  for (const f of tracked.filter(isDockerfile)) {
    const text = read(f);
    const lines = text.split("\n");
    const instructions = lines.filter((l) => !/^\s*#/.test(l)).join("\n");
    if (/\bpnpm\b/.test(instructions)) problems.push(`${f}: use the pinned npm workspace toolchain`);
    if (!/^\s*ARG\s+NPM_REGISTRY\b/m.test(instructions)) problems.push(`${f}: keep the NPM_REGISTRY build argument`);
    if (!/\bnpm\s+ci\b/.test(instructions)) problems.push(`${f}: install dependencies with npm ci`);
    if (!/\bnpm\s+prune\s+--omit=dev\b/.test(instructions)) problems.push(`${f}: prune development dependencies after the build`);
    for (const line of instructions.split("\n").filter((line) => /\bnpm\s+install\b/.test(line))) {
      if (!/\bnpm\s+install\s+(?:-g|--global)\s+npm@\d+\.\d+\.\d+\b/.test(line))
        problems.push(`${f}: mutable dependency install is not allowed: ${line.trim()}`);
    }
    const stages = new Set<string>();
    for (const line of lines) {
      const m = line.match(/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i);
      if (!m) continue;
      const image = m[1];
      if (!stages.has(image.toLowerCase()) && image !== "scratch" && !PINNED_IMAGE.test(image)) {
        problems.push(`${f}: base image must name a patch version and its sha256 digest: ${image}`);
      }
      if (m[2]) stages.add(m[2].toLowerCase());
    }
  }

  for (const f of tracked.filter(isComposeFile)) {
    const doc = (parse(read(f), { merge: true }) ?? {}) as { services?: Record<string, { image?: string; build?: unknown; pull_policy?: string }> };
    for (const [name, service] of Object.entries(doc.services ?? {})) {
      if (f === "deploy/preview/compose.yml" && name === "reader") {
        // The launcher inspects the full ID locally. A literal sha256 prefix also prevents registry/tag selection.
        if (service.image !== `sha256:\${PREVIEW_IMAGE_HEX:?verified local image required}` || service.pull_policy !== "never" || service.build !== undefined)
          problems.push(f + ": preview reader must use its verified local image ID and never build or pull");
        continue;
      }
      // A service that is built here names the local image tag it builds; only pulled images need a digest.
      if (service?.image && service.build === undefined && !PINNED_IMAGE.test(service.image)) {
        problems.push(`${f}: service ${name}: image must name a patch version and its sha256 digest: ${service.image}`);
      }
    }
  }
  return problems;
}

type Mapping = Record<string, unknown>;
const mapping = (v: unknown): Mapping => (v && typeof v === "object" && !Array.isArray(v) ? (v as Mapping) : {});
const isMapping = (v: unknown) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/**
 * Problems with the verify workflow, rule by rule as TASK-0015 lists them: (2) triggered only by pull requests
 * (opened, synchronize, reopened, edited), pushes to main and by hand (DISPATCH_INPUTS), and nothing at the top that reaches into the jobs (TOP_LEVEL);
 * (3) a run pushed to main is never cancelled or replaced; (4) read-only for the whole run; (5) only checkout, setup-node and bounded release artifact upload,
 * pinned to a full commit SHA, and no reusable workflow; (6) checkout takes the commit of this run and keeps no credentials; (7) no secrets
 * and no token, however an expression is written; (8) no `${{ }}` inside a script; (9) nothing allowed to fail
 * quietly, no deployment environment; (10) a time limit and a GitHub-hosted Ubuntu image of a named version;
 * (11) public repository only; (12) no service or job container: the database comes from
 * scripts/verify/ci-db.ts, whose image is docker-compose.yml's; (13) a step runs make verify, alone and
 * unconditionally, no step chooses its own shell or folder; (14) four exceptions to all of these, the jobs that publish, rehearse, sign and watch a release, by hand
 * on main only: each is compared whole with the reviewed one (REVIEWED).
 * Rule 1 (no workflow file but this and release-revoke.yml, itself compared whole) is in checkToolchain.
 */
export function workflowProblems(f: string, text: string): string[] {
  const out: string[] = [];
  const bad = (what: string) => out.push(`${f}: ${what}`);
  let doc: Mapping;
  try {
    doc = mapping(parse(text));
  } catch (e) {
    return [`${f}: not valid YAML (${(e as Error).message.split("\n")[0]})`];
  }

  const around = Object.keys(doc).filter((key) => !TOP_LEVEL.includes(key));
  if (around.length) bad(`the top level may only have ${TOP_LEVEL.join(", ")}, not ${around.join(", ")}`);
  // (2) YAML 1.2, the yaml package's default, reads the key `on` as a string, not as the boolean true.
  if (!isMapping(doc.on)) bad("on must be a mapping of pull_request, push and workflow_dispatch");
  const on = mapping(doc.on);
  for (const [trigger, value] of Object.entries(on)) {
    const settings = mapping(value);
    if (trigger === "pull_request") {
      const extra = Object.keys(settings).filter((k) => k !== "types");
      const types = settings.types === undefined ? [] : Array.isArray(settings.types) ? settings.types.map(String) : [String(settings.types)];
      if (extra.length || types.some((t) => !PR_TYPES.has(t))) bad("pull_request may only list types opened, synchronize, reopened and edited");
    } else if (trigger === "push") {
      const branches = settings.branches;
      const onlyMain = Array.isArray(branches) && branches.length === 1 && branches[0] === "main";
      if (!onlyMain || Object.keys(settings).some((k) => k !== "branches")) bad("push may trigger it only for main (on.push.branches: [main], nothing else)");
    } else if (trigger === "workflow_dispatch") {
      const inputs = mapping(settings.inputs);
      if (Object.keys(settings).some((k) => k !== "inputs") || Object.keys(inputs).some((k) => !Object.hasOwn(DISPATCH_INPUTS, k)))
        bad(`workflow_dispatch may only take the inputs ${Object.keys(DISPATCH_INPUTS).join(", ")}`);
      for (const [name, expected] of Object.entries(DISPATCH_INPUTS)) {
        if (!(name in inputs)) continue;
        const { description, required, ...rest } = mapping(inputs[name]);
        if (Object.keys(rest).length !== Object.keys(expected).length || Object.entries(expected).some(([k, v]) => rest[k] !== v))
          bad(`workflow_dispatch input ${name} must be a ${expected.type} with ${"default" in expected ? `default ${expected.default}` : "no default"}`);
      }
    } else {
      bad(`trigger ${trigger} is not allowed (only pull_request, push to main and workflow_dispatch)`);
    }
  }

  // (3) Within one concurrency group a newer queued run replaces an older queued one, cancel-in-progress or not.
  const concurrency = (at: string, value: unknown) => {
    if (value === undefined) return;
    const c = isMapping(value) ? mapping(value) : { group: value };
    const cancel = c["cancel-in-progress"];
    if (cancel !== undefined && cancel !== false && cancel !== CANCEL_PULL_REQUESTS_ONLY) {
      bad(`${at}cancel-in-progress may cancel a run pushed to main; use ${CANCEL_PULL_REQUESTS_ONLY}`);
    }
    if (c.group !== GROUP) bad(`${at}the concurrency group must be ${GROUP}, so a run pushed to main is never replaced`);
  };
  concurrency("", doc.concurrency);

  // (4)
  if (JSON.stringify(doc.permissions) !== JSON.stringify({ contents: "read" })) bad("permissions must be exactly { contents: read }");
  // (7) Every expression in the file's strings, keys included, string literals left out; without rule 14's jobs, which are
  // compared whole below.
  const jobs = Object.entries(mapping(doc.jobs));
  const code = strings({ ...doc, jobs: Object.fromEntries(jobs.filter(([name]) => !Object.hasOwn(REVIEWED, name))) })
    .flatMap(expressions)
    .map((e) => e.replace(/'(?:[^']|'')*'/g, "''"));
  if (code.some((e) => /\bsecrets\b/i.test(e))) bad("reads secrets; the verify workflow has none");
  if (code.some(readsToken)) bad("passes the GitHub token on; the verify workflow needs none");

  let runsDatabase = false;
  let runsVerify = false;
  if (!jobs.length) bad("has no jobs");
  const missing = RELEASE_JOBS.filter((name) => !jobs.some(([other]) => other === name));
  if (missing.length && (missing.length < RELEASE_JOBS.length || "basis" in mapping(mapping(on.workflow_dispatch).inputs)))
    bad(`job ${missing.join(", ")} is missing; an automatic release is published, rehearsed, signed and watched`); // (14)
  for (const [name, value] of jobs) {
    if (Object.hasOwn(REVIEWED, name)) {
      out.push(...reviewedProblems(f, name, value)); // (14)
      continue;
    }
    const job = mapping(value);
    let verifiedInJob = false;
    const at = `job ${name}: `;
    if ("uses" in job) bad(`${at}uses a reusable workflow; only steps of this file may run`); // (5)
    if ("permissions" in job) bad(`${at}permissions are set once, for the whole workflow`); // (4)
    if ("defaults" in job) bad(`${at}defaults are not allowed; every command runs as it is written`); // (13)
    if ("secrets" in job) bad(`${at}secrets are not allowed`); // (7)
    if ("continue-on-error" in job) bad(`${at}continue-on-error is not allowed`); // (9)
    if ("environment" in job) bad(`${at}a deployment environment is not allowed`); // (9)
    if (typeof job["timeout-minutes"] !== "number") bad(`${at}needs timeout-minutes`); // (10)
    if (typeof job["runs-on"] !== "string" || !HOSTED_UBUNTU.test(job["runs-on"])) {
      bad(`${at}runs-on must be a GitHub-hosted Ubuntu image with its version (e.g. ubuntu-24.04), not ${JSON.stringify(job["runs-on"])}`);
    }
    const condition = String(job.if ?? "")
      .replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, "$1")
      .trim();
    if (condition !== PUBLIC_ONLY) bad(`${at}needs the condition if: ${PUBLIC_ONLY} (Actions is free for public repositories only)`); // (11)
    concurrency(at, job.concurrency); // (3)
    if ("services" in job) bad(`${at}service containers are not allowed; scripts/verify/ci-db.ts starts the database from docker-compose.yml's image`); // (12)
    if ("container" in job) bad(`${at}a job container is not allowed`); // (12)
    for (const [i, s] of (Array.isArray(job.steps) ? job.steps : []).entries()) {
      const step = mapping(s);
      const label = `${at}step ${i + 1}: `;
      const other = Object.keys(step).filter((key) => !STEP_KEYS.includes(key) && !["continue-on-error", "shell", "working-directory"].includes(key));
      if (other.length) bad(`${label}may only have ${STEP_KEYS.join(", ")}, not ${other.join(", ")}`); // (5)
      if ("uses" in step) {
        const uses = String(step.uses);
        if (!ALLOWED_ACTION.test(uses))
          bad(`${label}${uses}: only actions/checkout, actions/setup-node and actions/upload-artifact, pinned to a full commit SHA`); // (5)
        if (uses.startsWith("actions/checkout@") && JSON.stringify(step.with) !== JSON.stringify(CHECKOUT)) {
          bad(`${label}actions/checkout must be exactly ${JSON.stringify(CHECKOUT)}`); // (6)
        }
        if (uses.startsWith("actions/upload-artifact@")) {
          const options = mapping(step.with);
          if (
            !verifiedInJob ||
            "if" in step ||
            options.name !== RELEASE_NAME ||
            String(options.path ?? "").trim() !== RELEASE_FILES ||
            options["if-no-files-found"] !== "error" ||
            options.overwrite !== false ||
            options["retention-days"] !== 7
          ) {
            bad(
              `${label}release upload must follow successful verify, be named ${RELEASE_NAME}, include only the four release files, fail on missing files, retain seven days and never overwrite`,
            );
          }
        }
      }
      if ("continue-on-error" in step) bad(`${label}continue-on-error is not allowed`); // (9)
      if ("shell" in step || "working-directory" in step) bad(`${label}shell and working-directory are not allowed; every command runs as it is written`); // (13)
      if (typeof step.run === "string") {
        if (step.run.includes("${{")) bad(`${label}\${{ … }} inside run; pass the value through env`); // (8)
        if (/(^|[\s;&|(])node scripts\/verify\/ci-db\.ts(\s|$)/m.test(step.run)) runsDatabase = true;
        if (step.run.trim() === VERIFY_STEP && !("if" in step) && Object.keys(mapping(step.env)).join() === "HEAD_SHA") {
          runsVerify = true; // (13): nothing masks or skips it
          verifiedInJob = true;
        }
      }
    }
  }
  if (!runsDatabase) bad("no step runs node scripts/verify/ci-db.ts (the database image comes from docker-compose.yml)"); // (12)
  if (!runsVerify) bad(`no step runs ${VERIFY_STEP} alone and unconditionally (the workflow is an executor of make verify and nothing else)`); // (13)
  return out;
}

/** Rule 14: `value` is the job or workflow that was reviewed, whole. */
function reviewedProblems(f: string, name: string, value: unknown): string[] {
  const shape = createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const what = name === f ? "this workflow" : `job ${name}`;
  return shape === REVIEWED[name] ? [] : [`${f}: ${what} is not the reviewed one; have the change reviewed independently, then write ${shape} into REVIEWED`];
}

/** Every string in a parsed YAML value, mapping keys included. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  return isMapping(value) ? Object.entries(mapping(value)).flatMap(([k, v]) => [k, ...strings(v)]) : [];
}

/** The `${{ … }}` expressions in a string, found as GitHub finds them: each ends at the first `}}` outside a '…' literal. */
function expressions(s: string): string[] {
  const out: string[] = [];
  for (let at = s.indexOf("${{"); at !== -1; ) {
    let inLiteral = false;
    let end = s.length;
    for (let i = at + 3; i < s.length - 1; i++) {
      if (s[i] === "'") inLiteral = !inLiteral;
      else if (!inLiteral && s[i] === "}" && s[i + 1] === "}") {
        end = i;
        break;
      }
    }
    out.push(s.slice(at + 3, end));
    at = s.indexOf("${{", end + 2);
  }
  return out;
}

/** `github` other than as github.<a property other than token>: github.token, github['token'] and the whole context
 * (toJSON(github), github.*: the token is one of its properties) all hand the token on. Names match in any case. */
const readsToken = (code: string) => [...code.matchAll(/\bgithub\b(?:\s*\.\s*([A-Za-z_][\w-]*))?/gi)].some((m) => !m[1] || m[1].toLowerCase() === "token");

/** Problems with the tools this run uses: Node within package.json's engines, npm at packageManager. */
export function checkRuntime(npmVersion: string | null, root = ROOT): string[] {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { packageManager?: string; engines?: { node?: string } };
  const problems: string[] = [];
  const want = pkg.packageManager?.replace(/^npm@/, "");
  if (npmVersion !== want) problems.push(`npm ${npmVersion ?? "(not found)"} is running; package.json pins npm ${want}`);
  const min = pkg.engines?.node?.match(/^>=\s*(\d+)(?:\.(\d+))?/);
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (min && (major < Number(min[1]) || (major === Number(min[1]) && minor < Number(min[2] ?? 0)))) {
    problems.push(`Node ${process.versions.node} is older than engines.node ${pkg.engines?.node}`);
  }
  return problems;
}

/** Tracked paths as they are (`-z`: no quoting of non-ASCII or special characters). */
export const trackedFiles = (root = ROOT) => git(["ls-files", "-z"], root).split("\0").filter(Boolean);
