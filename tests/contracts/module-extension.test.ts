import assert from "node:assert/strict";
import { test } from "node:test";
import { defineServerModule, emitReceiptReleased, installModules, type ServerModule } from "../../packages/backend/src/modules.ts";
import type { Db } from "../../packages/backend/src/db.ts";

test("a released receipt goes to the first module that resumes it; none installed answers false; failures propagate", async () => {
  const calls: string[] = [];
  const tx = {} as Db,
    receipt = { purpose: "synthetic", subject: null, request: { lane: "policy" } };
  try {
    installModules([
      {
        name: "declines",
        on: {
          receiptReleased: async () => {
            calls.push("declines");
            return false;
          },
        },
      },
      { name: "plain" },
      {
        name: "takes",
        on: {
          receiptReleased: async (seen, db) => {
            assert.equal(seen, receipt);
            assert.equal(db, tx);
            calls.push("takes");
            return true;
          },
        },
      },
      {
        name: "later",
        on: {
          receiptReleased: async () => {
            calls.push("later");
            return true;
          },
        },
      },
    ]);
    assert.equal(await emitReceiptReleased(receipt, tx), true);
    assert.deepEqual(calls, ["declines", "takes"]);
    installModules([{ name: "fails", on: { receiptReleased: async () => Promise.reject(new Error("roll back release")) } }]);
    await assert.rejects(emitReceiptReleased(receipt, tx), /roll back release/);
  } finally {
    installModules([]);
  }
  assert.equal(await emitReceiptReleased(receipt, tx), false);
});

test("declaring a module's hooks runs none of them", () => {
  let calls = 0;
  const module = {
    name: "extension",
    on: { materialDiscovered: async () => true },
    admin: { http: () => {} },
    alerts: async () => {
      calls++;
      return [];
    },
    sourceHealth: async () => {
      calls++;
      return [];
    },
  } satisfies ServerModule;
  assert.equal(defineServerModule(module), module);
  assert.equal(calls, 0, "registering optional metadata must not collect, send, or call models");
  const invalid: ServerModule = {
    name: "invalid",
    // @ts-expect-error An alert hook must return a promise of findings.
    alerts: () => [],
  };
  assert.ok(invalid);
});
