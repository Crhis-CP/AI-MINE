// Runtime configuration. Secrets are loaded per group (models, collectors, integrations, auth)
// from dotenv files, and only by the backend processes that need them.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { DEFAULT_SELECTION_RULESET, SELECTION_RULESETS, type SelectionRuleset } from "@amp/industry/selection";
import { SITE } from "@amp/industry/site";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

const env = process.env;

/** Protected server configuration; callers must never serialize returned secrets. */
export const environmentValue = (name: string) => env[name];

export const isProduction = env.NODE_ENV === "production";

function str(name: string, fallback?: string): string {
  const value = env[name];
  if (value !== undefined && value !== "") return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required environment variable ${name}`);
}

function int(name: string, fallback: number): number {
  const value = env[name];
  if (value === undefined || value === "") return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) throw new Error(`Environment variable ${name} must be an integer`);
  return parsed;
}

function bool(name: string, fallback: boolean): boolean {
  const value = env[name];
  if (value === undefined || value === "") return fallback;
  return value === "1" || value.toLowerCase() === "true";
}

export const config = {
  databaseUrl: str("DATABASE_URL", "postgres://127.0.0.1:5432/amp"),
  apiPort: int("API_PORT", 3001),
  webPort: int("WEB_PORT", 3000),
  apiBaseUrl: str("API_BASE_URL", "http://127.0.0.1:3001"),
  privateHost: env.PRIVATE_HOST || null,
  // Every generated absolute link uses this address, whatever Host a request arrives with.
  siteUrl: str("SITE_URL", SITE.defaultUrl).replace(/\/+$/, ""),
  selectedVisibleAfterSeconds: int("SELECTED_VISIBLE_AFTER_SECONDS", 180),
  /**
   * The mining scoring standard the Owner has confirmed, as the score version of the rule set and prompt layout in use
   * (selectionRuleset and analysisPromptLayout below; e.g. selection-score-global-shared@…+weights@…). Production
   * scores and selects only with that exact version.
   */
  selectionConfirmedVersion: env.SELECTION_CONFIRMED_VERSION || null,
  metalPriceRelayUrl: env.METAL_PRICE_RELAY_URL || null,
  metalPriceRelayKeyFile: str("METAL_PRICE_RELAY_KEY_FILE", "/run/price-relay/signing.pem"),
  egressProxyUrl: env.EGRESS_PROXY_URL || null,
  allowPrivateNetworkFetch: bool("ALLOW_PRIVATE_NETWORK_FETCH", false),
  feishuContentPushEnabled: bool("FEISHU_CONTENT_PUSH_ENABLED", false),
  indexNowSubmitEnabled: bool("INDEXNOW_SUBMIT_ENABLED", false),
  /** IndexNow key (32 hex characters); without one nothing is submitted and no key file is served. */
  indexNowKey: /^[0-9a-f]{32}$/.test(env.INDEXNOW_KEY ?? "") ? env.INDEXNOW_KEY! : null,
  imgProxyRequireSig: bool("IMG_PROXY_REQUIRE_SIG", true),
  /** Optional directory of per-group dotenv files (models.env, collectors.env, …); normally everything is in .env. */
  credentialsDir: env.AMP_CREDENTIALS_DIR || null,
  dataDir: str("AMP_DATA_DIR", path.join(REPO_ROOT, ".data")),
  // Name of this deployment in alerts ("production" sends them without a prefix).
  environmentName: str("AMP_ENVIRONMENT", isProduction ? "production" : "development"),
  // Model calls are live unless explicitly disabled (tests, replays).
  modelCallsEnabled: bool("MODEL_CALLS_ENABLED", true),
  /** Only the Owner's separately approved activation may set the exact literal true. */
  originalPostAdmissionEnabled: env.ORIGINAL_POST_ADMISSION_ENABLED === "true",
  devAdmin: env.DEV_AUTH_ROLE === "admin" ? { displayName: env.DEV_AUTH_DISPLAY_NAME || "Dev Admin" } : null,
  /** The admin password (at least 12 characters). Feishu sign-in below is optional. */
  adminPassword: env.ADMIN_PASSWORD || null,
  adminUnionIds: (env.ADMIN_FEISHU_UNION_IDS || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean),
  adminEmails: (env.ADMIN_EMAILS || "")
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean),
  /**
   * The Feishu organisations (tenant_key) whose members an ADMIN_EMAILS entry may admit. Any organisation's own
   * administrator can give a member any email address, so an email alone never admits; empty means only union IDs do.
   */
  adminTenantKeys: (env.ADMIN_FEISHU_TENANT_KEYS || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean),
};

export type AnalysisPromptLayout = "shared" | "separate";
/**
 * How the per-article analysis steps lay out their prompts (ANALYSIS_PROMPT_LAYOUT, editorial/analysis-layout.ts):
 * `shared` (default) sends every step the same leading system prompt and article material, so a provider's prefix
 * cache bills the body once at the miss price; `separate` is the earlier per-step layout. Read at call time, like the
 * collection switches below, so an evaluation can run either layout in one process.
 */
export function analysisPromptLayout(): AnalysisPromptLayout {
  const value = env.ANALYSIS_PROMPT_LAYOUT;
  if (value === undefined || value === "" || value === "shared") return "shared";
  if (value === "separate") return value;
  throw new Error(`ANALYSIS_PROMPT_LAYOUT must be "shared" or "separate" (got "${value}")`);
}

export type { SelectionRuleset };
/**
 * Which selection rules the analysis sends (SELECTION_RULESET; the prompt files of each set are named in
 * industry/selection.ts): `global` (default) scores 精选 by worldwide reach and passes four more layers into “全部”;
 * `classic` is the earlier production rules, kept byte for byte for a rollback. Either layout takes its score and
 * prefilter rules from the set, and each set has its own prompt versions, so SELECTION_CONFIRMED_VERSION must name the
 * score version of the set in use. Read at call time like the layout; any other value is an error, never a fallback.
 */
export function selectionRuleset(): SelectionRuleset {
  const value = env.SELECTION_RULESET;
  if (value === undefined || value === "") return DEFAULT_SELECTION_RULESET;
  if (Object.hasOwn(SELECTION_RULESETS, value)) return value as SelectionRuleset;
  throw new Error(`SELECTION_RULESET must be one of ${Object.keys(SELECTION_RULESETS).join(", ")} (got "${value}")`);
}
// A mistyped rule set stops every backend process as it starts, before any article is judged with other rules.
selectionRuleset();

/**
 * Paid English titles and summaries for the English interface (EN_COPY_ENABLED, TASK-0595, Owner 2026-11-08). Off
 * unless the exact literal true: then public news items are queued for one small model call each. Copies already
 * written are shown either way (reading them costs nothing). Read at call time, like the switches below.
 */
export const englishCopyEnabled = () => env.EN_COPY_ENABLED === "true";

/**
 * Paid embeddings for the event grouping's recall (EMBEDDINGS_ENABLED, DEC-29: off by default, a new paid service needs
 * the Owner). Off unless the exact literal true, so a key added for something else (DASHSCOPE_API_KEY also serves the
 * qwen model presets) never switches grouping to paid vector recall by itself (TASK-0367). Read at call time, from the
 * process environment only: a credentials file (models.env) does not set it.
 */
export const embeddingsEnabled = () => env.EMBEDDINGS_ENABLED === "true";

/** Read dynamically so a paused lane is observed before the next queued source starts. */
export const sourceCollectionEnabled = (lane: "news" | "policy") => env.COLLECT_ENABLED !== "false" && env[`COLLECT_${lane.toUpperCase()}_ENABLED`] !== "false";
export function sourceCollectionConcurrency(lane: "news" | "policy"): number {
  const n = Number(env[`FETCH_${lane.toUpperCase()}_CONCURRENCY`] ?? (lane === "news" ? (env.FETCH_CONCURRENCY ?? 8) : 2));
  return Number.isInteger(n) && n > 0 ? Math.min(n, 32) : lane === "news" ? 8 : 2;
}

export type CredentialGroup = "models" | "collectors" | "integrations" | "auth";

const groupCache = new Map<CredentialGroup, Record<string, string>>();

/**
 * Loads one credential group from an optional dotenv file (AMP_CREDENTIALS_DIR/<group>.env). Values
 * in the environment always win; a normal deployment only uses environment variables (.env).
 */
export function credentials(group: CredentialGroup): Record<string, string> {
  const cached = groupCache.get(group);
  if (cached) return cached;
  const file = config.credentialsDir ? path.join(config.credentialsDir, `${group}.env`) : null;
  const parsed: Record<string, string> = file && existsSync(file) ? (parseEnv(readFileSync(file, "utf8")) as Record<string, string>) : {};
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) merged[key] = env[key] ?? value;
  groupCache.set(group, merged);
  return merged;
}

export function credential(group: CredentialGroup, name: string): string | null {
  const value = env[name] ?? credentials(group)[name];
  return value && value.trim() !== "" ? value : null;
}

/** Configuration presence only; never probes the service or returns secret/error values. */
export function bodyReaderConfiguration() {
  if (env.JINA_BODY_FALLBACK === "false") return { state: "disabled" as const, detail: "正文读取备用已关闭" };
  try {
    return credential("collectors", "JINA_API_KEY")
      ? { state: "configured" as const, detail: "正文读取备用配置已齐；尚未验证服务可用性" }
      : { state: "missing" as const, detail: "未配置正文读取凭据" };
  } catch {
    return { state: "unavailable" as const, detail: "正文读取凭据配置无法读取" };
  }
}

const PLACEHOLDER = /^(changeme|placeholder|dummy|test|xxx+|your[-_ ].*|<.*>)$/i;

/** Production refuses to start with missing or placeholder critical secrets, or dev-login bypasses. */
export function assertProductionSecrets(names: Array<[CredentialGroup, string]>): void {
  if (!isProduction) return;
  const problems: string[] = [];
  for (const [group, name] of names) {
    const value = credential(group, name);
    if (!value || PLACEHOLDER.test(value) || value.length < 8) problems.push(name);
  }
  for (const key of Object.keys(env)) if (key.startsWith("DEV_AUTH_")) problems.push(`${key} (dev login bypass)`);
  if (config.allowPrivateNetworkFetch) problems.push("ALLOW_PRIVATE_NETWORK_FETCH");
  if (problems.length > 0) throw new Error(`Refusing to start in production: ${problems.join(", ")}`);
}
