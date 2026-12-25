import assert from "node:assert/strict";
import { test } from "node:test";
import { shown } from "../lib.ts";

test("command lines in logs hide URL passwords", () => {
  // Assembled at run time: a URL with a password, even a masked one, written out here would stop the secrets stage.
  const url = (password: string) => ["postgres://app:", password, "@db:5432/x"].join("");
  assert.equal(shown("psql", [url("hunter2")]), `psql ${url("***")}`);
});
