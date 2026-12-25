// The models this deployment can call: the presets of site/models.ts with the addresses and keys of the environment, and the connections an administrator registered.
import { PRESETS } from "@amp/site/models";
import { modelBudgetService } from "./model-budget.ts";
import { connectionRow, modelConfigurationHash, registeredModelId, registeredModelSpec } from "./model-registry.ts";
import { credential } from "../config.ts";
import { sha256, stableJson } from "../lib/ids.ts";

export interface ModelSpec {
  key: string;
  service: string;
  model: string;
  baseUrlEnv: string;
  apiKeyEnv: string;
  /** Extra request fields, e.g. switching reasoning off for short structured tasks. */
  extra?: Record<string, unknown>;
  jsonMode: boolean;
  vision?: boolean;
}

function extraFromEnv(value: string | undefined): Record<string, unknown> | undefined {
  if (!value) return undefined;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    throw new Error('LLM_EXTRA_JSON must be a JSON object, e.g. {"enable_thinking": false}');
  }
}

/** True only when this preset has an address, a model name and a key. The key itself is not returned. */
export function modelPresetReady(key: string): boolean {
  const spec = MODELS[key];
  if (!spec?.model) return false;
  try {
    return !!(credential("models", spec.baseUrlEnv) && credential("models", spec.apiKeyEnv));
  } catch {
    return false;
  }
}

export const MODELS: Record<string, ModelSpec> = {
  // Read from the environment at call time.
  default: {
    key: "default",
    service: "llm",
    baseUrlEnv: "LLM_BASE_URL",
    apiKeyEnv: "LLM_API_KEY",
    get model() {
      return process.env.LLM_MODEL ?? "";
    },
    get extra() {
      return extraFromEnv(process.env.LLM_EXTRA_JSON);
    },
    get jsonMode() {
      return process.env.LLM_JSON_MODE !== "false";
    },
    get vision() {
      return process.env.LLM_VISION === "true";
    },
  },
  ...Object.fromEntries(Object.entries(PRESETS).map(([key, spec]) => [key, { key, ...spec }])),
};

/** Non-secret setup metadata. It does not claim that a credential, connection test or quality release exists. */
export function environmentModelMetadata(key: string) {
  const spec = MODELS[key];
  if (!spec) return null;
  try {
    const base = credential("models", spec.baseUrlEnv);
    return {
      key,
      service: spec.service,
      model: spec.model,
      vision: !!spec.vision,
      budgetService: base ? modelBudgetService(base, spec.service) : spec.service,
      ...(base && spec.model ? environmentConfiguration(spec, base) : { configuration_hash: null }),
    };
  } catch {
    return { key, service: spec.service, model: spec.model, vision: !!spec.vision, configuration_hash: null };
  }
}

/** Names what a request to this model goes out with now, its address, model and settings; null when it cannot go out. */
export async function modelConfiguration(key: string): Promise<string | null> {
  const id = registeredModelId(key);
  return id ? modelConfigurationHash((await connectionRow(id)).config) : (environmentModelMetadata(key)?.configuration_hash ?? null);
}

export async function modelSpecFor(key: string) {
  return (await registeredModelSpec(key)) ?? MODELS[key] ?? null;
}

export function environmentConfiguration(spec: ModelSpec, baseUrl: string) {
  const model = typeof spec.extra?.model === "string" ? spec.extra.model : spec.model;
  const endpoint = `${baseUrl.replace(/\/$/, "")}/chat/completions`;
  return { model, configuration_hash: sha256(stableJson(["openai-compatible", endpoint, model, !!spec.vision, spec.jsonMode, spec.extra ?? null])) };
}
