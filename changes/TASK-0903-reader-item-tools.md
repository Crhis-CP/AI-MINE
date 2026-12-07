---
type: 优化
audience: 运营
title: 新版文章页补上分享和目录
highlights:
  - 新版文章页有了分享菜单和分享图片、长文目录（跟随阅读位置）、宋体切换，手机上有底部阅读工具栏和“更多操作”。
  - 英文界面里相关法规的国家和省份名都显示英文。
  - 新旧页面的这些按钮和弹层文字逐字一致。
reader_unchanged:
  paths:
    - apps/web/reader/item/tools.tsx
    - apps/web/reader/item/words.ts
    - apps/web/reader/routes/item.tsx
  reason: 只改新版读者页面。新版页面清单（apps/web/reader-impl.ts 的 NEW_READER_PAGES）仍为空，生产不设 READER_IMPL，每个地址仍由现在的页面回答。apps/web/tsconfig.json 的改动只影响类型检查。
---

文章页到此功能齐全，下一步另开卡把它加入新版页面清单，由 Codex 上线时切换。
