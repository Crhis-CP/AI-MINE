// Re-gate the policy documents already public (TASK-0576): the same deterministic instrument gate the publisher now
// applies. No model, no network, never deletes. Run in the worker environment after the deploy that adds the gate:
//   node scripts/policy-regate.ts            dry run (default): counts by source, kind and reason, and 10 samples
//   node scripts/policy-regate.ts --apply    hide failing documents (reversible) and lift gate holds that now pass
//   node scripts/policy-regate.ts --restore  undo: lift every hold the gate set (manual withdrawals and model exclusions stay)
//   node scripts/policy-regate.ts --triage-shadow   法规初筛影子报告 (TASK-0921): what POLICY_TRIAGE_ENFORCE would hide and
//                                            release, with samples. Read-only.
import { closeDb, initializeDb } from "@amp/backend/db";
import { regatePolicyDocuments, triageShadowReport } from "../modules/policy/backend/publication/policy-regate.ts";

const args = process.argv.slice(2);
const unknown = args.filter((arg) => !["--apply", "--restore", "--dry-run", "--triage-shadow"].includes(arg));
if (unknown.length || args.length > 1) {
  console.error("用法：node scripts/policy-regate.ts [--dry-run | --apply | --restore | --triage-shadow]");
  process.exit(2);
}
const shadow = args.includes("--triage-shadow");
const mode = args.includes("--apply") ? "apply" : args.includes("--restore") ? "restore" : "dry-run";

if (import.meta.main) {
  await initializeDb("worker");
  try {
    if (shadow) {
      console.log(JSON.stringify(await triageShadowReport(), null, 2));
      console.log("初筛影子报告：只读，未改动任何条目。抽查样例后再决定是否设 POLICY_TRIAGE_ENFORCE=true。");
    } else {
      const report = await regatePolicyDocuments({ mode });
      console.log(JSON.stringify(report, null, 2));
      if (mode === "dry-run") console.log("试算完成，未改动任何条目；确认后加 --apply 执行（可用 --restore 撤销）。");
    }
  } finally {
    await closeDb();
  }
}
