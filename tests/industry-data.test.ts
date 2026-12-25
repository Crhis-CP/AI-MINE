import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CHINA_SUBDIVISIONS,
  COUNTRIES,
  COUNTRY_COUNT_IS_CAP,
  JURISDICTIONS,
  NEWS_COUNTRIES,
  ORGANIZATIONS,
  POLICY_JURISDICTIONS,
} from "@amp/industry/jurisdictions";
import { compatibleGeographyRecipes, GEOGRAPHY_DICTIONARY } from "../packages/backend/src/editorial/geography.ts";

const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);

test("36 policy objects, 18 + 1 news countries, and the subdivisions of China and Argentina", () => {
  assert.equal(new Set(ids(JURISDICTIONS)).size, 57);
  assert.equal(COUNTRIES.length, 34);
  assert.deepEqual(ids(ORGANIZATIONS), ["EU", "UN", "OECD"]);
  assert.equal(POLICY_JURISDICTIONS.length, 36);
  assert.equal(COUNTRY_COUNT_IS_CAP, false);
  // Brazil joined the news line only (Owner 2026-11-05), outside the 36 policy objects.
  assert.equal(NEWS_COUNTRIES.length, 19);
  assert.ok(ids(NEWS_COUNTRIES).includes("BR") && !ids(POLICY_JURISDICTIONS).includes("BR"));
  assert.equal(CHINA_SUBDIVISIONS.length, 14);
  assert.deepEqual(ids(JURISDICTIONS.filter((row) => row.parent === "AR")), ["AR-J", "AR-A", "AR-Y", "AR-K", "AR-M", "AR-Z"]);
  for (const row of JURISDICTIONS) {
    assert.ok(Object.isFrozen(row));
    if (row.kind !== "subdivision") continue;
    assert.ok(row.parent === "CN" || row.parent === "AR");
    assert.ok(row.news_scope && !row.policy_scope && row.policy_local_sources === "by_publication_duty", row.id);
  }
});

test("the dictionary only grew: geography stored under an earlier one stays valid", () => {
  assert.ok(GEOGRAPHY_DICTIONARY.includes("BR=巴西/Brazil"));
  for (const before of [
    "a0565f2db4fe0400ea18bd628daa41d5c6c0e7bd6a189db5ea98d4721e2e56b5", // before Brazil
    "cb96a6a74fd59e7004f1e439ea51327bc39d6c27d3d1d710248f52a79fef71a4", // before the province aliases
    "58dde75df5e5e2cf52ced36c4ba7351e006a1a8a8364bcf9315e88c7bbff1f08", // before the six Argentine provinces
    "a9320d57e3114d9e9174cee0e304743fdd2655af87460298be4663f1fa248b9b",
  ])
    assert.ok(compatibleGeographyRecipes().includes(before), before);
});

test("the list of countries and provinces changes only on purpose", () => {
  // Stored geography and the laws exam both rest on these bytes. A new line here also needs its earlier dictionary kept
  // above, and has the laws exam sat again.
  const bytes = readFileSync(new URL("../industry/jurisdictions/data.json", import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "d7049ca159eee54291795eb5d622019d444c8f10a84db1960402f82fe3b9e1a9");
});
