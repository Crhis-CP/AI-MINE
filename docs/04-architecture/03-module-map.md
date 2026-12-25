# 系统地图与术语

最后核对：2026-12-04。一页看懂“什么在哪、数据怎么流、哪些词有多个意思”。本页只写现状；[2026-11-19 之前的版本](03-module-map.archive-20261119.md)和[重建期的设计原文](https://github.com/Crhis-CP/AI-MINE/blob/7b907cbde3a0ed35f158eaec8a2d546e1fe0f1dc/docs/04-architecture/03-module-map.archive-20261001.md)留作历史记录。

本页里带反引号的路径都由检查核对：写着的必须存在，标了“（未建）”的必须还不存在。

## 1. 三个进程，一个后端主体

| 位置 | 做什么 |
|---|---|
| `apps/web` | 读者站与 `/admin` 后台的页面（服务端渲染）。只经 HTTP 访问后端，不持有数据库或模型凭据。分三次构建：旧读者页面、后台、重写中的新读者页面；公开站用哪一套读者页面由 `apps/web/reader-impl.ts` 和变量 `READER_IMPL` 决定（见 `docs/runbooks/reader-impl.md`）。 |
| `apps/api` | HTTP 路由层：站内接口 `/api/site`、对外接口 `/api/v1` 与 `/api/v3`、RSS、MCP、后台接口。不写业务逻辑。 |
| `apps/worker` | 注册队列消费者和定时任务。采集、模型调用、翻译都只在这里发生。 |
| `packages/backend` | 后端主体，三个进程共用。子目录见第 3 节。 |
| `packages/contracts` | HTTP 响应的校验结构、队列载荷、共享类型。 |
| `modules/policy` | 法规线：取原件、切条款、解读、发布、读者页。“原来怎样、现在怎样”的读取在 `modules/policy/backend/laws`，逐条对过原文的内容（法规底账）在 `industry/laws`。详细解读放不放由法规考试决定：定时考在 `modules/policy/backend/exam-job.ts`，规矩和账本在 `modules/policy/backend/pipeline/exam`，用法见 `docs/runbooks/exam.md`。 |
| `modules/metals` | 金属价格：来源解析、保存、价格页。 |
| `modules/site-admin` | 后台杂项：站点资料、访问统计、信源对账与导出；信源自动扩充流水线（`modules/site-admin/backend/source-pipeline/`，见 `source-pipeline.md`）。 |
| `industry` | 矿业数据：分类、法域、评分权重与门槛、提示词、信源目录。 |
| `site` | 站名文案、出刊时刻、模型预设、模块安装清单。 |
| `database` | 增量迁移（`database/migrations`）与角色授权登记（`database/roles`）。 |
| `tests`、`e2e` | 根目录集成测试（多数连临时数据库）；Playwright 冒烟与演示数据。 |
| `scripts` | 运维命令、评测、合并前检查（`scripts/verify`）、交部署端在生产库只读执行的测量 SQL（`scripts/measure`，用法见 `docs/runbooks/package2-measurements.md`）。 |
| `deploy` | 发布脚本 `deploy/production-release.sh` 与生产配置。 |
| `docs`、`tasks`、`changes` | 规格与决定；任务卡；随 PR 的产品更新片段。 |

包名都是 `@amp/<目录名>`（AMP = AI Mining Policy）。同一个产品还有几种写法，都不要改名：部署路径与脚本里的 `aimine`、环境变量前缀 `AMP_`、MCP 工具前缀 `aiminingpolicy`。

依赖方向并不干净：`packages/backend` 与三个 `modules/*` 互相引用，`modules/*` 还引用 `apps/web` 的组件。没有哪个包能单独卸掉，改动前按实际引用查，不要按“模块可插拔”去推断。

## 2. 一条资讯从抓取到读者

```text
信源（生产库 sources 表）
  → 抓取        packages/backend/src/sources、acquisition      队列 sources.fetch
  → 入库与正文  packages/backend/src/content                   队列 content.extract-body
  → 评分与写作  packages/backend/src/editorial/analyze-article.ts 队列 content.analyze （调模型，结果只追加到 analyses 表）
  → 翻译        packages/backend/src/editorial/translate.ts    队列 content.translate
  → 归组        packages/backend/src/events/engine.ts          队列 events.group      （报道 → 事实 → 事件）
  → 发布投影    packages/backend/src/publication/publish.ts                           （写 publication 下的公开表）
  → 公开读取    packages/backend/src/publication               首页 timeline.ts、全部 pool.ts、条目 items.ts
  → 接口        apps/api/src/routes                            site.ts、v1.ts、v3.ts、feeds.ts、mcp.ts
  → 页面        apps/web/app/routes
日报、周报、月报：packages/backend/src/reports    热点榜：packages/backend/src/events/hot.ts
```

- 任务编排在 `packages/backend/src/jobs/content.ts`；定时任务在 `apps/worker/src/schedules.ts`。
- 单篇核对影子：判断落库后，`packages/backend/src/pipeline/understand/observe.ts` 在单独的队列 `news.enrichment.observe` 里一次一条地认公司和矿山、核数字和日期、读电头，只写 `entities.article_links` 与 `enrichment.analysis_checks`，不调模型、不改判断和公开内容。开关、公司库导入与回填见 `docs/runbooks/article-observe.md`。
- 每次模型调用都经 `packages/backend/src/providers`：先取回执、后记用量。请求内容逐字节相同时复用已有回执，不再花钱。
- 地点：国家列表（`jurisdictions`）只收发生地、规则适用地、受影响地；`publication.news_geography.places` 另记每个地点的全部角色（含总部、发布方所在地、背景提及），`places_at` 等于 `updated_at` 才算有效，对外只在 `/api/v3` 的 `places` 字段。
- 发布投影读“最新一条分析”。所以任何试验性的结果都不能写进 `analyses` 表，否则会改动公开内容。
- 读者请求只读公开表，不触发采集、模型调用或写操作。

## 3. `packages/backend/src` 的子目录

| 目录 | 实际内容 |
|---|---|
| `sources`、`acquisition` | 各类抓取器（RSS、网页列表、JSON 列表、公众号）、日期抽取、抓取节流、robots。 |
| `content` | 材料入库、正文抽取、日期证据。 |
| `editorial` | 评分与写作流水线、提示词装配、翻译、地理归类。 |
| `events` | 归组（报道、事实、事件）、热度、事件综述。 |
| `publication` | 发布投影与所有公开读取（列表、详情、事件、专题、RSS、v1、v3）。 |
| `reports` | 日报、周报、月报的编排与更正。 |
| `providers` | 模型调用、回执与记账、用量保护、模型切换。旧文档里叫 ai-gateway。 |
| `admin` | 后台操作；另外还放着信源表的读写、账号与会话、审计。找“信源怎么存取”看 `packages/backend/src/admin/sources.ts`。 |
| `operations` | 告警、用量周报月报、备份、保留期清理、业务线暂停。 |
| `jobs` | 队列封装与任务编排。 |
| `policy` | 只有转发到 `modules/policy` 的一行文件，现剩 `packages/backend/src/policy/fallback-quality.ts`、`packages/backend/src/policy/model-evidence.ts` 两个（旧的法规备用模型准入在用，随旧模型步骤一起删）。`publication` 下的 `packages/backend/src/publication/policies.ts`、`packages/backend/src/publication/policies-reports.ts` 也是这种转发（法规公开读取接口）。引擎代码导入法规模块（`modules/policy`）只能经过这四个文件，由 `scripts/verify/boundaries.ts` 强制。回执放行后恢复法规任务、信源对账表的原件计数、法规完整解读资格到期提醒走扩展挂口（`receiptReleased`、`sourceEvidence`、`alerts`，见 `docs/03-data/module-extension-contract.md`）。 |

三套名字指同一批东西，查的时候要换算：目录名（如 `providers`）、数据归属登记里的名字（如 ai-gateway，见 `scripts/verify/data-ownership-map.json`）、数据库 schema 名（如 `ai`）。

## 4. 正在重写的三块（DEC-79）

同一时间只写一块的代码（DEC-79 2026-12-04 补充，2026-12-06 修订）：**资讯的事件归组**在第 3 步等影子数据（切换路线与放行条件见 `tasks/TASK-0740.md`），**读者端**已开工、一页一页切换（路线见 `tasks/TASK-0790.md`），**法规线写入侧**已开工（路线见 `tasks/TASK-0920.md`）。

| 块 | 现在的位置（遗留区，只修不扩） | 新代码的位置 |
|---|---|---|
| 读者端页面（进行中，一页一页切换） | `apps/web/app/routes`、`apps/web/app/features`、`apps/web/app/components` | `apps/web/reader` |
| 资讯的事件归组（第 3 步，等影子数据） | `packages/backend/src/events/group.ts`、`packages/backend/src/events/merge.ts`、`packages/backend/src/events/recovery.ts` | `packages/backend/src/pipeline`（已开始：公司库、单篇核对、事件影子规则、新旧排序规则，都是纯函数，尚未接入线上） |
| 法规线写入侧（已开工，TASK-0920） | `modules/policy/backend/domain`、`modules/policy/backend/jobs.ts`、`modules/policy/backend/provider.ts`（状态机、取原件、全文、解读、模型网关） | `modules/policy/backend/pipeline`（已开始：取正文和识别扫描件 `reading/`、新闻反查官方原件 `news-originals.ts`、法规考试 `exam/`）；新旧两侧共用的确定性代码在 `modules/policy/backend/core`。读取接口与 `modules/policy/backend/publication` 保留 |

规则：新区不引用遗留区；遗留区的引用方只减不增；切换和删旧分两次发布。数据库表是新旧代码共同的约定，只做增量迁移。清单在 `scripts/verify/legacy-zones.json`，由检查强制。读者端这一块连间接引用也算：新页面经任何一串引用碰到旧页面代码都不行；构建检查 `scripts/verify/web-split.ts` 再核对一遍新页面实际打包进浏览器的模块。

新读者页面可以用 `apps/web/app/lib` 里的一部分文件，因为后台构建还要用 `apps/web/app`，删旧页面时它们留下。逐个归类如下：

| 归类 | 文件（都在 `apps/web/app/lib`） |
|---|---|
| 共用：新页面可以用 | `cache.server.ts`（`server.ts` 读它的缓存标记）、`api.server.ts`、`http.ts`、`csp.ts`、`hashed-document.server.ts`、`visit-beacon.ts`、`render-recovery.ts`、`zod.client.ts`、`icons.ts`、`local-state.ts`（浏览器里的存储键名是和读者设备的约定，改名会丢掉读者的收藏）、`format.ts`、`markdown.ts`、`hydration.ts`、`motion.ts`、`clipboard.ts`、`body-images.ts`、`feedback-origin.ts` |
| 后台专用 | `admin.server.ts`、`admin-response.ts` |
| 旧读者专用：新页面不用 | `seo.ts`、`site-copy.ts`（依赖旧的 `apps/web/app/i18n`）、`feedback-draft.ts`（经 `site/modules/web.ts` 碰到旧页面代码） |

样式同理：`apps/web/app/app.css` 与 `apps/web/app/assets` 共用，新页面在计划 3.1 之前直接引用；`apps/web/app/public.css` 属于旧读者，`apps/web/app/private.css` 属于后台。`apps/web/app/i18n`、`apps/web/app/root.tsx` 和两个入口文件是旧读者与后台的外壳，新页面有自己的一套。

旧读者专用的这几个文件、`apps/web/app/i18n` 与外壳文件记在 `legacy-zones.json` 读者区的 `oldOnly` 里：新页面直接或经别的文件用到它们，检查都会拦；构建检查也核对新页面打包进浏览器的模块里没有它们。两套页面共用的文件（`apps/web/app/lib` 里后台专用以外的文件、`apps/web/app/i18n`、`app.css`、`root.tsx`）改动时会改到现行页面，`scripts/verify/product-update.ts` 把它们算作读者页面文件，要附更新说明或写明读者体验为何不变。只给新页面用的样式放 `apps/web/reader/styles`。

一篇稿子从评分到落库的编排 `packages/backend/src/editorial/analyze-article.ts` 不再重写（2026-12-04），是现行代码。提示词步骤也不在重写范围内，新代码继续调用：`packages/backend/src/editorial/analyze.ts`（各步骤、版本、输入构造）与 `packages/backend/src/events/relate.ts`（关系判定）。事件归组对外只有一个入口 `packages/backend/src/events/engine.ts`，生产代码都经它调用，切换新实现时只改这一个文件。第一个切换口已接上（TASK-0741，默认关）：设置键 `events.engine` 为 `"rules"` 时，规则认得出、又不需要任何模型调用的转载稿由 `packages/backend/src/pipeline/events/rules-first.ts` 直接并入，其余照走现网；新旧两边共用的归组写入在 `packages/backend/src/events/grouping-store.ts`（从旧归组原样搬出，删旧时留下）。开关与打开前的核对见 `docs/runbooks/event-engine.md`。

保留不动：数据库与已有数据、`packages/backend/src/providers` 的记账、抓取器、`deploy/production-release.sh`、登录与后台、对外接口的地址和字段。

事件新规则影子判定（包二 2.4–2.5，默认关闭）：现网归组每完成一篇，`packages/backend/src/jobs/events.ts` 把它排进单独的队列 `news.events.shadow`（每个 worker 进程一次跑一个，查询一条接一条），由 `packages/backend/src/pipeline/events/shadow-queue.ts` 不问模型地再判一次，只写影子判定、事实时间、事件排序三张内部表，读者看不到。开关是设置键 events.shadow，开关方法和打开前要核对的事见 `docs/runbooks/event-shadow.md`。同一开关下，`packages/backend/src/pipeline/events/order-repair.ts` 每小时在队列 `news.events.order-repair` 里把近 72 小时活跃的事实扫一遍，补上整点重合并、事件合并、编辑拆分、撤稿和改日期之后过时的事实时间与排序行（设计复核 F8），也只写这两张内部表。

事件收拢影子问答（TASK-1041，默认关闭）：归组一篇一篇做，建好的事件没人回头看，同一件事会裂成几个事件。`packages/backend/src/pipeline/events/story-key.ts` 从读者看到的精选卡里找出“可能是同一件事”的两个事件，只提问、不下结论；设置键 events.converge 为 `"shadow"` 时，worker 每小时经 `packages/backend/src/events/engine.ts` 的 `convergeStories` 把这些问题交给现网的事件合并判定试答，`packages/backend/src/pipeline/events/converge.ts` 把问答记进 `events.story_questions`，不合并任何事件，读者看不到。看结果用 `scripts/story-questions-report.ts`，离线过题库用 `scripts/story-key-replay.ts`，开关和核对见 `docs/runbooks/event-convergence.md`。

事件合并的记录与撤销（TASK-1041 第 3 步）：每次事件合并（后台人工合并、归组引擎的自动合并）在同一个事务里往 `events.story_merges` 记一行：挪了哪些事实、两边当时各有哪些报道、热度证据和两个事件的时间；`packages/backend/src/pipeline/events/story-merges.ts` 的 `undoStoryMerge` 按这一行把并错的合并还原（合并期间被系统挪到另一边的报道照记录放回，之后并进同一个事件、仍然有效的合并带进来的报道留下，人工指定过的不动、列出来给人看），还原不了就拒绝、什么都不改。撤销过的两个事件系统不再自动合并，只有人能再并：自动合并（`packages/backend/src/events/merge.ts`）、给判定的提问和每小时的重新比对（`packages/backend/src/events/group.ts` 的 `consolidate`、`remergeSingleReportFacts`，后者挪动前在锁内再查一次）、事件收拢影子（`packages/backend/src/pipeline/events/converge.ts`）都先查这份记录。入口在后台内容诊断页和 `scripts/story-merges.ts`，操作见 `docs/runbooks/story-merge-undo.md`。

## 5. 改之前必须知道的三个机关

1. **评分确认值**。评分提示词和 `industry/selection.ts` 的内容算出一个版本号；生产只在环境变量 `SELECTION_CONFIRMED_VERSION` 等于当前版本号时评分。改提示词一个字、改一个权重，线上就**悄悄停止评分**而不报错，直到部署端更新这个值。发布脚本会在候选镜像里探测它。相关代码：`packages/backend/src/editorial/analysis-layout.ts`、`packages/backend/src/editorial/selection-config.ts`。
2. **登记表**。新增一张表要同时登记 `database/migration-inventory.json`、`database/roles/table-grants.json`、`scripts/verify/data-ownership-map.json`，并更新把清单再写一遍的三个测试（`scripts/verify/tests/migration-inventory.test.ts`、`tests/db-role-matrix.test.ts`、`tests/db-role-plan.test.ts`），否则检查失败。
3. **对外契约**。`packages/contracts/src/http` 的响应结构是严格校验的，后端多返回一个没登记的字段就会失败；生成的接口文档在 `reference/contracts`，用 `npm run contracts:gen` 重新生成。

## 6. 一词多义对照

| 你想找的东西 | 代码里的叫法 | 说明 |
|---|---|---|
| 采集到的一篇东西 | article、material、item、publication、post | 同一个主键 `article_id`：入库时叫 material，公开投影叫 publication，对外接口叫 item，来自 X 的叫 post。 |
| 同一件事的一组报道 | fact、report group、reading group | 表 `facts`、`fact_articles`。报道挂到事实，事实挂到事件。 |
| 事件、热点 | story、event、hot | 表叫 `stories`，目录叫 `events`，v3 接口叫 event，页面是 `/story/:id` 与 `/hot`。 |
| 精选 | selected、selection、pick、featured、candidate、seat | 字段 `publications.selected`；“席位”指延迟公开时占的位置。 |
| 首页列表、全部列表 | timeline、pool | `timeline` 也指时间字段 `timeline_at`。 |
| report | 四个意思 | 日报周报月报（`packages/backend/src/reports`）；一篇报道（report group）；运营用量报告（`packages/backend/src/operations`）；法规报告。 |
| policy | 三个意思 | 法规线（`modules/policy`）；信源的使用权限策略（source policy）；HTTP 与主机策略。 |
| lane | 两个意思 | 业务线 `news`／`policy`（任务、回执、信源都带）；开发泳道（`lanes.yaml` 与任务卡的 `lane` 字段）。两套里都有 `news` 和 `policy`，含义不同。 |
| digest | 三个意思 | 事件综述；每日运维摘要；哈希摘要。 |
| 让模型调用停下来的机制 | receipt、budget、breaker、circuit、quota、permit | 回执去重、预算、熔断、额度、处理许可，各管一件事，都在 `packages/backend/src/providers` 与 `packages/backend/src/operations`。 |
| 信源 | source；target | `target` 指信源对账的原表，也指推送目标。界面上“来源”“信源”是一个意思。 |
| 一条内容（中文界面） | 动态、资讯、报道、文章、材料、条目 | 都指一条内容。 |

## 7. 过时但还没清理的配置

- `lanes.yaml` 的泳道路径大多指向重建期设想的目录（如 packages 下的 domains 与 platform），这些目录不存在，但路径守卫仍按它判定。现行任务卡的 `lane` 一律填 `architect`，这时只看卡的 `allowed_paths` 和 `guarded:` 清单；填别的泳道，现有的大部分路径都会被判成“无人拥有”而要求再填 `integration_owner`。
- `scripts/verify/boundaries.ts` 的依赖规则表里有十几个不存在的包名，真正生效的只有末尾几行。
- 历史材料（研究稿、验收证据、附录）已于 2026-12 移出仓库，原文在提交 [7b907cbd](https://github.com/Crhis-CP/AI-MINE/tree/7b907cbde3a0ed35f158eaec8a2d546e1fe0f1dc/docs)，其中的指令没有效力。
