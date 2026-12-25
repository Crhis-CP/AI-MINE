// TASK-0004 D2/D3: process-owned database access. Construction validates configuration but does not connect.
import postgres from "postgres";

export const DATABASE_ROLES = ["public_read", "feedback_write", "private_ops", "auth", "worker", "migrate", "backup"] as const;
export type DatabaseRole = (typeof DATABASE_ROLES)[number];
export type QueryRole = Exclude<DatabaseRole, "backup">;
export const PROCESS_DATABASE_ROLES = {
  api: ["private_ops", "auth"],
  "public-api": ["public_read", "feedback_write"],
  "private-api": ["private_ops", "auth"],
  worker: ["worker", "backup"],
  migrate: ["migrate"],
  test: ["public_read", "feedback_write", "private_ops", "auth", "worker", "migrate"],
  web: [],
} as const satisfies Record<string, readonly DatabaseRole[]>;
export type ProcessRole = keyof typeof PROCESS_DATABASE_ROLES;
type Environment = Readonly<Record<string, string | undefined>>;
const variable = (role: DatabaseRole) => `DATABASE_URL_${role.toUpperCase()}`;

export type ApiRole = "api";

/** Old database profiles remain available to verification, but cannot select an API runtime. */
export function apiRoleFromEnv(env: Environment): ApiRole {
  if (env.API_ROLE === undefined || env.API_ROLE === "api") return "api";
  throw new Error("API_ROLE must be api when set; legacy API modes are no longer supported");
}

/** Backend configuration still reads the process environment; API startup must use that same source. */
export function assertProcessEnvironmentSource(env: Environment): void {
  if (env !== process.env) throw new Error("API startup requires the current process environment");
}

const PUBLIC_API_FORBIDDEN = new Set([
  "MODEL_REGISTRY_ENCRYPTION_KEY",
  "SESSION_SECRET",
  "ADMIN_PASSWORD",
  "ADMIN_FEISHU_UNION_IDS",
  "ADMIN_EMAILS",
  "ADMIN_FEISHU_TENANT_KEYS",
  "INGEST_TOKEN",
  "AMP_CREDENTIALS_DIR",
  "DAJIALA_KEY",
  "FEISHU_PUSH_WEBHOOK_URL",
  "FEISHU_PUSH_MIRROR_WEBHOOK_URL",
  "FEISHU_PUSH_ARGENTINA_WEBHOOK_URL",
  "DB_BACKUP_STORE_SECRET_ID",
  "DB_BACKUP_STORE_SECRET_KEY",
]);

/** TASK-0004 D7's exact public credential boundary, independent of required-key checks and D8. */
export function publicApiCredentialNames(env: Environment): string[] {
  return Object.keys(env)
    .filter(
      (name) =>
        env[name] !== undefined &&
        (PUBLIC_API_FORBIDDEN.has(name) || name.endsWith("_API_KEY") || /^FEISHU_(LOGIN_|APP_)/.test(name) || /^FEISHU_.*_CHAT_ID$/.test(name)),
    )
    .sort();
}

/** Call only at the public API composition root: production rejects; development warns without values. */
export function assertPublicApiCredentials(env: Environment, warn: (message: string) => void = console.warn): void {
  const names = publicApiCredentialNames(env);
  if (!names.length) return;
  const message = `public-api must not hold ${names.join(", ")}`;
  if (env.NODE_ENV === "production") throw new Error(message);
  warn(message);
}

/** Startup diagnostics contain variable names only; worker credentials stay allowed during M0. */
export function environmentProblems(role: ProcessRole, env: Environment = process.env): string[] {
  const isolated = role === "web";
  const production = env.NODE_ENV === "production";
  const publicCredentials = new Set(role === "public-api" && production ? publicApiCredentialNames(env) : []);
  return Object.keys(env)
    .filter((name) => {
      if (env[name] === undefined) return false;
      const credential =
        /^(DATABASE_URL|PG|POSTGRES_)/.test(name) || /_(KEY|SECRET|SECRET_ID|TOKEN|PASSWORD|WEBHOOK_URL)$/.test(name) || name === "AMP_CREDENTIALS_DIR";
      // EGRESS_PROXY_URL is optional and read only by the collector fetch (上游基础方案). It is not a
      // process-wide proxy. HTTP_PROXY, HTTPS_PROXY and ALL_PROXY stay forbidden so model calls,
      // which use plain fetch, are not carried out through them.
      const unsafe =
        /^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY)$/i.test(name) ||
        name.startsWith("DEV_AUTH_") ||
        (name === "ALLOW_PRIVATE_NETWORK_FETCH" && /^(1|true)$/i.test(env[name]!));
      return (isolated && credential) || (production && unsafe) || publicCredentials.has(name);
    })
    .sort();
}

export function assertProcessEnvironment(role: ProcessRole, env?: Environment): void {
  const problems = environmentProblems(role, env);
  if (problems.length) throw new Error(`${role} must not hold ${problems.join(", ")}`);
}

function validateUrl(value: string, key: string, processRole: ProcessRole): string {
  try {
    const url = new URL(value);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.pathname.length <= 1) throw new Error();
    // postgres.js forwards unrecognised DSN parameters as startup fields, including database/user.
    // Keep connection identity in the URL authority/path so the test-database guard checks the actual target.
    for (const name of url.searchParams.keys()) {
      if (!["sslmode", "target_session_attrs", "application_name"].includes(name)) throw new Error();
    }
    if (processRole === "test" && !/_(test|ci)$/.test(decodeURIComponent(url.pathname))) throw new Error();
  } catch {
    throw new Error(`${key} must be a PostgreSQL URL with a database${processRole === "test" ? " ending in _test or _ci" : ""}`);
  }
  return value;
}

/** Read only this process's role addresses; partial role configuration never falls back to a shared URL. */
export function databaseConfig(processRole: ProcessRole, env: Environment = process.env) {
  if (!Object.hasOwn(PROCESS_DATABASE_ROLES, processRole)) throw new Error("Unknown process role");
  assertProcessEnvironment(processRole, env);
  const allowed: readonly DatabaseRole[] = PROCESS_DATABASE_ROLES[processRole];
  const keys = Object.keys(env).filter((key) => key.startsWith("DATABASE_URL_") && env[key] !== undefined);
  for (const key of keys) {
    if (!DATABASE_ROLES.some((role) => variable(role) === key)) throw new Error(`Unknown database role variable: ${key}`);
    if (!allowed.some((role) => variable(role) === key)) throw new Error(`${processRole} must not hold ${key}`);
  }
  if (!allowed.length && env.DATABASE_URL !== undefined) throw new Error(`${processRole} must not hold DATABASE_URL`);
  if (processRole === "test" && keys.length) throw new Error(`${processRole} requires the transitional single DATABASE_URL`);
  const split = keys.length > 0;
  const urls = new Map<DatabaseRole, string>();
  for (const role of allowed) {
    const key = split ? variable(role) : "DATABASE_URL";
    const value = env[key];
    if (!value?.trim()) throw new Error(`Missing ${key} for ${processRole}`);
    urls.set(role, validateUrl(value, key, processRole));
  }
  const poolMax = env.DATABASE_POOL_MAX === undefined ? 10 : Number(env.DATABASE_POOL_MAX);
  if (!Number.isSafeInteger(poolMax) || poolMax < 1) throw new Error("DATABASE_POOL_MAX must be a positive integer");
  return {
    processRole,
    split,
    poolMax,
    urlFor(role: DatabaseRole): string {
      const url = urls.get(role);
      if (!url) throw new Error(`${processRole} cannot use database role ${role}`);
      return url;
    },
  };
}

// Match the transitional backend's numeric parsing, pooling and prepared-statement behaviour.
const numberType = (oid: number) => ({ to: oid, from: [oid], serialize: (value: unknown) => String(value), parse: (value: string) => Number(value) });
/**
 * Past any page, any batch. A statement that runs away fails, and its connection is free again. A transaction left open
 * is cut off with its connection, which the driver does not survive: the process ends and is started again.
 */
const LIMITS = {
  api: { statement_timeout: 60_000, idle_in_transaction_session_timeout: 300_000 },
  worker: { statement_timeout: 900_000, idle_in_transaction_session_timeout: 900_000 },
};
const connection = (url: string, max: number, processRole: ProcessRole, glance = false) =>
  postgres(url, {
    max,
    idle_timeout: 600,
    connect_timeout: 10,
    onnotice: () => {},
    // The driver asks every new connection for its array types, and nobody catches the error of that query: the limits would end the process.
    fetch_types: !glance,
    connection: {
      jit: "off",
      ...LIMITS[processRole as keyof typeof LIMITS],
      ...(glance && { default_transaction_read_only: true, statement_timeout: 2_000, lock_timeout: 250 }),
    },
    types: { int8: numberType(20), numeric: numberType(1700) },
  });
export type Database = ReturnType<typeof connection>;

/** Each composition root creates one access object; modules receive only the database handles it issues. */
export function createDatabaseAccess(processRole: ProcessRole, env: Environment = process.env, warn: (message: string) => void = console.warn) {
  const config = databaseConfig(processRole, env);
  const pools = new Map<string, Database>();
  let closed = false;
  if (!config.split && PROCESS_DATABASE_ROLES[processRole].length) warn("没有按角色分登录：当前使用单一 DATABASE_URL（过渡配置）");
  const handle = (role: QueryRole, kind: "pool" | "glance"): Database => {
    if (closed) throw new Error("Database access is closed");
    if ((role as DatabaseRole) === "backup") throw new Error("The backup role is reserved for pg_dump");
    const url = config.urlFor(role);
    const key = `${kind} ${url}`;
    let sql = pools.get(key);
    if (!sql) {
      try {
        sql = kind === "pool" ? connection(url, config.poolMax, processRole) : connection(url, 1, processRole, true);
      } catch {
        // Driver option errors can echo raw URL/PG* values. Do not retain the error as a cause either.
        throw new Error("Invalid PostgreSQL connection configuration");
      }
      pools.set(key, sql);
    }
    return sql;
  };
  return {
    processRole: config.processRole,
    split: config.split,
    dbFor: (role: QueryRole): Database => handle(role, "pool"),
    /**
     * One connection beside the pool for a look behind the scenes that no request waits for: it only reads, and what is stuck gives
     * up by itself. Use it without a transaction: when PostgreSQL goes away in the middle of one, the driver (postgres.js 3.4) still
     * writes its ROLLBACK, to a socket that is gone, and that ends the process.
     */
    glanceFor: (role: QueryRole): Database => handle(role, "glance"),
    queueUrl(): string {
      if (closed) throw new Error("Database access is closed");
      switch (config.processRole) {
        case "worker":
        case "test":
          return config.urlFor("worker");
        case "api":
        case "private-api":
          return config.urlFor("private_ops");
        default:
          throw new Error(`${config.processRole} cannot use the job queue`);
      }
    },
    backupUrl(): string {
      if (closed) throw new Error("Database access is closed");
      return config.urlFor("backup");
    },
    async close(): Promise<void> {
      closed = true;
      await Promise.all([...pools.values()].map((sql) => sql.end({ timeout: 5 })));
      pools.clear();
    },
  };
}
