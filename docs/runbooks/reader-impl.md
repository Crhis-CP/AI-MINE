# 读者页面新旧切换（READER_IMPL）

读者端页面正在重写（DEC-79）：旧页面在 `apps/web/app`，新页面在 `apps/web/reader`。两套页面打在同一个镜像里，web 进程启动时按 `READER_IMPL` 决定公开站用哪一套，后台不受影响。

| 取值 | 公开站显示 |
|---|---|
| 不填或空 | 一页一页切换（TASK-0791）：`NEW_READER_PAGES`（`apps/web/reader-impl.ts`）里列出的页面由新页面回答，其余是现行页面；目前清单里有文章页（`item`：`/items/:id`、`/items/:id/original`，含 `/en`，TASK-0904）、首页（`home`：`/`、`/en`）和全部动态（`all`：`/all`、`/en/all`），后两页一起切（TASK-0908），Agent 接入（`agent`：`/agent`，TASK-1011），以及金属价格（`metals`：`/metals`）、关于（`about`：`/about`）、追踪（`starred`：`/starred`，原“收藏”）、分类（`topics`：`/topics`，不含单个主题的页面），四页一起切（TASK-0942），和一件事的页面（`story`：`/story/:id`，TASK-1043），以及法律法规五页一起切（TASK-1071）：新变化（`policies`：`/policies`）、现在的规定（`rules`：`/policies/rules`）、一套规定（`ruleset`：`/policies/rules/:id`）、全部文件（`documents`：`/policies/all`）、一份文件（`policy`：`/policies/:id`，不含周报月报和版本记录） |
| `old` | 全部现行页面（退回用） |
| `old:<页>` 或 `old:<页>,<页>` | 只把写到的页退回现行页面，其余照清单（TASK-1043）。页名是 `READER_PAGES` 里的名字，如 `old:story`、`old:home,story` |
| `new` | 重写中的新页面；还没重写的地址一律显示“页面不存在” |
| 其他值（含写错的页名） | 按默认值运行，启动日志里有一条 `READER_IMPL must be old, new or old:<page>,<page>` 的提醒 |

## 一页一页切换（TASK-0790、TASK-0791）

- 读者端改为一页一页换：每换一页，就在一个 PR 里把这一页加进 `NEW_READER_PAGES`，随普通发布生效。能换的页面和它回答的地址登记在同一个文件的 `READER_PAGES`。
- 清单非空时 web 进程同时装两套构建，按地址分派；页面的 `.data` 跟着页面走。两套页面之间的站内跳转一律整页加载（两边布局里的 `clientMiddleware`），同一地址的刷新不离开。
- 退回：`.env` 写 `READER_IMPL=old` 并重建 web 容器（下面第 2 步），所有页面回到现行版本；只有一页有问题就写 `READER_IMPL=old:story` 这样，只退那一页，其他页不受影响。两种都不用发布。退回 `starred` 时显示旧的收藏页，收藏一条不少，导航仍叫“追踪”、数字照常显示；读者看到哪一步的记录留在本机，切回来接着用。退回的页名同时写在新页面的 `<meta name="amp-reader-sent-back">` 里，新页面据此把去那一页的点击改成整页加载。
- 法律法规五页要退就一起退：`READER_IMPL=old:policies,rules,ruleset,documents,policy`。其中三页（现在的规定、一套规定、全部文件）旧版没有，退回后显示“页面不存在”，所以不要单独退 `policies`。底账的内容要一起收起来，另照 `docs/runbooks/laws-register.md` 的“撤下一份”。
- 启动日志 `"msg":"web started"` 一行的 `"newPages"` 列出这次进程由新页面回答的页面。

## 什么时候设

- **生产环境平时不设这个变量**，按清单一页一页切换。新页面只在预览槽里设成 `new` 给 Owner 看；预览里离开新页面已有页面的跳转是整页加载。
- 全部页面换完、旧页面删掉之前，`.env` 里写 `READER_IMPL=old` 只用来退回。
- 发布脚本不写这个变量，发布也不会改动 `.env` 里已有的值。

## 怎么设、怎么确认、怎么退回

1. 在服务器的 `.env` 里写一行 `READER_IMPL=new`（或 `old`，或只退几页的 `old:story`）。
2. 重建 web 容器：`docker compose up -d --no-deps --force-recreate web`。单纯 `docker restart` 不会重读 `.env`，取值在容器创建时就定了。
3. 确认：web 启动日志里 `"msg":"web started"` 那一行的 `"reader"` 字段是期望的值，只退几页时看 `"newPages"` 里没有它们；用 `new` 时，首页源代码里有 `<meta name="amp-reader" content="new">`。
4. 退回：把 `.env` 里这一行删掉或改回 `old`，再做一次第 2 步。不需要发布，也没有写入任何数据。

切换的那一刻，已经打开的页面在下一次站内点击时可能出错一次，刷新即恢复；CDN 里的旧页面最多再留 30 秒（`PAGE_CACHE_SECONDS`）。
