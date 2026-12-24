---
type: 优化
audience: 运营
title: 稿子再多，统计篇数也不让网站停住
highlights:
  - 每隔一会儿要把公开稿按国家、按主题重数一遍，原来数的时候网站答不了别的请求，线上约 2 秒，稿子越多越久；现在几乎不停，数出来的结果不变。
  - 按国家缩小的首页和“全部”不再等这份统计。
  - 补地点、核对发布时间的后台任务，遇到一篇总是出错的稿，不再每分钟报一次错。
reader_unchanged:
  paths:
    - apps/web/reader/feed/reads.server.ts
    - apps/web/reader/home/read.server.ts
    - apps/web/reader/routes/all.tsx
    - apps/web/app/routes/topic.tsx
  reason: 只换了国家名字从哪里来：原来等接口的国家清单，现在查仓库里的同一份词典。页面上的名字、筛选、链接和排列都没有变；偶尔少等约 2 秒，按标准不写进更新日志。
---

原因、怎么量的、哪些有意没改，见 `tasks/TASK-1101.md`。
