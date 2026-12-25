// The OpenAPI documents of every declared route, built from the shared Zod contracts by a server that never listens.
// What others call is written down, so a change to it shows in a diff: reference/contracts/v3.openapi.json (served at
// /openapi-v3.json) and v1.openapi.json. The site's own and the back office's documents exist in memory, for the tests
// that read them.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import Fastify from "fastify";
import swagger from "@fastify/swagger";
import { createJsonSchemaTransform, createJsonSchemaTransformObject, serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { z } from "zod";
import * as publicContracts from "@amp/contracts/http/public";
import { V3ItemsQuery, V3EventsQuery, v3Routes, v3Schemas } from "@amp/contracts/http/v3";
import * as privateContracts from "@amp/contracts/http/private";

const written = (version: "v1" | "v3") => new URL(`../../reference/contracts/${version}.openapi.json`, import.meta.url);

// biome-ignore lint/suspicious/noExplicitAny: an OpenAPI document, read by path in the tests
export type OpenApi = any;
function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, ordered(item)]),
  );
}
const published = { schemas: { ...publicContracts.schemas, ...v3Schemas }, routes: { ...publicContracts.routes, ...v3Routes } };

/** Everything one audience may call. */
export async function openApi(audience: "public" | "private"): Promise<OpenApi> {
  const contracts = audience === "public" ? published : privateContracts;
  const registry = z.registry<{ id?: string; [key: string]: unknown }>();
  for (const [id, schema] of Object.entries(contracts.schemas)) registry.add(schema, { id });
  const app = Fastify({ logger: false });
  app.setSerializerCompiler(serializerCompiler);
  app.setValidatorCompiler(validatorCompiler);
  try {
    await app.register(swagger, {
      openapi: { openapi: "3.1.0", info: { title: `AI矿策 ${audience}`, version: audience === "private" ? "0.4.0" : "0.3.0" } },
      convertConstToEnum: false,
      transform: createJsonSchemaTransform({ schemaRegistry: registry }),
      transformObject: createJsonSchemaTransformObject({ schemaRegistry: registry }),
    });
    // Declaration-only server: it never listens or imports backend handlers.
    for (const route of Object.values(contracts.routes)) app.route({ ...route, handler: () => undefined });
    await app.ready();
    const document = app.swagger();
    if (audience === "public") {
      // The isolated schema registry omits global Zod metadata; retain these declared query meanings.
      for (const [routePath, query] of [
        ["/api/site/pool", publicContracts.PoolQuery],
        ["/api/v3/items", V3ItemsQuery],
        ["/api/v3/events", V3EventsQuery],
      ] as const) {
        for (const parameter of document.paths?.[routePath]?.get?.parameters ?? []) {
          if ("$ref" in parameter || parameter.in !== "query") continue;
          if (parameter.name === "on" || parameter.name === "from" || parameter.name === "to") {
            parameter.description = query.shape[parameter.name].unwrap().description;
          }
        }
      }
      for (const [routePath, pathItem] of Object.entries(document.paths ?? {})) {
        if (!routePath.startsWith("/api/v3/")) continue;
        const responses = pathItem?.get?.responses;
        if (!responses) continue;
        for (const status of ["200", "304", "429", "503"]) {
          const response = responses[status];
          if (!response || "$ref" in response) continue;
          const headers: Record<string, { description: string; schema: { type: "string"; enum?: string[]; pattern?: string } }> = {
            "Cache-Control": { description: "每次请求重新确认当前公开资格；不保存响应副本。", schema: { type: "string", enum: ["no-store"] } },
          };
          if ((status === "200" || status === "304") && routePath !== "/api/v3/freshness")
            headers.ETag = { description: "当前公开表示的弱实体标签；不包含每次请求的生成时刻。", schema: { type: "string" } };
          if (status === "429" || status === "503")
            headers["Retry-After"] = { description: "建议等待的秒数。", schema: { type: "string", pattern: "^[0-9]+$" } };
          response.headers = { ...response.headers, ...headers };
        }
      }
    }
    if (audience === "public")
      for (const [routePath, pathItem] of Object.entries(document.paths ?? {})) {
        if (!routePath.startsWith("/api/v1/agent")) continue;
        const response = pathItem?.get?.responses?.["200"];
        if (response && !("$ref" in response) && response.content?.["application/json"]) {
          response.content["text/markdown"] = response.content["application/json"];
          delete response.content["application/json"];
        }
      }
    return ordered(document);
  } finally {
    await app.close();
  }
}

/** One version's document: its routes and every schema they reach (and those `named`), cut out of the public one. */
function slice(source: OpenApi, prefix: string, info: { title: string; version: string }, named: string[] = []): OpenApi {
  const paths = Object.fromEntries(Object.entries(source.paths).filter(([name]) => name.startsWith(prefix)));
  const used = new Set<string>();
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (key === "$ref" && typeof child === "string" && child.startsWith("#/components/schemas/")) {
        const name = child.slice("#/components/schemas/".length);
        if (!used.has(name)) {
          used.add(name);
          visit(source.components?.schemas?.[name]);
        }
      } else visit(child);
    }
  };
  visit(paths);
  for (const name of named) visit({ $ref: `#/components/schemas/${name}` });
  const schemas = Object.fromEntries([...used].map((name) => [name, source.components.schemas[name]]));
  return ordered({ openapi: "3.1.0", info, paths, components: { schemas } });
}
export const v1OpenApi = (source: OpenApi) => slice(source, "/api/v1/", { title: "AI矿策 API v1", version: "1.0.0" });
/** Response extensions may inline bodies; published component names remain valid external references. */
export const v3OpenApi = (source: OpenApi) =>
  slice(source, "/api/v3/", { title: "AI矿策公开 API", version: "3.1.0" }, Object.keys({ ...v3Schemas, ...publicContracts.policySchemas }));

/** Valid JSON with one line for each route and each schema: small to serve, and a change still shows as one line. */
export function compact(doc: OpenApi): string {
  const lines = (entries: object) =>
    Object.entries(entries)
      .map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`)
      .join(",\n");
  return `{"openapi":${JSON.stringify(doc.openapi)},"info":${JSON.stringify(doc.info)},"paths":{\n${lines(doc.paths)}\n},"components":{"schemas":{\n${lines(doc.components.schemas)}\n}}}\n`;
}

if (import.meta.main) {
  const source = await openApi("public");
  for (const [version, cut] of [
    ["v1", v1OpenApi],
    ["v3", v3OpenApi],
  ] as const) {
    const text = compact(cut(source));
    if (!process.argv.includes("--check")) writeFileSync(written(version), text);
    else if (!existsSync(written(version)) || readFileSync(written(version), "utf8") !== text)
      throw new Error(`reference/contracts/${version}.openapi.json is out of date: npm run contracts:gen`);
  }
}
