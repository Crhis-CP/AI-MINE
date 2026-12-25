import { identitySql as sql } from "../db.ts";
import { audit } from "../identity/audit.ts";
import { actorOf, type AdminPrincipal, requireOwner } from "../identity/access.ts";
import { sourceTargetExportData } from "../sources/coverage-matrix.ts";

export async function exportSourceTargets(principal: AdminPrincipal) {
  return sql.begin(async (db) => {
    await requireOwner(principal, db);
    const data = await sourceTargetExportData();
    await audit(actorOf(principal), "source_targets.export", "source-targets", null, null, { asOf: data.asOf, total: data.total }, undefined, db);
    return data;
  });
}
