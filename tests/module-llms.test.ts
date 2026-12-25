import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb } from "@amp/backend/db";
import { installModules, serverModules } from "@amp/backend/modules";
import { buildApp } from "../apps/api/src/app.ts";

const prior = serverModules();
after(async () => {
  installModules(prior);
  await closeDb();
});

test("a module's API entries reach llms.txt, and a failing module answers a redacted 503", async (t) => {
  let fail = false;
  installModules([
    { name: "silent", llms: () => ({}) },
    {
      name: "fixture",
      llms: () => {
        if (fail) throw Error("PRIVATE_SYNTHETIC_FAILURE");
        return { api: ["- fixture-api"] };
      },
    },
  ]);
  const app = await buildApp();
  t.after(() => app.close());
  const answer = await app.inject("/llms.txt");
  assert.equal(answer.statusCode, 200);
  assert.match(answer.body, /^- fixture-api$/m);
  fail = true;
  const failed = await app.inject("/llms.txt");
  assert.equal(failed.statusCode, 503);
  assert.doesNotMatch(failed.body, /PRIVATE_SYNTHETIC_FAILURE/);
});
