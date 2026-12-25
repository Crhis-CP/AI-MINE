/**
 * Re-gate what is already public (TASK-0576, Owner 2026-11-07 “同意”): the same instrument gate the publisher applies,
 * run over every document's newest edition. A dry run (the default) only counts; --apply hides failing documents through
 * automatic_excluded with the gate's reason (reversible, never deletes an edition); --restore lifts exactly the holds the
 * gate set. Manual withdrawals and verified model exclusions are never touched. No model, no network.
 */
import { isDeepStrictEqual } from "node:util";
import { sql } from "@amp/backend/db";
import { classifyInstrument, INSTRUMENT_GATE_REASON_ZH, type InstrumentGateResult } from "../core/instrument-gate.ts";
import { readCachedPolicyText } from "../core/provision-store.ts";
import { archivedPolicyDocument } from "../core/metadata.ts";
import { currentPolicyHeads } from "../core/public-state.ts";
import { lookAgain } from "../domain/automation.ts";
import { applyInstrumentGate } from "./policies-publish.ts";
import { audit } from "@amp/backend/admin/auth";
import { gateWithTriage, listTriagedRevisions, readLatestPolicyTriage, triageWantsComplete } from "../core/triage-answer.ts";
import { policyTriageEnforced } from "../pilot.ts";

const ACTOR = "system:policy-regate";
type Row = {
  policy_id: string;
  source_id: string;
  source_language: string;
  native_expression_id: string;
  native_revision_id: string;
  card: { original_title: string; instrument_number: string | null; authority: { name: string } } | null;
  withdrawn: boolean;
  automatic_excluded: boolean;
  instrument_gate_hold: unknown;
};
export type RegateSample = { policyId: string; sourceId: string; title: string; kind: string; reason: string; detail: string };
export type RegateReport = {
  mode: "dry-run" | "apply" | "restore";
  documents: number;
  passing: number;
  failing: number;
  /** Failing documents that are (or would be) newly hidden, and gate holds that are (or would be) lifted. */
  hide: number;
  release: number;
  skipped: { withdrawn: number; modelExcluded: number; triageHold: number; newerText: number };
  bySource: Record<string, number>;
  byKind: Record<string, number>;
  byReason: Record<string, number>;
  samples: RegateSample[];
};

const triageHold = (hold: unknown) =>
  !!hold &&
  typeof hold === "object" &&
  typeof (hold as { recipe?: unknown }).recipe === "string" &&
  (hold as { recipe: string }).recipe.includes("+policy-triage-");
const bump = (map: Record<string, number>, key: string) => {
  map[key] = (map[key] ?? 0) + 1;
};

/** The gate's answer for one stored document (newest edition, the issuing body and kind its page prints, cached text). */
export async function gateStoredDocument(row: Pick<Row, "card" | "source_language" | "native_revision_id">) {
  const document = await archivedPolicyDocument(row.native_revision_id);
  return classifyInstrument({
    title: row.card?.original_title ?? "",
    number: row.card?.instrument_number ?? null,
    // The card has the body's name in Chinese; the gate knows it by its own.
    issuer: document?.issuer ?? row.card?.authority.name ?? null,
    text: await readCachedPolicyText(row.native_revision_id),
    documentType: document?.instrumentType ?? null,
    language: row.source_language,
    jurisdiction: document?.jurisdiction ?? null,
  });
}

export async function regatePolicyDocuments(options: { mode: "dry-run" | "apply" | "restore" }): Promise<RegateReport> {
  const rows = await sql<Row[]>`
    SELECT DISTINCT ON (e.policy_id) e.policy_id,e.source_id,e.source_language,e.native_expression_id,e.native_revision_id,
      coalesce(e.basic_card,e.complete_card) AS card,
      d.withdrawn,d.automatic_excluded,d.instrument_gate_hold
    FROM publication.policy_editions e JOIN publication.policy_documents d ON d.id=e.policy_id
    ORDER BY e.policy_id,e.released_at DESC,e.id DESC`;
  const heads = await currentPolicyHeads(rows.flatMap((row) => (row.instrument_gate_hold ? [row.native_expression_id] : [])));
  /** Held for a text of which there is no edition: the publisher has to judge it, after another look at the page. */
  const newer: string[] = [];
  const report: RegateReport = {
    mode: options.mode,
    documents: rows.length,
    passing: 0,
    failing: 0,
    hide: 0,
    release: 0,
    skipped: { withdrawn: 0, modelExcluded: 0, triageHold: 0, newerText: 0 },
    bySource: {},
    byKind: {},
    byReason: {},
    samples: [],
  };
  for (const row of rows) {
    if (options.mode === "restore") {
      if (!row.instrument_gate_hold) continue;
      report.release++;
      await sql.begin(async (tx) => {
        const [doc] = await tx`SELECT instrument_gate_hold FROM publication.policy_documents WHERE id=${row.policy_id} FOR UPDATE`;
        if (!doc?.instrument_gate_hold) return;
        await tx`UPDATE publication.policy_documents SET automatic_excluded=false,instrument_gate_hold=NULL,updated_at=now() WHERE id=${row.policy_id}`;
        await audit(
          ACTOR,
          "policy.instrument_gate.restore",
          `policy:${row.policy_id}`,
          "撤销法规清理：恢复程序判定隐藏的条目",
          doc.instrument_gate_hold,
          null,
          undefined,
          tx,
        );
      });
      continue;
    }
    if (row.withdrawn) {
      report.skipped.withdrawn++;
      continue;
    }
    // A hold may be for a newer text than that of the newest edition, which is all that is read here: the 法规初筛 may
    // have set it for one, and so may the gate where the archive has one by now. Only the publisher, which reads the
    // current text, or --restore lifts it, never a re-gate of the older edition.
    if (triageHold(row.instrument_gate_hold)) {
      report.skipped.triageHold++;
      continue;
    }
    if (row.instrument_gate_hold && heads.get(row.native_expression_id) !== row.native_revision_id) {
      report.skipped.newerText++;
      newer.push(row.policy_id);
      continue;
    }
    // Once the 法规初筛 is enforced the publisher reads its answer; the re-gate must agree, or --apply would undo it.
    const keyword = await gateStoredDocument(row);
    const gate: InstrumentGateResult = policyTriageEnforced() ? gateWithTriage(keyword, await readLatestPolicyTriage(row.native_revision_id)) : keyword;
    if (gate.publishable) {
      report.passing++;
      if (row.instrument_gate_hold) report.release++;
    } else {
      report.failing++;
      bump(report.bySource, row.source_id);
      bump(report.byKind, gate.kind);
      bump(report.byReason, `${gate.reason}（${INSTRUMENT_GATE_REASON_ZH[gate.reason]}）`);
      if (report.samples.length < 10)
        report.samples.push({
          policyId: row.policy_id,
          sourceId: row.source_id,
          title: row.card?.original_title ?? "",
          kind: gate.kind,
          reason: gate.reason,
          detail: gate.detail,
        });
      if (row.automatic_excluded && !row.instrument_gate_hold) report.skipped.modelExcluded++;
      else if (!row.instrument_gate_hold) report.hide++;
    }
    if (options.mode === "apply")
      await sql.begin(async (tx) => {
        const [doc] = await tx<{ withdrawn: boolean; automatic_excluded: boolean; instrument_gate_hold: unknown }[]>`
          SELECT withdrawn,automatic_excluded,instrument_gate_hold FROM publication.policy_documents WHERE id=${row.policy_id} FOR UPDATE`;
        // One that has been held or let go meanwhile was judged by the publisher.
        if (!doc || doc.withdrawn || !isDeepStrictEqual(doc.instrument_gate_hold, row.instrument_gate_hold)) return;
        await applyInstrumentGate(tx, row.policy_id, doc, gate, ACTOR);
      });
  }
  if (options.mode === "apply" && newer.length) {
    const pages = await sql<
      { material: string }[]
    >`SELECT internal_id AS material FROM publication.policy_ids WHERE kind='material' AND public_id=ANY(${newer}::text[])`;
    await lookAgain(pages.map(({ material }) => material));
  }
  return report;
}

export type TriageShadowSample = {
  policyId: string | null;
  sourceId: string;
  title: string;
  titleZh: string | null;
  verdict: string;
  importance: number | null;
  keyword: string;
  reason: string;
};
export type TriageShadowReport = {
  /** Current revisions with a stored answer, and revisions still waiting in the triage stage. */
  triaged: number;
  waiting: number;
  byVerdict: Record<string, number>;
  byImportance: Record<string, number>;
  /** Public now (not withdrawn, not excluded) and passing the keyword gate, hidden once POLICY_TRIAGE_ENFORCE is on. */
  wouldHide: number;
  /** Refused now by the keyword gate's “与矿业无关” (public or never published), released once enforced. */
  wouldRelease: number;
  /** Answers that send a revision to the complete interpretation (mining instrument of importance ≥3, or uncertain). */
  complete: number;
  samples: { hide: TriageShadowSample[]; release: TriageShadowSample[]; important: TriageShadowSample[] };
};

/**
 * The 法规初筛 shadow report (TASK-0921): what POLICY_TRIAGE_ENFORCE would change. Driven by the current workflow
 * revisions that have a stored answer, so never-published documents the keyword gate refused are counted too.
 * Read-only: no model, no write. Withdrawn documents are left out.
 */
export async function triageShadowReport(options: { samples?: number } = {}): Promise<TriageShadowReport> {
  const limit = options.samples ?? 50;
  const { revisions, waiting } = await listTriagedRevisions();
  const report: TriageShadowReport = {
    triaged: 0,
    waiting,
    byVerdict: {},
    byImportance: {},
    wouldHide: 0,
    wouldRelease: 0,
    complete: 0,
    samples: { hide: [], release: [], important: [] },
  };
  for (const item of revisions) {
    const [doc] = await sql<{ id: string; withdrawn: boolean; automatic_excluded: boolean }[]>`
      SELECT d.id,d.withdrawn,d.automatic_excluded FROM publication.policy_documents d
      WHERE d.id IN (SELECT policy_id FROM publication.policy_editions WHERE native_expression_id=${item.expressionId}
        UNION SELECT public_id FROM publication.policy_ids WHERE kind='material' AND internal_id=${item.materialId})
      LIMIT 1`;
    if (doc?.withdrawn) continue;
    const { keyword, triage } = item;
    report.triaged++;
    bump(report.byVerdict, triage.verdict);
    if (triage.importance) bump(report.byImportance, String(triage.importance));
    const enforced = gateWithTriage(keyword, triage);
    const sample: TriageShadowSample = {
      policyId: doc?.id ?? null,
      sourceId: item.sourceId,
      title: item.title,
      titleZh: triage.title_zh,
      verdict: triage.verdict,
      importance: triage.importance,
      keyword: `${keyword.reason}（${INSTRUMENT_GATE_REASON_ZH[keyword.reason]}）`,
      reason: triage.reason_zh,
    };
    const publicNow = !!doc && !doc.automatic_excluded && keyword.publishable;
    if (publicNow && !enforced.publishable) {
      report.wouldHide++;
      if (report.samples.hide.length < limit) report.samples.hide.push(sample);
    }
    if (!keyword.publishable && enforced.publishable) {
      report.wouldRelease++;
      if (report.samples.release.length < limit) report.samples.release.push(sample);
    }
    if (enforced.publishable && triageWantsComplete(triage)) report.complete++;
    if ((triage.importance ?? 0) >= 4 && report.samples.important.length < limit) report.samples.important.push(sample);
  }
  return report;
}
