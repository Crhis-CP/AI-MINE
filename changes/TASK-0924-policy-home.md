---
type: 更新
audience: 运营
title: 新版法规首页（未切换）
highlights:
  - 新版法规页第一屏是“本周重要法规”：本周公布或本周首次收录的文书按 AI 判断的重要程度排，每条中文标题加一句话；往下按国家、按主题、最近公开；带筛选条件时是筛选列表。法规列表接口加 week 筛选与 order=importance 排序（只增）。
reader_unchanged:
  paths:
    - apps/web/reader-impl.ts
    - apps/web/reader/policies/ui.tsx
    - apps/web/reader/policies/words.ts
    - apps/web/reader/routes.ts
    - apps/web/reader/routes/policies.tsx
  reason: 新版法规页只在 READER_IMPL=new 下可见；READER_PAGES 只新增 policies 的地址规则，NEW_READER_PAGES 不变，默认读者仍看旧页，切换在 TASK-0926。
---

新页在 READER_IMPL=new 下可看，默认仍是旧页，TASK-0926 切换时写进读者更新日志。
