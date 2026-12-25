import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { ModuleNotice, ModuleBrand, TopicSummary } from "@amp/contracts/http/public";
import { v3Routes } from "@amp/contracts/http/v3";
import { openApi } from "../scripts/contracts/generate.ts";

test("module response metadata is optional and never replaces document notice semantics", () => {
  const version = { content_version: null, generated_at: "2026-10-24T12:00:00Z", state: "empty" };
  const wire = v3Routes.v3Version.schema.response[200];
  assert.deepEqual(wire.parse(version), version);
  const withNotice = { ...version, module_notice: { title: "合成提示", link: "/terms" } };
  assert.deepEqual(wire.parse(withNotice), withNotice);
  assert.equal(wire.safeParse({ ...version, unexpected: true }).success, false);
  for (const invalid of [null, [], "not an object"]) assert.equal(ModuleNotice.safeParse(invalid).success, false);
  assert.equal(v3Routes.v3Item.schema.response[200].shape.notice.safeParse("正文已有说明").success, true);
  assert.equal(v3Routes.v3Item.schema.response[200].shape.notice.safeParse({ title: "不能替换正文说明" }).success, false);
  assert.equal(v3Routes.v3Version.schema.response[400].safeParse({ code: "bad", message: "错误", request_id: "fixture", module_notice: {} }).success, false);
});

test("optional topic marks use local assets or text without forcing a new brand on legacy responses", () => {
  const topic = {
    slug: "fixture",
    name: "合成矿企",
    group: "company",
    definition: "合成说明",
    total: 0,
    recent: 0,
    indexable: false,
    latestAt: null,
    basis: "all",
  };
  assert.deepEqual(TopicSummary.parse(topic), topic);
  const brand = { src: "/assets/fixture.svg", monogram: "矿", raster: false };
  assert.deepEqual(TopicSummary.parse({ ...topic, brand }).brand, brand);
  assert.equal(ModuleBrand.safeParse({ ...brand, src: null }).success, true);
  for (const src of ["https://example.invalid/mark.svg", "//example.invalid/mark.svg", "/\\example.invalid/mark.svg", "/bad\npath"])
    assert.equal(ModuleBrand.safeParse({ ...brand, src }).success, false, src);
});

test("legacy JSON documentation keeps optional module metadata out of errors and required fields", () => {
  const spec = JSON.parse(readFileSync(new URL("../reference/public-v1.openapi.json", import.meta.url), "utf8"));
  const schemas = spec.components.schemas;
  for (const route of Object.values(spec.paths) as Array<{ get: { responses: Record<string, { content: Record<string, { schema: { $ref: string } }> }> } }>) {
    const name = route.get.responses["200"]!.content["application/json"]!.schema.$ref.split("/").at(-1)!;
    assert.deepEqual(schemas[name].properties.module_notice, { $ref: "#/components/schemas/ModuleNotice" });
    assert.ok(!schemas[name].required?.includes("module_notice"));
  }
  assert.equal(schemas.ModuleNotice.type, "object");
  assert.equal(schemas.Problem.properties.module_notice, undefined);
});

test("generated module responses preserve existing named schemas and literal constraints", async () => {
  const names = [
    "Policy",
    "PolicyCursorResponse",
    "PolicyHistoryPage",
    "PolicyReport",
    "PolicyScopeList",
    "PolicyThread",
    "V3Changes",
    "V3Event",
    "V3Events",
    "V3Hot",
    "V3ItemDetail",
    "V3Items",
    "V3ReadingPage",
    "V3Report",
    "V3Saved",
    "V3Snapshot",
    "V3Story",
    "V3Version",
  ];
  const v3 = JSON.parse(readFileSync(new URL("../reference/contracts/v3.openapi.json", import.meta.url), "utf8"));
  for (const [file, spec] of Object.entries({ public: await openApi("public"), v3 })) {
    for (const name of names) assert.ok(spec.components.schemas[name], `${file}: stable schema ${name}`);
    const body = (path: string) => spec.paths[path].get.responses["200"].content["application/json"].schema;
    assert.equal(body("/api/v3/items/{id}").properties.content_kind.const, "news");
    for (const path of ["/api/v3/reports/{id}", "/api/v3/policies/reports/{id}"]) assert.equal(body(path).properties.timezone.const, "Asia/Shanghai");
    assert.deepEqual(
      body("/api/v3/featured/changes").properties.changes.items.oneOf.map((v: { properties: { op: { const: string } } }) => v.properties.op.const),
      ["upsert", "remove"],
    );
    const visit = (value: unknown) => {
      if (!value || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        if (key === "$ref" && typeof child === "string" && child.startsWith("#/components/schemas/"))
          assert.ok(spec.components.schemas[child.slice("#/components/schemas/".length)], `${file}: dangling ${child}`);
        else visit(child);
      }
    };
    visit(spec);
  }
});

test("the generated components keep x optional, and a card carries neither the post's text nor its translation", async () => {
  const { schemas } = (await openApi("public")).components;
  assert.ok(schemas.FeedItemSummary.properties.x);
  assert.ok(!schemas.FeedItemSummary.required.includes("x"));
  for (const name of ["XPostFeedView", "XPostDetailView"]) {
    assert.equal(schemas[name].additionalProperties, false);
    assert.equal(schemas[name].properties.text, undefined);
    assert.equal(schemas[name].properties.translation, undefined);
  }
  assert.ok(!schemas.XPostDetailFields.required?.includes("x"));
});
