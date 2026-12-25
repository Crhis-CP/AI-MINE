// What each process of the site may hold (docs/SECURITY.md): the web process faces the internet, so it gets no
// credential and no way to the database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { environmentProblems, PROCESS_DATABASE_ROLES, type ProcessRole } from "@amp/backend/db";
import { parse } from "yaml";
import { webEnvironmentProblems } from "../../../apps/web/runtime-env.ts";
import { ROOT } from "../lib.ts";

type Service = { env_file?: unknown; environment?: Record<string, unknown>; networks?: string[]; network_mode?: string };
const compose = parse(readFileSync(path.join(ROOT, "docker-compose.yml"), "utf8"), { merge: true }) as {
  services: Record<string, Service>;
  networks: Record<string, { internal?: boolean }>;
};
/** What a service is started with. A name without a value would be taken from the server's own settings: `$`. */
function environment(service: Service): Record<string, string> {
  assert.ok(!Array.isArray(service.environment), "the environment is written as names with values, not as a list");
  return { ...Object.fromEntries(Object.entries(service.environment ?? {}).map(([key, value]) => [key, String(value ?? "$")])), NODE_ENV: "production" };
}

test("the web service holds no credential and cannot reach the database", () => {
  const { web, db } = compose.services as { web: Service; db: Service };
  assert.equal(web.env_file, undefined);
  assert.deepEqual(webEnvironmentProblems(environment(web)), []);
  assert.deepEqual([db.networks, compose.networks.db?.internal], [["db"], true], "the database is on a network of its own");
  assert.ok(!(web.networks ?? ["default"]).includes("db"));
  assert.deepEqual([web.network_mode, db.network_mode], [undefined, undefined]);
});

test("the API says which process it is and has the two secrets it cannot do without", () => {
  const env: Record<string, string> = environment(compose.services.api!);
  assert.deepEqual(environmentProblems("api", env), []);
  assert.equal(env.API_ROLE, "api");
  for (const key of ["PUBLIC_RATE_LIMIT_SECRET", "SESSION_SECRET"]) assert.ok(env[key]?.trim(), key);
});

test("a private address is refused as a source to fetch, whatever the server's own settings say", () => {
  for (const [name, service] of Object.entries(compose.services)) assert.ok(!/true|\$/.test(environment(service).ALLOW_PRIVATE_NETWORK_FETCH ?? ""), name);
});

// The web app may not import the engine, so it carries its own copy of this rule.
test("the web process refuses to start with a credential, in both copies of the rule", () => {
  const credentials = ["DATABASE_URL", "PGSERVICEFILE", "POSTGRES_USER", "LLM_API_KEY", "FUTURE_KEY", "SESSION_SECRET", "NEW_TOKEN", "ADMIN_PASSWORD"];
  for (const key of [...credentials, "DATABASE_URL_FUTURE", "DB_BACKUP_STORE_SECRET_ID", "FEISHU_PUSH_WEBHOOK_URL", "AMP_CREDENTIALS_DIR"])
    for (const NODE_ENV of [undefined, "development", "production"])
      for (const value of ["", "x"])
        for (const problems of [webEnvironmentProblems, (env: NodeJS.ProcessEnv) => environmentProblems("web", env)])
          assert.deepEqual(problems({ NODE_ENV, [key]: value }), [key]);
});

test("in production no process takes a system proxy, a stand-in user or private addresses", () => {
  for (const role of Object.keys(PROCESS_DATABASE_ROLES) as ProcessRole[])
    for (const [key, value] of [
      ["HTTP_PROXY", ""],
      ["https_proxy", "x"],
      ["DEV_AUTH_USER", "x"],
      ["ALLOW_PRIVATE_NETWORK_FETCH", "true"],
    ] as const) {
      const all = [(env: NodeJS.ProcessEnv) => environmentProblems(role, env), ...(role === "web" ? [webEnvironmentProblems] : [])];
      for (const problems of all) {
        assert.deepEqual(problems({ NODE_ENV: "production", [key]: value }), [key], role);
        assert.deepEqual(problems({ NODE_ENV: "production", EGRESS_PROXY_URL: "http://127.0.0.1:7890" }), [], role);
        assert.deepEqual(problems({ NODE_ENV: "development", [key]: value }), [], role);
      }
    }
});
