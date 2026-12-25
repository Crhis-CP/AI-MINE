/**
 * 法律法规各页的演示读取：真实底账（都是官方公开文件），加上演示文书，不接数据库。
 * “今天”固定在底账最近一次查新那天，截图和测试每次一样；页面上的倒数只认接口给的 as_of。
 */
import { LawChangesQuery, LawDatesQuery, LawDocumentsQuery, LawProgressQuery, LawRuleSetQuery, LawRuleSetsQuery } from "@amp/contracts/http/laws";
import type { z } from "zod";
import { aroundOf, combine, lawAnswer, reconcile, type Library } from "../modules/policy/backend/laws/combine.ts";
import { policyBrief, policyEntry } from "../modules/policy/backend/laws/from-policy.ts";
import { registerBrief } from "../modules/policy/backend/laws/from-register.ts";
import { progressView } from "../modules/policy/backend/laws/progress.ts";
import { LAW_REGISTER } from "../modules/policy/backend/laws/register.ts";
import { changesView, datesView, documentsView, ruleSetsView, ruleSetView } from "../modules/policy/backend/laws/views.ts";
import { demoReviewPolicy } from "./demo-policy.ts";
import { demoPolicies } from "./demo-reader.ts";

const NOW = new Date("2026-12-23T02:00:00.000Z");
const TODAY = "2026-12-23";
const policies = new Map(demoPolicies({ page_size: 50 }).items.map((card) => [card.id, { card, detail: demoReviewPolicy(card.id) }]));
const library: Library = {
  entries: [...policies.values()].map(({ card, detail }) => policyEntry(card, detail, "es", TODAY)),
  withdrawn: [],
};
const laws = combine(reconcile(LAW_REGISTER, library), library, new Set(), TODAY);
const answer = <T extends object>(body: T | null) => body && lawAnswer(laws, NOW, body);

/** 不带编号的五个地址：参数契约和回答。 */
export const DEMO_LAWS = {
  "/api/v3/policies/changes": { query: LawChangesQuery, answer: (q: z.output<typeof LawChangesQuery>) => answer(changesView(laws.reading, q)) },
  "/api/v3/policies/dates": { query: LawDatesQuery, answer: (q: z.output<typeof LawDatesQuery>) => answer(datesView(laws.reading, q)) },
  "/api/v3/policies/rule-sets": { query: LawRuleSetsQuery, answer: (q: z.output<typeof LawRuleSetsQuery>) => answer(ruleSetsView(laws.reading, q)) },
  "/api/v3/policies/documents": { query: LawDocumentsQuery, answer: (q: z.output<typeof LawDocumentsQuery>) => answer(documentsView(laws.reading, q)) },
  "/api/v3/policies/progress": { query: LawProgressQuery, answer: (q: z.output<typeof LawProgressQuery>) => answer(progressView(laws, q.ids.split(","))) },
};
/** 没有这套规定是 null。 */
export function demoLawRuleSet(id: string, params: URLSearchParams) {
  const q = LawRuleSetQuery.safeParse(Object.fromEntries(params));
  return q.success ? answer(ruleSetView(laws.reading, id, q.data.on)) : null;
}
/** 没有这份文件是 null。只为看全文做的几份（demo-policy.ts）不进单子，按编号打得开。 */
export function demoLawBrief(id: string) {
  const entry = laws.byId.get(id);
  const { index, today } = laws.reading;
  const document = entry && index.documents.get(entry.listed.id);
  if (document) return answer(registerBrief(document, entry, index, today, aroundOf(laws, entry)));
  const detail = policies.get(id)?.detail ?? demoReviewPolicy(id);
  if (!detail) return null;
  const language = detail.expressions.find(({ kind }) => kind === "original")?.language ?? "und";
  return answer(policyBrief(detail, entry ?? policyEntry(detail, detail, language, today), today, entry && aroundOf(laws, entry)));
}
