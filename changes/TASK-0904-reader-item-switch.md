---
type: 优化
audience: 运营
title: 文章页切到新版读者页面
highlights:
  - 文章详情页改由新版读者页面显示，内容、版式和操作与原来相同。
  - 从列表点进文章、再返回列表时，筛选、页码和位置照旧保留；已读和收藏在两版之间同步。
  - 有问题时改一个设置即可整体退回旧版，不需要重新发布。
reader_unchanged:
  paths:
    - apps/web/reader-impl.ts
    - apps/web/reader/routes/item.tsx
    - apps/web/reader/item/related.tsx
    - apps/web/app/lib/local-state.ts
  reason: 文章页换成新版实现，读者看到的文字、版式和操作与旧页逐字一致（TASK-0901～0903 的新旧对照测试，中英文、电脑与手机）；返回列表、已读、收藏、撤稿重查的行为由现有网页测试在新页上核对。local-state 只在页面从往返缓存恢复时重读本地记录。
---

文章页之后，下一张列表页按同样办法逐页切换。
