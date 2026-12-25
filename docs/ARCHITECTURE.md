# 系统地图

一页看懂什么在哪、数据怎么走、哪些词有好几个意思。带反引号的路径由检查核对，写着的必须存在；删了代码就在同一个 PR 里改这页。

正在从头到尾精简（Owner 2026-12-25），这页写的是现在有的；要去掉的标“待删”。

## 三个进程，一个后端

| 位置 | 做什么 |
|---|---|
| `apps/web` | 读者站和 `/admin` 后台的页面，服务端渲染。只经 HTTP 找后端，不碰数据库和模型密钥。唯一的公网入口，限流也在这里。 |
| `apps/api` | 接口：站内 `/api/site`、对外 `/api/v1` 与 `/api/v3`、RSS、MCP、后台。只做校验和转发，不写业务。 |
| `apps/worker` | 队列和定时任务。采集、调模型、翻译只在这里发生。 |
| `packages/backend` | 后端主体，三个进程共用。 |
| `packages/contracts` | 接口的数据结构、队列载荷、共享类型。 |
| `modules/policy` | 法规线：取原件、切条款、解读、考试、发布、读者页。逐条核对过的内容（底账）在 `industry/laws`。 |
| `modules/metals` | 金属价格：取数、保存、价格页。 |
| `industry` | 矿业数据：分类、法域、评分权重与门槛、提示词、信源。 |
| `site` | 站名文案、出刊时刻、模型预设。 |
| `database` | 迁移（`database/migrations`，合并后不再改）和角色授权（`database/roles`）。 |
| `reference` | 对外接口的说明文件，网站直接发给读者。 |
| `deploy` | 发布与自动更新。 |
| `scripts` | 运维命令；合并前检查在 `scripts/verify`。 |
| `tests`、`e2e` | 连临时数据库的集成测试；浏览器测试和演示数据。 |

包名是 `@amp/<目录名>`。部署里的 `aimine`、环境变量前缀 `AMP_`、MCP 工具前缀 `aiminingpolicy` 是同一个产品，都不改名。

## 一条资讯从抓取到读者

```text
信源（生产库 sources 表）
  → 抓取        packages/backend/src/sources、acquisition         队列 news.sources.fetch、policy.sources.fetch
  → 入库与正文  packages/backend/src/content                      队列 content.extract-body
  → 评分与写作  packages/backend/src/editorial/analyze-article.ts 队列 content.analyze（调模型，结果只追加到 analyses 表）
  → 翻译        packages/backend/src/editorial/translate.ts       队列 content.translate
  → 归组        packages/backend/src/events/group.ts              队列 events.group（报道 → 事实 → 事件）
  → 发布投影    packages/backend/src/publication/publish.ts       写 publication 下的公开表
  → 公开读取    packages/backend/src/publication
  → 接口        apps/api/src/routes
  → 页面        apps/web
日报、周报、月报：packages/backend/src/reports    热点榜：packages/backend/src/events/hot.ts
```

- 读者的请求只读公开表，不触发采集，不直接调模型；非精选的外文稿被点开后，由后台每分钟按打开记录排队翻译。
- 每次付费调用都经 `packages/backend/src/providers`：先立回执再发；内容逐字节相同就复用上次的回答。
- 发布投影读“最新一条分析”，所以试验结果不能写进 `analyses`。

## `packages/backend/src` 里有什么

| 目录 | 内容 |
|---|---|
| `sources`、`acquisition` | 信源表的读写，各类抓取器、日期抽取、节流、robots |
| `content` | 材料入库、正文抽取、清洗、日期证据 |
| `editorial` | 评分、写作、翻译、地理归类、提示词装配 |
| `events` | 归组、热度、事件综述 |
| `publication` | 发布投影和所有公开读取 |
| `reports` | 日报、周报、月报 |
| `providers` | 模型调用、回执与记账、用量保护、模型切换 |
| `identity` | 登录的是谁、能做什么；每次后台操作留下的记录 |
| `admin` | 后台操作、账号与登录 |
| `operations` | 告警、用量报告、备份、保留期清理、业务线暂停 |
| `notify` | 推送到飞书群 |
| `source-pipeline` | 信源自动扩充：探测候选、隔离试运行、转正、自修 |
| `visits` | 访问统计，和读者读得最多的是什么 |
| `jobs` | 队列封装与任务编排 |
| `accuracy` | 每周抽样核对和考试读数的算法 |

文件之间只朝一个方向引用：两个文件不能互相引用，绕一圈也不行，格式检查会拦（Biome 的 `noImportCycles`）。两边都要用的，挪进第三个文件；用谁写的东西就直接从谁那里引，不转手。

引擎代码只能经 `packages/backend/src/policy` 和 `packages/backend/src/publication/policies.ts`、`packages/backend/src/publication/policies-reports.ts` 找法规模块，`scripts/verify/tests/structure.test.ts` 会拦。

## `apps/web` 里有什么

| 目录 | 内容 |
|---|---|
| `apps/web/reader` | 读者站的全部页面，地址登记在 `apps/web/reader/routes.ts`。组件、样式和读者端脚本都在这里 |
| `apps/web/admin` | `/admin` 后台的全部页面，地址登记在 `apps/web/admin/routes.ts` |
| `apps/web/shared` | 两边都用的少数几样：调接口、缓存头、安全头、字体、站名标识、日期数字 |

- 打成两个包：读者包和后台包，由 `apps/web/server.ts` 按地址分派。读者下载不到后台的任何代码，`scripts/verify/web-split.ts` 对着打好的包核对。
- `reader` 和 `admin` 互不引用，也不引用后端；要共用就放进 `shared`，`scripts/verify/tests/structure.test.ts` 会拦。
- 新加一页要同时在 `packages/backend/src/visits/rules.ts` 登记，不然访问数不计。

## 一个页面怎么答出来

```text
读者 → CDN（30 秒）→ apps/web 存着的页面 → 渲染 → apps/api 存着的回答 → 查库
```

- 页面和公开接口的回答算好一次就留着，公开内容没变就直接再给，做法在 `packages/contracts/src/kept-answers.ts`。每次再给之前先查公开内容的版本号，所以下架的东西下一次请求就没了；版本号不管的（如事件标题）在接口和页面各最多晚 15 秒，再加上 CDN 留着的时间。登录后的、给某一个人的都不留，搜索结果只留接口的回答，不留页面。
- 新加一个公开接口，要不要留着写在 `apps/api/src/http/kept.ts`；页面不用登记，响应头说可以共用的就会留。
- 镜像里每个进程是打好的几个文件（`scripts/bundle.ts`，放在镜像的 `/app/apps/dist`），不是源码；内存上限也写在 `Dockerfile`。图片、PDF、分享图这几个大库用到才装入，不要在文件开头 `import`。

## 改之前要知道的三个机关

1. **评分确认值。** 评分提示词和 `industry/selection.ts` 算出一个版本号；线上只在 `SELECTION_CONFIRMED_VERSION` 等于它时才评分。改一个字，线上就**悄悄停止评分**，直到发布时更新这个值。
2. **登记表。** 新增一张表，要同时登记 `database/migration-inventory.json`、`database/roles/table-grants.json`，并更新 `tests/db-role-matrix.test.ts`、`tests/db-role-plan.test.ts`。
3. **接口是严格的。** `packages/contracts/src/http` 里没登记的字段，后端多返回一个就报错。改了 v3 就跑 `npm run contracts:gen`。

## 一个词好几个意思

| 你想找的 | 代码里的叫法 |
|---|---|
| 采集到的一篇东西 | article、material、item、publication、post，主键都是 `article_id` |
| 同一件事的一组报道 | fact、report group、reading group（表 `facts`） |
| 事件、热点 | story、event、hot（表 `stories`，目录 `events`，接口叫 event，页面是 `/story/:id`） |
| 精选 | selected、selection、pick、featured；“席位”是延迟公开时占的位置 |
| 首页列表、全部列表 | timeline、pool |
| report | 日报周报月报；一篇报道；用量报告；法规报告 |
| policy | 法规线；信源的使用许可（source policy）；HTTP 与主机策略 |
| lane | 业务线 `news` 或 `policy` |
| digest | 事件综述；每日运维摘要；哈希 |
| 让模型停下来 | receipt（去重）、budget（次数）、breaker 与 circuit（熔断）、permit（材料许可：发出前和收到后各查一次信源现在还准不准） |
| target | 信源对账的原表；推送目标 |
