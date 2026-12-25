import { apiRoleFromEnv, databaseConfig } from "@amp/backend/db";

type Environment = Readonly<Record<string, string | undefined>>;
const RUNTIME = [
  "PATH",
  "HOME",
  "USER",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TERM",
  "TZ",
  "NO_COLOR",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "DATABASE_URL",
  "SITE_URL",
  "API_HOST",
  "API_PORT",
  "LOG_LEVEL",
  "AMP_DATA_DIR",
  "AMP_RELEASE",
  "AMP_ENVIRONMENT",
];
const pick = (env: Environment, keys: string[]) => Object.fromEntries(keys.filter((key) => env[key] !== undefined).map((key) => [key, env[key]!]));

/** Isolated tests only. Deliberate rejection-test pollution belongs after this whitelist. */
export function apiChildEnvironment(input: Environment): Record<string, string> {
  apiRoleFromEnv(input);
  databaseConfig("test", { DATABASE_URL: input.DATABASE_URL });
  const keys = ["PUBLIC_RATE_LIMIT_SECRET", "INDEXNOW_KEY", "MCP_ALLOWED_HOSTS", "SESSION_SECRET", "ADMIN_PASSWORD", "PRIVATE_HOST"];
  return {
    ...pick(input, [...RUNTIME, ...keys]),
    NODE_ENV: input.NODE_ENV ?? "production",
    API_ROLE: "api",
    API_HOST: input.API_HOST ?? "127.0.0.1",
    API_PORT: input.API_PORT ?? "3001",
    COLLECT_ENABLED: "false",
    MODEL_CALLS_ENABLED: "false",
    FEISHU_CONTENT_PUSH_ENABLED: "false",
    INDEXNOW_SUBMIT_ENABLED: "false",
    AMP_CREDENTIALS_DIR: "/nonexistent-test-credentials",
  };
}
