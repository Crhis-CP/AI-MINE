// What is installed is what was reviewed: one lockfile, one npm, no install scripts, no release younger than a day, and
// every image by its digest.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { ROOT, trackedFiles } from "../lib.ts";

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const IMAGE = /^[\w./-]+:\d+\.\d+(\.\d+)?(-[\w.-]+)?@sha256:[0-9a-f]{64}$/;

test("npm is one version with one lockfile, and installs neither scripts nor what came out today", () => {
  const { packageManager, engines } = JSON.parse(read("package.json"));
  assert.match(packageManager, /^npm@\d+\.\d+\.\d+$/);
  assert.match(engines.node, /^>=\d+/);
  const lockfiles = trackedFiles().filter((file) =>
    /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-(lock|workspace)\.yaml|yarn\.lock|bun\.lockb?)$/.test(file),
  );
  assert.deepEqual(lockfiles, ["package-lock.json"]);
  assert.match(read(".npmrc"), /^ignore-scripts=true$/m);
  assert.ok(Number(/^min-release-age=(\d+)$/m.exec(read(".npmrc"))?.[1]) >= 1);
  const installs = read("Dockerfile").match(/^(?!\s*#).*\bnpm (?:install|ci|i)\b.*$/gm)!;
  assert.equal(installs.length, 2);
  assert.ok(installs[0]!.includes(`npm install -g ${packageManager} --ignore-scripts`), installs[0]);
  assert.match(installs[1]!, /npm ci /);
  assert.match(read("Dockerfile"), /npm prune --omit=dev/);
});

test("every image that is pulled is named by its digest", () => {
  const stages = new Set<string>();
  for (const [, image, stage] of read("Dockerfile").matchAll(/^FROM (\S+)(?: AS (\S+))?/gm)) {
    if (!stages.has(image!)) assert.match(image!, IMAGE);
    if (stage) stages.add(stage);
  }
  const files = trackedFiles().filter((file) => /(^|\/)(docker-)?compose[^/]*\.ya?ml$/.test(file));
  assert.ok(files.includes("docker-compose.yml"));
  // The preview runs an image that is already on the server, by its full ID.
  for (const file of files)
    for (const [name, service] of Object.entries(parse(read(file), { merge: true }).services) as [
      string,
      { image?: string; build?: unknown; pull_policy?: string },
    ][])
      if (service.pull_policy === "never") assert.match(service.image!, /^sha256:\$\{PREVIEW_IMAGE_HEX:\?/, file);
      else if (service.image && !service.build) assert.match(service.image, IMAGE, `${file}: ${name}`);
});
