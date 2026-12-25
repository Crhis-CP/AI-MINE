import { analysisPromptLayout, config } from "../config.ts";
import { SELECTION } from "@amp/industry/selection";
import { prefilterSystem } from "../editorial/writing.ts";
import { promptVersionsFor, scoreConfirmationVersion, scoreStandardVersion, scoreSystem } from "../editorial/analysis-layout.ts";
import { currentModelConfiguration, modelConfigurationIdentity } from "../providers/model-configuration.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import type { Db } from "../db.ts";
import type { z } from "zod";
import { SelectionModelIdentity } from "@amp/contracts/http/private";
export type ModelIdentityPort = (
  capability: "score",
  db?: Db,
) => Promise<{ key: string; service: string | null; requestedModel: string | null; configuration_hash: string | null }>;
/** A model whose configuration cannot be read is unknown: never a made-up hash. */
export async function currentSelectionModel(db?: Db, read: ModelIdentityPort = currentModelConfiguration): Promise<z.infer<typeof SelectionModelIdentity>> {
  try {
    const row = await read("score", db);
    return SelectionModelIdentity.parse({
      model: row.key,
      configurationHash: row.configuration_hash,
      state: row.configuration_hash ? "known" : "unknown",
      reason: row.configuration_hash ? null : "当前模型配置身份尚未取得",
    });
  } catch {
    return { model: "unavailable", configurationHash: null, state: "unknown", reason: "当前模型配置暂不可核实" };
  }
}
/**
 * The score standard of the configured selection rule set (SELECTION_RULESET), as the configured prompt layout sends
 * it: a layout or rule set switch is a new standard to confirm.
 */
export function selectionStandardSnapshot() {
  const text = scoreSystem(),
    layout = analysisPromptLayout(),
    standardVersion = scoreStandardVersion(layout);
  return {
    standardVersion,
    contentHash: sha256(text),
    prefilterVersion: promptVersionsFor(layout).prefilter,
    thresholdVersion: sha256(stableJson(SELECTION.thresholds)),
    thresholds: SELECTION.thresholds,
    text,
    prefilterText: prefilterSystem(),
    deploymentConfirmedVersion: config.selectionConfirmedVersion,
    // SELECTION_CONFIRMED_VERSION names the score standard of this layout and rule set (score rules, preamble and step
    // instruction, material recipe, weights; TASK-0710), as scoringConfirmed reads it.
    configuredForCurrent: config.selectionConfirmedVersion === scoreConfirmationVersion(layout),
    effectiveAt: null,
  };
}

export async function selectionModelIdentity(key: string, db?: Db) {
  try {
    return (await modelConfigurationIdentity(key, db)).configuration_hash;
  } catch {
    return null;
  }
}
