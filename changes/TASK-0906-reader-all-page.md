---
type: 优化
audience: 运营
title: 新版“全部动态”页写好了
highlights:
  - 新版“全部动态”有了和现在一样的卡片、按天分组、翻页、分类与国家筛选、来源矿种日期筛选、搜索和热点榜。
  - 列表改从新版公开接口读取，将来 App 和其他 agent 用的是同一套接口。
  - 八种列表（首页、第二页、分类、标签、搜索、全文相关、只看精选、无结果），中英文、电脑和手机宽度下，新旧页面的文字逐字一致。
reader_unchanged:
  paths:
    - apps/web/reader/feed/card.tsx
    - apps/web/reader/feed/days.tsx
    - apps/web/reader/feed/filters.tsx
    - apps/web/reader/feed/groups.tsx
    - apps/web/reader/feed/hot.tsx
    - apps/web/reader/feed/ui.tsx
    - apps/web/reader/feed/words.ts
    - apps/web/reader/item/parts.tsx
    - apps/web/reader/item/post.tsx
    - apps/web/reader/lib/api.server.ts
    - apps/web/reader/lib/restore.ts
    - apps/web/reader/lib/session-cache.ts
    - apps/web/reader/root.tsx
    - apps/web/reader/routes.ts
    - apps/web/reader/routes/all.tsx
    - apps/web/reader/shell/ContentGuard.tsx
    - apps/web/reader/shell/icons.tsx
  reason: 新版全部动态还没有加入新版页面清单（apps/web/reader-impl.ts 的 NEW_READER_PAGES 仍只有文章页），/all 仍由现在的页面回答。已切换的新版文章页只多了列表用的可选参数和图标，画面不变（apps/web/tests/reader-item.test.ts 逐字对照通过）。
---

新版首页写好后，再把全部动态和首页加入清单上线（TASK-0908）。
