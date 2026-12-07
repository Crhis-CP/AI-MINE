---
type: 优化
audience: 运营
title: 新版文章详情页写好了主体和正文（还没上线）
highlights:
  - 新版读者页面有了文章详情页的主体：标题、导读、推荐理由、评分、来源与时间、标签、正文、中文/原文切换、版权与翻译说明、公司资料和相关法规。
  - 正文仍由读者的浏览器在打开页面后读取，搜索引擎只看到标题和导读，与现在相同。
  - 五类文章、中英文、电脑和手机宽度下，新旧页面的文字逐字一致。
reader_unchanged:
  paths:
    - apps/web/reader-impl.ts
    - apps/web/reader/item/ArticleBody.tsx
    - apps/web/reader/item/body.ts
    - apps/web/reader/item/parts.tsx
    - apps/web/reader/item/reading.ts
    - apps/web/reader/item/words.ts
    - apps/web/reader/lib/meta.ts
    - apps/web/reader/routes.ts
    - apps/web/reader/routes/item.tsx
    - apps/web/reader/shell/icons.tsx
  reason: 只改新版读者页面。新版页面清单（apps/web/reader-impl.ts 的 NEW_READER_PAGES）仍为空，生产不设 READER_IMPL，每个地址仍由现在的页面回答；reader-impl.ts 只让文章页的“原文”地址与文章页同批切换，清单为空时不起作用。
---

文章页旁的其他来源、事件后续、原帖部分（TASK-0902）和分享、目录、工具栏（TASK-0903）写完后，再把文章页加入清单上线。
