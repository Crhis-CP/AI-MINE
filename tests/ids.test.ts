import assert from "node:assert/strict";
import { test } from "node:test";
import { newArticleId } from "@amp/backend/lib/ids";

test("an item's id is 25 lowercase letters and digits, a letter first, and never the same", () => {
  const ids = Array.from({ length: 2000 }, newArticleId);
  for (const id of ids) assert.match(id, /^[a-z][a-z0-9]{24}$/);
  assert.equal(new Set(ids).size, ids.length);
});
