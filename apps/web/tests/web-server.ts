// Test support (TASK-1043): the production web server on a free port, in front of a test's own synthetic API or the
// demo's. Run after `npm run build --workspace @amp/web`.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { webEnvironment } from "../runtime-env.ts";

export interface Web {
  origin: string;
  stop: () => Promise<void>;
}

/** A program of the repository in a process of its own, once it has printed where it answers. */
export async function serve(file: string, env: Record<string, string | undefined>, says: RegExp): Promise<Web> {
  const child: ChildProcess = spawn(process.execPath, [fileURLToPath(new URL(file, import.meta.url))], { env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  const port = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${file} did not start: ${logs}`)), 15_000);
    const take = (chunk: Buffer) => {
      logs += chunk;
      const found = logs.match(says)?.[1];
      if (!found) return;
      clearTimeout(timer);
      resolve(found);
    };
    child.stdout!.on("data", take);
    child.stderr!.on("data", take);
    child.once("exit", () => reject(new Error(`${file} exited: ${logs}`)));
  });
  return {
    origin: `http://127.0.0.1:${port}`,
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      await once(child, "exit");
    },
  };
}

/** The demo's API (e2e/demo-api.ts): synthetic, but for the laws. */
export const startDemo = () =>
  serve("../../../e2e/demo-api.ts", { PATH: process.env.PATH, DEMO_API_PORT: "0" }, /Demo reader API .* at http:\/\/127\.0\.0\.1:(\d+)/);

/** `impl` is READER_IMPL: which pages the rewritten reader answers. */
export async function startWeb(api: string, { impl, release }: { impl: string; release: string }): Promise<Web> {
  for (const group of ["public", "reader"])
    assert.ok(existsSync(fileURLToPath(new URL(`../build/${group}/server/index.js`, import.meta.url))), `apps/web/build/${group} is missing: build first`);
  return serve(
    "../server.ts",
    webEnvironment({
      PATH: process.env.PATH,
      NODE_ENV: "production",
      AMP_RELEASE: release,
      WEB_PORT: "0",
      WEB_HOST: "127.0.0.1",
      SITE_URL: "https://example.com",
      PRIVATE_HOST: "private.localhost",
      API_BASE_URL: api,
      PRIVATE_API_BASE_URL: api,
      READER_IMPL: impl,
    }),
    /"msg":"web started","port":(\d+)/,
  );
}
