import { identitySql as sql } from "@amp/backend/db";
import { audit } from "@amp/backend/identity/audit";
import { actorOf, type AdminPrincipal, requireOwner } from "@amp/backend/identity/access";
import { sourceTargetExportData } from "./coverage.ts";

export async function exportSourceTargets(principal: AdminPrincipal) {
  return sql.begin(async (db) => {
    await requireOwner(principal, db);
    const data = await sourceTargetExportData();
    await audit(actorOf(principal), "source_targets.export", "source-targets", null, null, { asOf: data.asOf, total: data.total }, undefined, db);
    return data;
  });
}
