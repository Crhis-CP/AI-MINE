---
type: 优化
audience: 运营
title: 读者页面可以一页一页换成新版
highlights:
  - 新版读者页面改为一页一页上线：代码里列出的页面由新版提供，其余仍是现在的页面；目前一页都没有列出。
  - 两套页面之间的站内跳转整页加载，不会把一套页面的数据读进另一套页面。
  - 部署配置写 READER_IMPL=old 时所有页面立即回到现在的版本，不用发布。
reader_unchanged:
  paths:
    - apps/web/app/routes/public-layout.tsx
    - apps/web/reader/routes/layout.tsx
    - apps/web/reader-impl.ts
  reason: 新版页面清单为空，生产不设 READER_IMPL 时每个地址仍由现在的页面回答，站内跳转判断永远是“不离开”，读者看到的页面、跳转和缓存与原来相同。只有预览槽（READER_IMPL=new）里离开新版首页的跳转改为整页加载。
---

切换口本身不换任何页面。第一页（文章详情）由单独的任务卡在新版写好后加入清单，随那一次发布生效。
