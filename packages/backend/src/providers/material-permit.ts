import { SourceInputManifestSchema } from "@amp/contracts/source-policy";
import type { z } from "zod";
import { readCurrentSourcePolicy, evaluateSourcePolicy } from "../sources/permission-store.ts";
import { readSourceDateContext } from "../sources/store.ts";
import { sha256, stableJson } from "../lib/ids.ts";

type Manifest = z.infer<typeof SourceInputManifestSchema>;
type PermitTarget = { modelKey: string; configurationHash: string };
/** What a model call must hold before the materials in it may leave for a supplier. */
export type MaterialPermit = {
  sourceIds: readonly string[];
  inputFingerprint: string;
  authorize(target: PermitTarget): Promise<{ inputFingerprint: string; beforeRequest(): Promise<void>; afterResponse(): Promise<void> }>;
};
/** The materials one request is made from, and the exact prepared request. */
export type MaterialSnapshot = { manifest: Manifest; inputFingerprint: string };

/** The permission each source holds now. Every later check is made at these versions, so an edit in between refuses the call. */
export async function sourcePermissionVersions(manifest: Manifest): Promise<Record<string, number>> {
  const versions: Record<string, number> = {};
  for (const id of new Set(manifest.materials.map((m) => m.source_id))) {
    const policy = await readCurrentSourcePolicy(id);
    if (!policy) throw new Error("来源许可记录缺失");
    versions[id] = policy.permission_version;
  }
  return versions;
}

/** Why these materials may not go to a supplier at this moment, or null when every one of them may. */
async function refusal(manifest: Manifest, versions: Record<string, number>): Promise<string | null> {
  try {
    for (const id of Object.keys(versions)) if ((await readSourceDateContext(id))?.lane !== manifest.lane) return "lane_mismatch";
    for (const { source_id, resource } of manifest.materials) {
      const answer = await evaluateSourcePolicy({
        source_id,
        lane: manifest.lane,
        capability: "external_model",
        expected_permission_version: versions[source_id],
        resource,
      });
      if (answer.decision !== "allow") return answer.reason;
    }
    return null;
  } catch {
    return "verification_unavailable";
  }
}

/**
 * The materials are read again from what is stored, and the stored permission asked again, right before each send and
 * once more on the answer. Nothing is kept from an earlier "yes".
 */
export function createMaterialPermit(ports: {
  root: AbortSignal;
  stopBeforeSend?: AbortSignal;
  snapshot: MaterialSnapshot;
  current(): Promise<MaterialSnapshot>;
  /** Given when the caller has already recorded them with the request; read at `authorize` otherwise. */
  permissionVersions?: Record<string, number>;
}): MaterialPermit {
  if (!/^[a-f0-9]{64}$/u.test(ports.snapshot.inputFingerprint)) throw new Error("模型处理缺少实际输入指纹");
  const initial = { manifest: SourceInputManifestSchema.parse(ports.snapshot.manifest), inputFingerprint: ports.snapshot.inputFingerprint };
  const identity = sha256(stableJson(initial));
  const requireCurrent = async () => {
    if (ports.root.aborted) throw new Error("材料处理已经停止");
    if (sha256(stableJson(await ports.current())) !== identity) throw new Error("处理前材料版本已变化");
  };
  return Object.freeze({
    sourceIds: Object.freeze([...new Set(initial.manifest.materials.map((m) => m.source_id))].sort()),
    inputFingerprint: identity,
    async authorize(target: PermitTarget) {
      if (!target.modelKey || !/^[a-f0-9]{64}$/u.test(target.configurationHash)) throw new Error("接入的实际配置未确认");
      await requireCurrent();
      const versions = ports.permissionVersions ?? (await sourcePermissionVersions(initial.manifest));
      const afterResponse = async () => {
        await requireCurrent();
        const reason = await refusal(initial.manifest, versions);
        if (reason) throw new Error(`材料许可未通过：${reason}`);
        if (ports.root.aborted) throw new Error("材料处理已经停止");
      };
      const beforeRequest = async () => {
        if (ports.stopBeforeSend?.aborted) throw new Error("worker stopping before model send");
        await afterResponse();
      };
      await beforeRequest();
      return { inputFingerprint: sha256(stableJson([identity, target.modelKey, target.configurationHash])), beforeRequest, afterResponse };
    },
  });
}
