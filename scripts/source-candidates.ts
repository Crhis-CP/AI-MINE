// Candidate news sources for the source pipeline (docs/04-architecture/source-pipeline.md §3). Run on the server:
//   node scripts/source-candidates.ts import AR.json            dry run: what would be added or changed
//   node scripts/source-candidates.ts import AR.json --apply    write the candidates (worker probes them every 10 minutes)
//   node scripts/source-candidates.ts import AR.json --apply --retire-missing
//   node scripts/source-candidates.ts report                    counts by country, state and reason
// The candidate files stay out of the repository (DEC-79); only their format and checks are kept here.
import { readFileSync } from "node:fs";
import { initializeDb, closeDb } from "@amp/backend/db";
import { importCandidates, sourcePipelineReport } from "../modules/site-admin/backend/source-pipeline/run.ts";
import type { CandidateFile } from "@amp/industry/source-candidates";

if (import.meta.main) {
  const [command, file, ...flags] = process.argv.slice(2);
  const known = new Set(["--apply", "--retire-missing"]);
  if (!(command === "report" || (command === "import" && file && !file.startsWith("--"))) || flags.some((flag) => !known.has(flag)))
    throw new Error("Usage: source-candidates.ts import <file.json> [--apply] [--retire-missing] | report");
  await initializeDb("worker");
  try {
    const result =
      command === "report"
        ? await sourcePipelineReport()
        : await importCandidates(JSON.parse(readFileSync(file!, "utf8")) as CandidateFile, {
            apply: flags.includes("--apply"),
            retireMissing: flags.includes("--retire-missing"),
          });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await closeDb();
  }
}
