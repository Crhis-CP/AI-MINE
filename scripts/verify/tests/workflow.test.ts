// The two workflows, held to what makes them safe: they can read one public repository and nothing else, they run only
// what is written here, and the four jobs that push, sign and watch a release are exactly the reviewed ones.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { ROOT, trackedFiles } from "../lib.ts";

/**
 * The parts that hold write access, the token and the right to sign for the server's updater, compared whole: the sha256
 * of the parsed value, so comments and layout stay free. A change is reviewed first; then its new value is written here.
 */
const REVIEWED = {
  "release-revoke.yml": "017b9fea1c23a76313ad17e790f35960ce9f30186dd8e456f31aa6980da7e086",
  "publish-image": "4240b20e951c308c3050ba2509c00040558b35e0bbb418a0579e9936890a9473",
  "rehearse-release": "79ba713369995acf298c3e2d16b4ff5385e8b04110ff2e75dbf60c60f6900ebb",
  "offer-release": "3edf8edd30fe78af30672f56e102b4a3c9609af89578e04fb8a93c06ac2cafff",
  "watch-release": "6d00b3fdd6b7884b3129a6427eb9b56e43d7c2992dfe82d3d0e8a1d912e1cc7b",
};
type Step = { name?: string; uses?: string; run?: string; if?: string; with?: Record<string, unknown>; env?: Record<string, string> };
type Job = { if?: string; needs?: unknown; "runs-on": string; "timeout-minutes": number; env?: Record<string, string>; steps: Step[] };
const read = (name: string) => parse(readFileSync(path.join(ROOT, ".github/workflows", name), "utf8"));
const workflow = read("verify.yml");
const { checks, "make-verify": verify, ...release } = workflow.jobs as Record<string, Job>;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const expression = (text: string) => `\${{ ${text} }}`;
const HEAD = expression("github.event.pull_request.head.sha || github.sha");
const DATABASE = { VERIFY_DATABASE_URL: "postgres://postgres@127.0.0.1:5432/amp_ci" };
const PUBLIC = "github.event.repository.visibility == 'public'";

test("the jobs that publish, rehearse, sign and watch a release, and the one that takes it back, are the reviewed ones", () => {
  assert.deepEqual(
    trackedFiles().filter((file) => file.startsWith(".github/workflows/")),
    [".github/workflows/release-revoke.yml", ".github/workflows/verify.yml"],
  );
  const found = Object.fromEntries(
    [["release-revoke.yml", read("release-revoke.yml")], ...Object.entries(release)].map(([name, value]) => [name, hash(value)]),
  );
  assert.deepEqual(found, REVIEWED, "have the change reviewed independently, then write its new value here");
});

test("it starts for pull requests, main and by hand, reads only, and never drops a run of main", () => {
  const { jobs, ...top } = workflow;
  // What a release is made of is typed by a person each time: no input but publish has a default, and that one is off.
  for (const input of Object.values(top.on.workflow_dispatch.inputs) as { description?: string }[]) delete input.description;
  const typed = { required: false, type: "string" };
  // Nothing else at the top: an env or defaults there would reach into the signing jobs.
  assert.deepEqual(top, {
    name: "make verify (GitHub Actions)",
    on: {
      pull_request: { types: ["opened", "synchronize", "reopened", "edited"] },
      push: { branches: ["main"] },
      workflow_dispatch: { inputs: { publish: { required: false, type: "boolean", default: false }, basis: typed, review: typed, selection: typed } },
    },
    permissions: { contents: "read" },
    concurrency: {
      group: `verify-${expression("github.event_name == 'pull_request' && github.event.pull_request.number || github.sha")}`,
      "cancel-in-progress": expression("github.event_name == 'pull_request'"),
    },
  });
});

test("the checks run as written: pinned actions, no secret, no token, nothing that may fail unseen", () => {
  for (const [name, job] of Object.entries({ checks: checks!, "make-verify": verify! })) {
    for (const key of Object.keys(job)) assert.ok(["if", "needs", "strategy", "runs-on", "timeout-minutes", "env", "steps"].includes(key), `${name}: ${key}`);
    assert.match(job["runs-on"], /^ubuntu-\d+\.\d+$/);
    assert.ok(job["timeout-minutes"] <= 45);
    for (const step of job.steps) {
      for (const key of Object.keys(step)) assert.ok(["name", "if", "uses", "with", "run", "env"].includes(key), `${name}: ${step.name}: ${key}`);
      if (step.uses) assert.match(step.uses, /^actions\/(checkout|setup-node|upload-artifact|download-artifact)@[0-9a-f]{40}$/);
      if (step.uses?.startsWith("actions/checkout@")) assert.deepEqual(step.with, { ref: HEAD, "fetch-depth": 0, "persist-credentials": false });
      // A value from outside reaches a command only as a variable, never as its text.
      assert.ok(!step.run?.includes("${{"), step.name);
    }
    const expressions = [...JSON.stringify(job).matchAll(/\$\{\{(.*?)\}\}/g)].map((match) => match[1]!).join("\n");
    assert.doesNotMatch(expressions, /secrets|token|toJSON|github\s*(?:\[|\.\s*\*|$)/im, name);
  }
});

test("the required check runs whatever happened to the others, and passes only on all of them", () => {
  assert.equal(checks!.if, PUBLIC);
  assert.equal(verify!.if, `always() && ${PUBLIC}`, "a required check that is skipped counts as passed");
  assert.equal(verify!.needs, "checks");
  // Without the database three stages would be skipped; run.ts then fails, and here the name is held to what it reads.
  assert.deepEqual([checks!.env, verify!.env], [DATABASE, { ...DATABASE, VERIFY_EXECUTOR_ID: "github-actions" }]);
  assert.equal(verify!.steps[0]!.if, "needs.checks.result != 'success'");
  assert.match(verify!.steps[0]!.run!, /\nexit 1\n$/);
  const runs = verify!.steps.findIndex((step) => step.run === 'node scripts/verify/run.ts --sha "$HEAD_SHA" --parts .verify/parts');
  assert.ok(runs > 0);
  assert.deepEqual(verify!.steps[runs]!.env, { HEAD_SHA: HEAD });
  for (const step of verify!.steps.slice(1, runs + 1)) assert.ok(!step.if || step.name?.startsWith("An automatic release"), step.name);
  // The release takes these files as proof of a verified image: made after the receipt, named by commit and attempt.
  const upload = verify!.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"))!;
  assert.ok(verify!.steps.indexOf(upload) > runs);
  assert.equal(upload.with!.name, `verified-release-${HEAD}-attempt-${expression("github.run_attempt")}`);
  const files = ["source.tar.gz", "image.tar.gz", "verify-receipt.json", "release-manifest.json"].map((name) => `.verify/release/${name}\n`).join("");
  assert.deepEqual([upload.with!.path, upload.with!["if-no-files-found"], upload.with!.overwrite], [files, "error", false]);
});
