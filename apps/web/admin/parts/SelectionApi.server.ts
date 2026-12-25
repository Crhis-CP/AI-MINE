import { schemas as privateSchemas } from "@amp/contracts/http/private";
import { adminGet } from "../lib/admin.server.ts";
export async function readSelectionTool(request: Request) {
  return privateSchemas.SelectionToolState.parse(await adminGet(request, "/api/admin/selectbench/control"));
}
export async function readSelectionStandards(request: Request) {
  return privateSchemas.SelectionStandards.parse(await adminGet(request, "/api/admin/selectbench/standards"));
}
export async function readSelectionSamples(request: Request) {
  const asked = new URL(request.url).searchParams,
    query = new URLSearchParams({ page: String(Math.max(1, Number(asked.get("page") ?? 1))) }),
    datasetId = asked.get("datasetId");
  if (datasetId) query.set("datasetId", datasetId);
  return privateSchemas.SelectionSamples.parse(await adminGet(request, `/api/admin/selectbench/samples?${query}`));
}
export async function readPrefilterAudit(request: Request) {
  return privateSchemas.PrefilterAuditView.parse(await adminGet(request, "/api/admin/selectbench/prefilter-audit"));
}
export async function readSelectionEvidence(request: Request, id: string) {
  return privateSchemas.SelectionRunEvidence.parse(await adminGet(request, `/api/admin/selectbench/${encodeURIComponent(id)}/evidence`));
}
