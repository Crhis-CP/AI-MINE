import assert from "node:assert/strict";
import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ROOT, trackedFiles } from "../lib.ts";
import { foreignNames } from "../names.ts";
import { scratch, write } from "./helpers.ts";

test("the repository carries no name or mark of the project it grew from", () => {
  const files = trackedFiles().filter((file) => existsSync(path.join(ROOT, file)) && lstatSync(path.join(ROOT, file)).isFile());
  assert.ok(files.length > 1000);
  assert.deepEqual(foreignNames(files), []);
});

test("a name is found in any case, in a path and behind escapes; the licence notice may say it", () => {
  const root = scratch();
  // Put together here, so that this file does not carry them.
  const name = ["Kha", "zix"].join("");
  write(root, { "a.md": `by ${name}`, "b.json": '{"by":"\\u5361\\u5179\\u514b"}', [`${name.toLowerCase()}.txt`]: "", NOTICE: name });
  assert.deepEqual(
    foreignNames(["a.md", "b.json", `${name.toLowerCase()}.txt`, "NOTICE"], root).map((line) => line.split(":")[0]),
    ["a.md", "b.json", `${name.toLowerCase()}.txt`],
  );
});
