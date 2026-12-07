---
type: 优化
audience: 运营
title: 新版文章页补上其他来源和事件进展
highlights:
  - 新版文章页有了“同一报道的其他来源”“事件进展”和社交帖的作者、引用帖、图片视频。
  - 这些列表改从新版公开接口读取，将来 App 和其他 agent 用的是同一套接口。
  - 六类文章、中英文、电脑和手机宽度下，新旧页面的文字逐字一致。
reader_unchanged:
  paths:
    - apps/web/reader/item/ArticleBody.tsx
    - apps/web/reader/item/body.ts
    - apps/web/reader/item/post.tsx
    - apps/web/reader/item/related.tsx
    - apps/web/reader/item/words.ts
    - apps/web/reader/routes/item.tsx
    - apps/web/reader/shell/icons.tsx
  reason: 只改新版读者页面。新版页面清单（apps/web/reader-impl.ts 的 NEW_READER_PAGES）仍为空，生产不设 READER_IMPL，每个地址仍由现在的页面回答。
---

分享、目录、工具栏（TASK-0903）写完后，再把文章页加入清单上线。
