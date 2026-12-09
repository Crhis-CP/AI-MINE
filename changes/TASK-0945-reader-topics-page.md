---
type: 优化
audience: 运营
title: 新版分类页写好了
highlights:
  - 新版分类页把国家、金属、矿企放在同一页：国家按热度排行并画出长短，金属做成带元素符号的格子，矿企是一张名单。
  - 标题旁加了一个查找框，输入名字、英文名或金属符号就能在三类里一起找，只剩一个时按回车直接进入。
  - 英文界面下国家、金属和矿企显示英文名；接口读不到时页面照常打开并可以重试。
reader_unchanged:
  paths:
    - apps/web/reader-impl.ts
    - apps/web/reader/routes.ts
    - apps/web/reader/routes/topics.tsx
    - apps/web/reader/styles/motion.css
    - apps/web/reader/topics/directory.ts
    - apps/web/reader/topics/names.ts
    - apps/web/reader/topics/words.ts
  reason: 分类页只登记进可切换页面清单（apps/web/reader-impl.ts 的 READER_PAGES），没有加入 NEW_READER_PAGES，/topics 仍由现在的页面回答。样式文件只新增一个动效类名，已上线的新版页面没有用到。接口没有改动。
---

下一步先改导航（这一页在导航里改叫“分类”），再单独一张卡把 /topics 加入新版页面清单上线，并给 Owner 看预览。
