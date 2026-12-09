---
type: 优化
audience: 运营
title: 新版收藏页写好了
highlights:
  - 新版收藏页把资讯、事件、法规合成一张清单，按“今天、本周、更早”排；收藏了不止一类时可以按类型看。
  - 点书签取消收藏后，这一行会留在原地变淡，再点一下就放回去，点错不再找不回来。
  - 导入和导出合成一个“备份与迁移”，旁边写明已收藏多少条、存在这台设备上；已下架和暂时读不到的收藏分别合计，可以一并移除或重试。
reader_unchanged:
  paths:
    - apps/web/reader-impl.ts
    - apps/web/reader/routes.ts
    - apps/web/reader/routes/starred.tsx
    - apps/web/reader/saved/list.ts
    - apps/web/reader/saved/reads.ts
    - apps/web/reader/saved/words.ts
    - apps/web/reader/styles/motion.css
  reason: 收藏页只登记进可切换页面清单（apps/web/reader-impl.ts 的 READER_PAGES），没有加入 NEW_READER_PAGES，/starred 仍由现在的页面回答。样式文件只新增一个动效类名，已上线的新版页面没有用到。浏览器里保存收藏的方式没有改动，新旧两个页面读写同一份数据。
---

下一步单独一张卡把 /starred 加入新版页面清单上线，并给 Owner 看预览。
