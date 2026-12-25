import { stopBoss } from "@amp/backend/jobs/queue";
import { apiRoleFromEnv, assertProcessEnvironment, assertProcessEnvironmentSource } from "@amp/backend/db";

/** Explicit composition root; importing this module creates no application or database resources. */
export async function startApi(env: Readonly<Record<string, string | undefined>>): Promise<void> {
  assertProcessEnvironmentSource(env);
  apiRoleFromEnv(env);
  assertProcessEnvironment("api", env);
  // Reject an invalid role or forbidden environment before loading backend configuration or credentials.
  const { assertProductionSecrets, config, isProduction } = await import("@amp/backend/config");
  const { assertSiteFilings } = await import("@amp/backend/site/filings");
  // Footer filing numbers are deployment settings: a malformed number, or a missing one under SITE_REQUIRE_FILINGS, stops start-up.
  assertSiteFilings(env);
  const { feishuLoginConfigured } = await import("@amp/backend/admin/auth");
  assertProductionSecrets([
    ["auth", "PUBLIC_RATE_LIMIT_SECRET"],
    ["auth", "SESSION_SECRET"],
  ]);
  if (isProduction && !(config.adminPassword && config.adminPassword.length >= 12) && !feishuLoginConfigured())
    throw new Error("Refusing to start in production: set ADMIN_PASSWORD (at least 12 characters) or configure Feishu sign-in");
  const { closeDb, initializeDb } = await import("@amp/backend/db");
  const { startHeartbeat } = await import("@amp/backend/operations/heartbeat");
  const { startWorkerWatchdog } = await import("@amp/backend/operations/watch");
  const { buildApp } = await import("./app.ts");
  const { startListWarming } = await import("@amp/backend/publication/pool");
  const { SERVER_MODULES } = await import("@amp/site/modules/server");
  const { installModules } = await import("@amp/backend/modules");
  installModules(SERVER_MODULES);
  await initializeDb("api", env);
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  try {
    app = await buildApp();
    await app.listen({ port: config.apiPort, host: env.API_HOST || "127.0.0.1" });
  } catch (error) {
    try {
      await app?.close();
    } finally {
      await closeDb();
    }
    throw error;
  }
  // Existing operational readers use this persisted heartbeat key across upgrades.
  const timers = [startHeartbeat(`private-api:${config.apiPort}`), startWorkerWatchdog()];
  // Recently opened list pages are kept ready between readers (TASK-0799). Off unless LIST_WARMING=on: with few readers
  // it recomputes every few seconds and cost production far more database time than it saved (#348 7534253513).
  const stopListWarming = env.LIST_WARMING === "on" ? startListWarming() : () => {};
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    for (const timer of timers) clearInterval(timer);
    stopListWarming();
    // The web process keeps connections open for its next request: each is closed as soon as its answer is out.
    setInterval(() => app?.server.closeIdleConnections(), 50).unref();
    try {
      await app?.close();
    } finally {
      try {
        await stopBoss();
      } finally {
        await closeDb();
      }
    }
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
