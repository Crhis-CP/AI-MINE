# 站点管理扩展

module声明账号、我的账号、网站资料和来源对账页面，保留旧地址及路由ID；web定义私有菜单。站点通过modules/admin清单安装后台菜单，公开构建不会引入这些菜单或私有客户端。

web/admin拥有页面和来源对账、覆盖组件。它们只通过HTTP客户端访问已有接口，共用引擎表单、操作原因、CSRF和幂等提交。强制改密、会话撤权、owner与模型管理权限仍由引擎鉴权执行。

server.admin.http注册网站资料和来源对账/覆盖接口，仅进入统一API或过渡私有API，旧公开API不注册这些接口。鉴权HTTP包装来自引擎具名入口，information拥有网站资料默认值、公开读取、owner校验、并发修订和幂等保存；原核心路径仅兼容转发。target-catalogue、coverage和source-export拥有原始清单匹配、运行证据汇总、覆盖矩阵与导出审计。采集/材料/公开/法规原文计数经引擎的有界sources/evidence端口读取，保留各组件自身的数据查询；原核心路径只兼容转发。迁移不修改账号、来源、网站资料或人工审计记录。

## 访问概况（TASK-0571）

读者页面每显示一页（首次打开和站内跳转），浏览器向`/api/site/visit`发一次信标（`VisitBeacon`：页面路径和首次打开时的来源）；不设Cookie、不在浏览器保存标识，查询条件不发送。server.http注册信标，总是204。backend/visit-rules只做判断：爬虫与脚本、预加载、后台/接口/文件/未知地址不计；按路由归类（内容页保留自己的地址，其余只记路由），来源只留域名且排除本站，设备分手机/平板/电脑。backend/visits在api进程内存累计，每10秒一个事务批量写入，失败即丢弃并计数，不影响页面。

访客标识是网络（IPv4整个地址，IPv6只取前64位）加设备种类（操作系统和手机/平板/电脑，不含浏览器名和版本；TASK-0622，同一人换浏览器或从微信再打开不再多算）在当天盐与当月盐下的HMAC（22位）；盐只存`ops.visit_salts`，只为当前日/月创建，统计任务`ops.visit-count`（worker，每10分钟）在日/月结束后删除。同一任务把标识集合计成日访客、设备访客与月访客，日标识在后天、月标识在次月2日删除，长期只留`ops.visit_days/pages/referrers/devices/months`的汇总数字。admin.http的`GET /api/admin/visits`（`VisitOverview`）供负责人与管理员读取，今日与本月访客由标识集合实时计数；后台页`/admin/visits`在“站点管理”第一项。

## 读者点开才翻（TASK-0769）

每分钟任务`ops.translation-demand`（worker）读今天和昨天（北京日）`ops.visit_pages`里的文章页地址（`openedItems`），交给`@amp/backend/editorial/translate`的`translatePending({ opened })`：读者打开过、还缺完整中文译文的非精选外文稿排一次翻译（同一篇每个整点时段最多一次）。只读本模块的计数，不读访客标识；爬虫与链接预取本来就不计入。

## 读者兴趣记录（TASK-0596）

Owner 2026-11-07要求每天保存读者读得最多的内容和兴趣分布，长期留作了解读者的参考（“前期肯定不准，但是这就是作为一个数据参考”），改精选规则仍由Owner决定。backend/reader-interest的任务`ops.reader-interest`（worker，每小时第25分）在北京时间过零点15分后把前一天`ops.visit_pages`里的文章浏览按读者筛选自己的归类汇总：分类、矿种、公司、国家和地区（引擎公开函数`readerInterestFacts`，与列表筛选同一套规则：分类按列表显示的类，矿种和公司按标签或搜索文本命中，国家按当前地点证据），另记当天浏览最多的50篇文章（当时的标题和分类）和列表、专题页的浏览，存入`ops.reader_interest_days/items/facets`。同一天重记会整天替换；不调用模型，不含任何访客数据，只有数字；长期保存，与`visit_pages`是否保留无关。已撤回或不再有阅读页的文章只计入文章浏览总数，不归入任何分类。较早的日子用`node scripts/reader-interest-backfill.ts`（默认只预演，`--apply`写入，可中断续跑）。后台“访问概况”页末尾显示近7天、近30天的记录。

TASK-0623（Owner 2026-11-12选定效果图）：`/admin/visits`重做成深色动态大屏，只改显示，接口与数据不变。今日访客数字滚动、读者兴趣里的国家和地区画在可拖动的点阵地球上（地球组件在核心web的`@amp/web/admin-globe`，与首页地图共用国家坐标表）、近30天访客曲线、近14天浏览量立体柱、带底色条的排行；右上角切换近7天/近30天；页面在前台时每分钟重读一次。地球显示的是读者读了哪些国家的内容，不是读者所在地。系统要求减少动态效果时全部静止。

## 运维总览（TASK-0775）

Owner 2026-12-04 说后台“没有做的很好”，同一天线上因模型余额用完停了，而余额与告警只进飞书。`/admin` 现在打开`/admin/overview`（导航最上方“运维 · 总览”）：一句结论、模型余额够几天、今天新公开与新收到、信源近7天有新内容的个数、后台任务心跳；“需要处理”读worker最近一次完成的告警检查（`ops.alerts`每10分钟，运行记录里另存本轮全部条目，与飞书同一套，带检查时间），按读者受影响／今天要处理／待跟进分组；api从不自己跑检查（部分检查依赖worker本机配置，如备份与正文读取，且刷新页面不应启动全量检查）；“最近每天”读每日对账存下的30天。backend/overview只经引擎的`operations/alerts`、`operations/heartbeat`、`operations/reconcile`出口读取，不写查询；最近一次完成的检查超过30分钟或读不到时标明“后台检查已过期”，不显示成正常；后台任务心跳停了时顶部直接报红；余额、心跳、今日流量、对账任一读不到只空那一块。接口`GET /api/admin/overview`（`OpsOverview`）供负责人与管理员读取，页面开着时每分钟重读。

总览里的“信源”一块（TASK-0776）：在跑的资讯信源按用途（编辑内容、热度信号、试运行）与抓取状况（正常、连续失败、其他）计数；现在有问题的信源取自同一次告警检查（键`sources.<问题>.<信源>`，`web/admin/overview-sources-read.ts`）；按国家（信源`jurisdiction`的国家码，省级码算进本国）列出在跑、抓取正常、连续失败、试运行，以及该国候选的待探测与没通过；流水线开关、候选各状态数、没通过的原因和近7天转正与淘汰。这些计数由`backend/source-pipeline/run.ts`的`sourceStandings`读出（它本就归信源模块）。

总览里的“模型花费”（TASK-1000）：DeepSeek 只提供余额接口，没有按天花费的接口，所以worker每30分钟读余额时与上一次比较，下降记为当天扣款、上升记为充值，存`models.balance_days`（31天）；页面把它与我们按每次调用 token × 登记价格记的账（`receipt_attempts`，`deepseek…`模型的线上调用）逐日并排，差超过5%且超过¥0.30标“对不上”。

## 信源自动扩充流水线（TASK-0770）

Owner 2026-12-04要求信源“采集一批、加一批”地自动扩充，先做阿根廷。backend/source-pipeline的任务`sources.pipeline`（worker，每10分钟）按生产设置`sources.pipeline`（缺省off；trial只试运行；on转正与自修）工作：probe读入口页，按“候选里的配置 → 候选订阅源 → 页面声明的订阅源 → 平台模板 → WordPress订阅 → 猜列表结构”逐个走引擎的正式预览，过合格线即用；run用引擎的`createSource → requestSourcePreview → updateSource`建成隔离信源（操作人`pipeline:sources`），满7天按`sources/evidence`端口的采集与条目数字判定转正、停用或自修，人在后台改过的信源放手。候选存`sources.source_candidates`，由`scripts/source-candidates.ts`从不进仓库的候选文件导入。信源周报经`sourceHealth`挂口多一行流水线进度。设计见`docs/04-architecture/source-pipeline.md`。
