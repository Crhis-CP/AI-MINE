// The reader's pages. Each is declared once and also answers under /en (one optional static segment, `en?/<path>`), so
// Chinese and English addresses stay exactly as they are. Every page also needs a pattern in
// modules/site-admin/backend/visit-rules.ts, or its page views are dropped: tests/visit-rules.test.ts reads this file.
import { layout, type RouteConfig, route } from "@react-router/dev/routes";

// The layout id stays "public-layout": scripts/verify/web-split.ts recognises a public build by it.
export default [
  layout("routes/layout.tsx", { id: "public-layout" }, [
    route("en?", "routes/home.tsx"),
    route("en?/all", "routes/all.tsx"),
    // One module, two addresses: the Chinese reading and the original (TASK-0901).
    route("en?/items/:id", "routes/item.tsx", { id: "item" }),
    route("en?/items/:id/original", "routes/item.tsx", { id: "item-original" }),
    // 一件事 (TASK-1043): what changed, how it got here, what comes next, and what it rests on.
    route("en?/story/:id", "routes/story.tsx"),
    // 法律法规 (TASK-1071): what is new in the laws.
    route("en?/policies", "routes/laws.tsx"),
    // The rules as they stand, and every document; both before :id, which would take their names for a document's.
    route("en?/policies/rules", "routes/rules.tsx"),
    route("en?/policies/all", "routes/documents.tsx"),
    // 一套规定 (TASK-1071): every rule as it stands, and on any day it changed.
    route("en?/policies/rules/:id", "routes/rule-set.tsx"),
    // 一份法律法规文件 (TASK-1071): what it changed, who must do what, the rules it belongs to.
    route("en?/policies/:id", "routes/law.tsx"),
    // 金属价格 (TASK-0941), the metals module's page rewritten here.
    route("en?/metals", "routes/metals.tsx"),
    // Agent 接入 (TASK-1011): pick what to follow, copy one sentence for your own AI.
    route("en?/agent", "routes/agent.tsx"),
    // 关于 (TASK-0943): the figures, the flow, the last 24 hours, the latest picks and who is followed.
    route("en?/about", "routes/about.tsx"),
    // 收藏 (TASK-0944): everything saved on this device, and its backup.
    route("en?/starred", "routes/starred.tsx"),
    // 分类 (TASK-0945): countries as ranked bars, metals as element tiles, companies as a name list.
    route("en?/topics", "routes/topics.tsx"),
    // The lists of one country and one topic, the hot list and the reports.
    route("en?/country/:code", "routes/country.tsx"),
    route("en?/topics/:slug", "routes/topic.tsx", { id: "topic" }),
    route("en?/topics/:slug/page/:page", "routes/topic.tsx", { id: "topic-page" }),
    route("en?/hot", "routes/hot.tsx"),
    route("en?/daily", "routes/report-latest.tsx", { id: "daily-latest" }),
    route("en?/daily/archive", "routes/daily-archive.tsx"),
    route("en?/daily/:key", "routes/report-detail.tsx", { id: "daily-detail" }),
    route("en?/weekly", "routes/report-latest.tsx", { id: "weekly-latest" }),
    route("en?/weekly/:key", "routes/report-detail.tsx", { id: "weekly-detail" }),
    route("en?/monthly", "routes/report-latest.tsx", { id: "monthly-latest" }),
    route("en?/monthly/:key", "routes/report-detail.tsx", { id: "monthly-detail" }),
    // The laws' reports, a document's history of versions and a chain of related documents.
    route("en?/policies/reports", "routes/policy-reports.tsx"),
    route("en?/policies/reports/:id", "routes/policy-report.tsx"),
    route("en?/policies/:id/history", "routes/policy-history.tsx"),
    route("en?/policy-threads/:id", "routes/policy-thread.tsx"),
    route("en?/terms", "routes/terms.tsx"),
    route("en?/privacy", "routes/privacy.tsx"),
    route("en?/changelog", "routes/changelog.tsx"),
    route("en?/feedback", "routes/feedback.tsx"),
    route("en?/more", "routes/more.tsx"),
    route("*", "routes/not-found.tsx"),
  ]),
] satisfies RouteConfig;
