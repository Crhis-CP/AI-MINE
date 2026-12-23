import { defineWebModule } from "@amp/web/modules";
import { IconScales } from "@amp/web/extension";
// 法律法规 stands right after 资讯, in the header and in the phone tab bar (TASK-0946).
const entry = { to: "/policies", label: "法律法规", icon: IconScales, sidebarAfter: "/", activePaths: ["/policies", "/policy-threads"] };
export default defineWebModule({
  name: "policy",
  navigation: [entry],
  tabs: [entry],
  admin: { content: [{ to: "/admin/policies", label: "法规文书", end: true }] },
  starred: () => import("./web/features/PolicySaved.tsx").then((module) => ({ default: module.PolicySavedList })),
});
