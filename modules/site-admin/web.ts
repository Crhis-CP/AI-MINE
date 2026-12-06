import { defineWebModule } from "@amp/web/modules";
export default defineWebModule({
  name: "site-admin",
  admin: {
    content: [{ to: "/admin/sources/targets", label: "原表对账" }],
    groups: [
      // 运维总览 (TASK-0775): the first thing to look at, above everything else.
      { group: "运维", items: [{ to: "/admin/overview", label: "总览", end: true }] },
      {
        group: "站点管理",
        items: [
          { to: "/admin/visits", label: "访问概况", end: true },
          { to: "/admin/site", label: "网站资料", owner: true },
          { to: "/admin/accounts", label: "账号", owner: true, end: true },
        ],
      },
    ],
    account: { to: "/admin/account", label: "我的账号", end: true },
  },
});
