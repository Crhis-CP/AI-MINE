// The /api/v3 answers a page reads for itself and checks, as one module to load with the first of them (TASK-1043). A
// module loaded on demand keeps all it exports: asked for whole, the contract brings the table of API routes along
// (apps/web/tests/page-budget.test.ts).
export {
  V3Feed,
  V3GroupReports,
  V3Milestones,
  V3NewsMap,
  V3Stories,
  V3StoryDevelopments,
  V3StoryFollowups,
  V3Timeline,
} from "@amp/contracts/http/v3";
export { V3LawDocuments, V3LawProgress } from "@amp/contracts/http/laws";
