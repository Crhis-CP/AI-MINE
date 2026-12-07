---
type: 优化
audience: 运营
title: 首页和全部动态切到新版读者页面
highlights:
  - 首页（精选）和全部动态改由新版读者页面显示，内容、版式和操作与原来相同。
  - 手机上的搜索浮层也换成新版，最近搜索、主题与热议照旧。
  - 有问题时改一个设置即可整体退回旧版，不需要重新发布。
reader_unchanged:
  paths:
    - apps/web/reader-impl.ts
    - apps/web/reader/feed/filters.tsx
    - apps/web/reader/feed/words.ts
    - apps/web/reader/routes/all.tsx
    - apps/web/reader/routes/layout.tsx
    - apps/web/reader/search/overlay.tsx
    - apps/web/reader/search/panel.tsx
  reason: 首页和全部动态换成新版实现，读者看到的文字、版式和操作与旧页逐字一致（TASK-0906、TASK-0907 的新旧对照测试，中英文、电脑与手机）；手机搜索浮层照旧版重写，由现有网页测试在新页上核对。
---

首页、全部动态之后，其余读者页面按同样办法逐页切换。
