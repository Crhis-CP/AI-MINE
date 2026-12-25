# 法规阅读扩展

module声明既有法规列表、正文、历史版本、政策脉络及报告页面，保留全部地址和route ID；web提供原位置的桌面/手机入口及按页加载的法规收藏列表。公开页面只经HTTP读取现有内容，保留SSR首批正文、修订/撤回核验和部分完整性提示。

法规列表标题下展示更新说明并链接更新日志，桌面与手机共用：默认是已确认的暂停更新说明；运营方打开下述 `POLICY_PILOT_ENABLED` 后，同一处改为“试点范围更新中”（由 `/api/site/policies/scope` 的 `updates` 决定，不按最近活动猜测）。

## 代码分区（DEC-79，2026-11-20）

后端按“保留 / 旧写入侧 / 新写入侧”分目录。从 `domain/` 搬到 `core/` 的 15 个文件只搬位置、内容未改；另有三个文件是从旧写入侧的文件里原样搬出的几段代码（`extraction-parse.ts`、`extraction-recipe.ts`、`quality-binding.ts`，见下）；`core/` 里还有一个新写的纯函数文件 `pdf-text.ts`（见下）：

- `backend/core/`：保留下来的确定性代码，不调用模型，新旧写入侧都可以用。原件存档与版本（`originals.ts`、`types.ts`）、条款切分与存储（`provisions.ts`、`provision-store.ts`）、法律文书判定（`instrument-gate.ts`）、阿根廷程序日期（`ar-lifecycle.ts`）、编码与网页清洗（`encoding.ts`、`semantic-html.ts`、`annotations.ts`、`xml-structure.ts`）、来源配置与身份字段（`automation-profile.ts`、`identity-fields.ts`）、元数据（`metadata.ts`）、公开状态（`public-state.ts`）、信源对账的原件计数（`target-evidence.ts`）；取正文的配置与结果类型、给读者看的“哪里没读”（`extraction-parse.ts`）和取正文的配方名 `EXTRACTION_RECIPE`（`extraction-recipe.ts`：存、读缓存的结果都按它挑，所以两侧要用同一个名字；取正文本身在 `pipeline/reading/`，见下）；处理前后的原件、许可、暂停核对（`processing-control.ts`）；从 `domain/model-evidence.ts` 搬出的模型资格绑定版本 `POLICY_MODEL_BINDING_VERSION`（`quality-binding.ts`，公开读取与发布都用它）。另有一个新写的纯函数 `pdf-text.ts`：按文字层把 PDF 每页分成文字、扫描、混合（可见字符不少于 `PDF_TEXT_MIN_CHARS` 且没有乱码字符 U+FFFD 算文字页；文字页上的图片面积达到页面的四分之一（`PDF_IMAGE_AREA_MIXED`）算混合页，文字照用、图里的字另外识别），`pipeline/reading/pdf.ts` 用它决定哪些页要识别。两个数都是暂定值。TASK-1064 又加了一组纯函数，从原文读出日期和关系，网站、考试和解读模型用的是同一份：`written-dates.ts`（中、西文写法的日期和天数）、`lifecycle.ts`（读出来的样子）、`ar-lifecycle.ts`、`zh-lifecycle.ts`（两国各自的规则；阿根廷的又分成 `ar-sentences.ts` 断句和引号、`ar-itself.ts` 它怎么称呼自己、这句是不是在说它自己、`ar-force.ts` 施行和有效期、`ar-comments.ts` 征求意见、`ar-targets.ts` 改了或废止了什么、`ar-instruments.ts` 文号、`shared-numbers.ts` 是不是有两个机关的文件碰巧同一个文号；中国的分成 `zh-sentences.ts` 断句、`zh-names.ts` 书名号里的名字和哪个是它自己、`zh-commands.ts` 废止和修改的句式、`zh-targets.ts` 改了或废止了什么、`zh-term.ts` 有效期（从施行那句往后，每一小句都还在说这份文件，才算它的；过渡期、旧证、合同、补贴的期限都不是它的）、`zh-comments.ts` 征求意见、`zh-words.ts` 用词）、`places.ts`（一句话在第几条第几项）、`document-parts.ts`（“第5条b项”在不在一段话里）、`citations.ts`（两处写的是不是同一份文件：先比文号，没有文号的比全名，不比像不像）、`amounts.ts`（数字带单位，对得上才算同一个）、`instrument-label.ts`（文书种类的中文叫法）。日期和改废是**整句认**的：一句话从第一个字到最后一个字都认得，才说从哪天起施行、有效几年、意见收到哪天（只认要意见的那个日子，报名、报联系人的截止日不算）、废止了哪一份；有一截认不得，就写“请看官方原文”“范围见原文”，或者不说。只要有一句说到什么时候开始、程序又没认全，就不套“原文没写施行日”的一般规则；只要有一句说到这份文件自己什么时候失效、靠什么条件才有效，程序又没认全，状态就写“是否有效，还没核实”，不写“现在有效”。说出了总的施行日，文件里却还有条文或对象另定时间、或者往前追溯的（“其中第十条自……起施行”、“con excepción del artículo 4°”），页面再提醒一句。有效期的最后一天各按本国的数法：中国的规范性文件算到满 N 年的前一天，阿根廷按《民商法典》第6条，起算那天不算在内。这几件事只由程序说，解读模型不许写（见下文“核验”）。要加新的说法，就往句式里加一种；不要改成“看到某个词就停”的词表，那种写法换个说法就会说错（TASK-1064 几轮独立复核查出来的；例句在 `tests/policy-lifecycle.test.ts`、`tests/policy-wordings.test.ts`、`tests/policy-ends.test.ts`、`tests/policy-comments-until.test.ts`）。
- `backend/domain/`、`backend/jobs.ts`、`backend/provider.ts`：旧写入侧（状态机、取原件、全文翻译、解读、模型网关与质量放行），登记为遗留区 `policy-write`（`scripts/verify/legacy-zones.json`）：只修不扩，引用它的文件只减不增。调用正文提取的 `structurePolicyRevision` 已搬到旧写入侧 `domain/structure.ts`（设计 B3.3）。现在名单上有 5 个引用方：`publication/policies-publish.ts`（发布完整解读，是真正的接缝）、`server.ts`、`exam-chain.ts`（法规考试把旧写入侧的各步按线上的顺序串起来，TASK-1060；某一步重写后，它的引用跟着换），以及引擎里的两个法规转发 `packages/backend/src/policy/fallback-quality.ts`、`packages/backend/src/policy/model-evidence.ts`。离开名单只说明不再**直接**引用旧写入侧；经别的文件间接碰到的路线见下。
- `backend/laws/`：按“规定变了什么”读（TASK-1070，`/api/v3/policies/{changes,dates,rule-sets,documents,progress,:id/brief}`）。`read.ts` 是唯一连库的文件：取此刻能公开的文书，并上法规底账（`industry/laws`）；其余都是纯函数，“今天”是参数。`from-policy.ts` 把库里的一份文书变成要点，不引用底账（考试用的就是它）；`from-register.ts` 转底账；`merge.ts`、`combine.ts` 把两边认成同一份（官方网址，再文号）；`views.ts` 排成各个页面要的样子，`progress.ts` 排成追踪看板要的一步一步。人工下架的不出现；数据库读不通就报 503，不拿底账假装完整。补一份、核一遍、撤一份见 `docs/runbooks/laws-register.md`。
- **法规考试（TASK-1060、TASK-1061）**：`exam-page.ts` 把一份原件变成读者页上的字，再改出假页；`exam-chain.ts` 把旧写入侧的各步串起来。`pipeline/exam/` 里：题卷、监考、判分和报告（`paper.ts`、`invigilator.ts`、`sitting.ts`、`report.ts`），什么时候考哪几份（`plan.ts`），考的是哪一套程序（`program.ts`：从出页面的程序出发，沿导入关系把本模块和 `industry` 里用到的文件、提示词、解析库的版本合成一个哈希，动一行就算新的一套），题卷和场次的账（`approval.ts`、`books.ts`），发、续、收资格（`releases.ts`）。`exam-job.ts` 是 worker 的定时任务，花钱的只有它一处，`exam-alerts.ts` 是报警。用法见 `docs/runbooks/exam.md`。
- `backend/pipeline/`：新写入侧的位置（计划 2.13）。它直接引用旧写入侧会被检查拦下；但检查只看直接引用，经别的文件间接碰到旧写入侧的路线（2026-11-20 切接缝之后按导入关系核对，与检查同一口径，只导入类型也算；下面写的是最短的一条路线；留给计划 2.13、2.14）：

- **经引擎里的法规转发**：`core/originals.ts`、`core/metadata.ts`、`core/public-state.ts`、`core/automation-profile.ts`、`core/identity-fields.ts` 经引擎代码（`@amp/backend/admin/sources`、`@amp/backend/content/materials`、`@amp/backend/sources/collect` 等）走到 `packages/backend/src/policy/fallback-quality.ts`，再到 `domain/fallback-quality.ts`。读取接口因此也间接碰到：`read.ts`、`compare.ts` 经 `core/public-state.ts`，`relations.ts`、`reports.ts`、`http.ts` 经 `read.ts` 再到 `core/public-state.ts`；`publication/policies-project.ts`、`core/triage-answer.ts` 经 `core/metadata.ts`。按设计这个转发要到计划 2.14 随旧模型步骤删除（或改走扩展挂口），这几条路线才断。
- **经 `publication/policies-publish.ts`**（它直接引用旧写入侧，例如 `domain/processing-notice.ts`）：`publication/policy-report-store.ts`、`publication/policy-report-job.ts`、`publication/policy-regate.ts`、`admin.ts`、`admin-http.ts`。
- 不碰旧写入侧：`core/` 其余 14 个文件（`annotations.ts`、`ar-lifecycle.ts`、`encoding.ts`、`extraction-parse.ts`、`extraction-recipe.ts`、`instrument-gate.ts`、`pdf-text.ts`、`provision-store.ts`、`provisions.ts`、`quality-binding.ts`、`semantic-html.ts`、`target-evidence.ts`、`types.ts`、`xml-structure.ts`），`publication/policy-provisions-project.ts`、`publication/policy-report-periods.ts`、`publication/policy-report-plan.ts`，以及 `pilot.ts`、`language.ts`、`reader-copy.ts`。

## 重启：存档、结构化与逐条对照（DEC-78补充·五项决定 5）

Owner 解除了 DEC-71 的暂停，先做不调用模型的部分（`docs/design/policy-restart-202611/README.md` 第 4、6 节）。解读不设调用上限、靠设计降本（决定台账“正文共享前缀、非高峰与模型选择”）；模型步骤由 `POLICY_MODEL_STAGES_ENABLED` 控制，默认关。

- **两个开关**（`backend/pilot.ts`，每次读取环境变量，只认精确的 `true`）：
  - `POLICY_PILOT_ENABLED=true`：恢复存档（目录扫描 `policy.sources.schedule`、`policy.acquire` 取原件）和结构化（提取正文、切分条款、投影逐条对照）。它叠加在 `COLLECT_ENABLED`、`COLLECT_POLICY_ENABLED` 和后台运行控制之上，不取代它们。法规列表说明随之改为“试点范围更新中”。
  - `POLICY_MODEL_STAGES_ENABLED=true`：法规线全部模型用途（`policy_fulltext`、`policy_interpret`、`policy_verify`、`policy_group`）和文字识别的前提。未设置时，sweep 不排全文、识别、解读三个阶段；已排队的这类任务执行时改回等待，不购买结果；`provider.ts` 网关对任何法规用途直接拒绝。单独的 `MODEL_CALLS_ENABLED` 不再能启动法规模型阶段。
  - `POLICY_VISION_ENABLED=true`：再加上它才为扫描件、图片和 Word 文件付费识别文字（见下文“读原件”）。未设置时，要识别才能读的文书标为“需人工”（`needs_manual`），不发送。
- **Codex 恢复存档与结构化的步骤**（正式环境）：
  1. 部署包含两份新迁移的版本（`policy/202611051000_policy_provisions.sql`、`publication/202611051010_policy_revision_provisions.sql`，只增表）。
  2. 在 api 与 worker 两个进程的环境里设置 `POLICY_PILOT_ENABLED=true` 和 `POLICY_MODEL_STAGES_ENABLED=true`（Owner 2026-11-05：法规解读不设调用上限，靠设计降本，模型步骤只在非高峰运行，见下文“降本设计”）；`POLICY_VISION_ENABLED` 照当次交接写的开或不开；确认 `COLLECT_ENABLED`、`COLLECT_POLICY_ENABLED` 不是 `false`；重启两个进程。
  3. 在后台“运行开关”里恢复法规线的负责人暂停，范围选“采集和新的模型处理”（DEC-71 发布时由 `industry/release-controls.json` 的 `policy-pause-20261015` 写入；该决定按编号只执行一次，以后发布不会重新暂停）。处理开关恢复后，存档、结构化和公开投影随时运行；翻译、解读、复核只在 DeepSeek 非高峰时段发出，高峰时取到的任务排到下一个非高峰时段。
  4. 在 worker 环境回填已有修订：先 `node scripts/policy-provisions-backfill.ts`（只统计，不写入），核对输出后执行 `node scripts/policy-provisions-backfill.ts --apply`。脚本只用已缓存的提取结果，不取页、不调模型、不改公开版本；重复执行不会重复写入。
  5. 回退：只停模型步骤时去掉 `POLICY_MODEL_STAGES_ENABLED` 并重启；全部停止时再去掉 `POLICY_PILOT_ENABLED`，存档与目录扫描停止，说明恢复为暂停文案；已存条款和对照保留。
- **结构化**：`core/provisions.ts` 是纯函数（中文第X条/之一与编章节、西语 Artículo/Art. N°/bis/序数词/único 与 Título/Capítulo/Sección、英文 Article/Section N 与 Part/Chapter，附件/附录/ANEXO/Annex 另起编号空间；下一条接着上一条往下数的，那一行只是提到附件（“应当提交：附件1：申请表”），“附件 某某办法”这样中间只隔一个空格的、写在括号里的、句号结尾的，要下面的条又从第一条数起才算，“附件所列……”“Anexo I de la presente”这样接着说下去的一句话不算；以引号开头的修改文本和小写引用不算新条款；条号跳了几号、而跳过的那几号紧跟在它后面的，是别的法的条文或者认错的条号，也不算）。对齐先按全文相同的条款做锚点（LCS），其余按条号与文字相似度单调配对，分为新增、修改、删除、未变；修改的条款给出中文逐字、拉丁文字逐词的差异（Myers 差异算法，再做语义合并）。`core/provision-store.ts` 在 `policy.acquire` 取得原件后、公开前，把当前修订的条款按现行配方（`PROVISION_RECIPE`）存进 `policy.revision_structures` / `policy.revision_provisions`；扫描件在识别出文字之前不切分、不存（存过的结构不再重做）。工作流在模型阶段关闭时停在 `acquire / structured`，按来源复查周期继续存档。
- **公开与读取**：`publication/policy-provisions-project.ts` 只在来源允许公开原文全文时，把条款投影到 `publication.policy_provision_sets` / `publication.policy_revision_provisions`（按原生修订）。`compare.ts` 提供 `GET /api/site/policies/{id}/compare?from=&to=`（`from`/`to` 为版本记录里的公开修订 ID，省略时比较当前版本与上一份不同的同语言版本），读取时逐次核对公开资格和原文阅读许可，结果在进程内按两边条款哈希缓存，不落库、不调模型、不写库。网页在法规页加“逐条对照”一节（`web/features/PolicyCompare.tsx`），版本记录页的历史版本带“与当前版本逐条对照”链接。
- 生命周期事件沿用现有 `dates` 与 `legal_state`（公布、施行、截止、废止各带原文证据和已发生/计划），本次不新增 `lifecycle_event` 表；新来源适配器（中国 5 个机关、阿根廷公报与三省）由 Codex 按设计第 6 节第 2、3 步接入。

## 收录门槛：正式公布的法律文书，中国和阿根廷另收草案（TASK-0576、TASK-0664）

- **来源**：`industry/policy-sources.json` 每条都写 `publisher_kind`（official_gazette、legislature、government、ministry、regulator、court、official_law_database），`industry/policy-sources.ts` 加载时拒绝缺失或其他值。RU-002 的采集入口是私营法律数据库，改为 `reference_only`、不采集。新闻来源（`industry/sources.json`）与法规来源编号、入口互不重叠，法规来源由种子写进 policy 线（测试锁定）。
- **法律文书判定**（`backend/core/instrument-gate.ts`，纯函数，不调用模型；词表 `industry/policy-instruments.json`）：`classifyInstrument({title, number, issuer, text, documentType, language, jurisdiction})` → `kind`、`nature`、`final`、`mining`、`particular`（只管一家企业）、`change`（amendment/repeal）、`reason`、`publishable`。依次判断：中国、阿根廷的草案（词表 `upcoming`：征求意见稿、草案、送审稿，proyecto de ley、proyecto de decreto，把草案送交征求意见的决议；`reason` 为 `upcoming`，和矿业有关才收）→ 其他未定稿或预告（consulta/audiencia pública、首条为 Convócase…、拟、即将、Proposed rule、Bill，和别国的草案）→ 公告启事（edicto、licitación、sociedad、批复、名单…）→ 文书种类（来源登记的类型、标题、文号、像文书的正文开头，取最先出现、最具体的名称；“指导意见”“实施意见”“紧急通知”“补充通知”和别的通知、意见一样要有正式文号，对某一个项目的“审查意见”“答复意见”不算；“应急管理部令（第21号）某某标准”这样令写在前面的也算令）→ 人事与个案（Desígnase、首条“Otórgase a la empresa…”、任免、表彰、行政许可决定）→ 矿业相关（矿业机关：标题、发布机关或签署句“EL SECRETARIO DE MINERÍA RESUELVE”；标题矿业词；正文强矿业词或至少两处矿业词；YPF、矿泉水等先剔除）。阿根廷文书的“第一条”只认“RESUELVE:”“DECRETA:”“sancionan con fuerza de ley”后面的那一条：理由部分常常引用别的法的第几条，以前会被认成它自己的第一条，人事任免、单个许可就漏过去了。第一条里写着公司税号（CUIT）的，算只管一家企业。
- **发布前执行**（`publication/policies-publish.ts`）：判定在写入任何版本（基本事实或完整解读）之前。不通过：不写版本，`publication.policy_documents.automatic_excluded=true`，原因写入私有列 `instrument_gate_hold`（迁移 `publication/202611071300_policy_instrument_gate.sql`，只增列），审计动作 `policy.instrument_gate.hold`；同一答案重试不重写不重审计。之后判定通过只解除判定自己设的隐藏（`policy.instrument_gate.release`）；经核验的模型排除接管时清掉判定记录，人工撤回不受影响。工作流记为 `acquire / not_instrument`，继续按周期存档复查，不进入任何付费阶段。正文取自该修订已缓存的提取结果（`core/provision-store.ts readCachedPolicyText`），不重新抓取。
- **基本事实的程序信息**（`publication/read-facts.ts`，网站和考试都从 `publication/edition.ts` 出页面）：通过判定的条目写入法律性质、制定阶段（依据写明“程序判定”“程序从原文抽取”），日期和关系都附原文引文和它在第几条（来源允许摘录时显示引文）。
  - 阿根廷（`core/ar-lifecycle.ts`）：国会通过（Sancionada 或 “Dada en la Sala de Sesiones… a los … días”，西语数字词也能读）、行政颁布（Promulgada、Promulgada de hecho，或随法律刊出的颁布法令）、签发（文首地点与日期）、公报刊登日期（来源日期，国家公报取单件地址中的日期）、施行（原文写明的“a partir de su publicación / del día siguiente / el 1° de enero de 2027 / a los 30 días”；没写的按《民商法典》第 5 条推算为公布日后第 9 日，标“推算”，不标已施行；只管一家企业的决定不推算，写明一般从通知企业时起生效）。
  - 中国（`core/zh-lifecycle.ts`）：成文日期、“自印发/公布之日起施行”、“自某年某月某日起施行”、有效期几年（到期日是推算的，怎么推的写在 `basis`）、意见截止和怎么提。
  - 推不出日期的照原文的说法写进待核实事项（“生效时间：……，原文没有写具体日期”），不猜。草案没有效力、没有施行日：它自己写的施行安排只作“草案里写的施行安排”。
  - 修改/废止对象（Modifícase/Sustitúyese/Derógase… Ley N° X、Decreto N° Y/年；中文“关于修改《X》的决定”、同时废止的文件）记为 `relationships`；阅读时 `relations.ts resolveCitedTargets` 只在同一法域恰好一份现行文书的种类、号码与年份（或中文名称）一致时链接，否则保留文号文字。草案和同一个地方、同一个名字的正式文件由 `laws/from-policy.ts sameRule` 互相连上，各留各的页面。
- **读者端**：`web/features/lifecycle.ts argentineStages` 给出阿根廷路径：Ley 为 国会通过（Sancionada）→ 行政颁布（Promulgada）→ 公报公布 → 施行；Decreto、Resolución、Disposición 为 签发 → 公报公布 → 施行；之后是已知的修订，废止为终点。每点写日期，推算的施行日标“（推算）”，未来日期标“（计划）”。其他法域仍用原来的阶段条（现在通过判定的文书都标“已公布”）。中英文词条在 `apps/web/app/i18n/phrases.ts`。
- **清理已公开内容**（Codex 上线后在 worker 环境执行）：`node scripts/policy-regate.ts`（只统计：按来源、种类、原因计数，附 10 条样例）→ 核对后 `--apply`（隐藏不通过的，解除现已通过的判定隐藏；不删除版本，跳过人工撤回；存档里已经有更新的一版、那一版又没有页面的也跳过，记在 `skipped.newerText`，并叫醒它重看，由公开这一步照现在的文字判）→ 需要撤销时 `--restore`（只解除判定设的隐藏）。

- **法规初筛**（TASK-0921，`backend/domain/triage.ts`，提示词 `industry/prompts/policy-triage.md`，模型用途 `policy_triage`）：模型阶段打开时，每个存档修订先过上面的关键词判定；结构性拒绝（公告、人事、认不出种类、缺文号、别国的草案）照旧不花钱，其余的（包括中国、阿根廷的草案，和矿业方面的个案决定：批准一个大项目享受优惠，分量不比一条规定轻）花一次调用判 `mining_instrument` / `not_mining` / `not_instrument` / `uncertain`、重要程度 1～5、中文标题、一句话和主题。引文在请求自己的段落里逐字核对，核不上或格式不对记 `uncertain`，同一修订同一配方不再买第二次（`policy.triage_results`，迁移 `policy/202612081500_policy_triage.sql`）。答案只替换关键词对“与矿业有关”的判断（`gateWithTriage`），隐藏走同一个 `instrument_gate_hold`，记录里的 `recipe` 带 `policy-triage-` 开头的配方名，可按它找出并撤销；`uncertain` 沿用关键词结论。流水线：acquire → triage（不等半价时段）→ 公开基本事实 → 重要程度 ≥3 才进 fulltext / interpret（仍只在半价时段），判“不是”或重要程度 <3 的停在 `acquire / triaged`；没有答案（初筛没跑）或 `uncertain` 照旧进完整解读，不因初筛判不了而丢解读。公开投影读该修订最新的答案（不限配方），改提示词后不会整体退回关键词判断；`policy-regate.ts --apply` 在开关打开后同样按初筛答案判，不会撤销它。从没公开过的文书等初筛答案再公开；已公开的在答案出来之前保持原样。初筛配方并入处理配方，打开开关后现有文书由复查自然补上初筛。只对全文用途获准的修订做（没有许可的只按关键词）。**先影子后生效**：`POLICY_TRIAGE_ENFORCE`（`pilot.ts`，默认关）关着时初筛照常运行并存表，公开投影完全不读它（公开与否、标题、卡片只按关键词门槛，文书照旧在 acquire 公开，初筛排在之后；唯一差别是完整解读只给重要程度 ≥3 的）。`node scripts/policy-regate.ts --triage-shadow`（只读）列出打开后会隐藏、会放行的条数与样例；通过条件见 TASK-0920 第 3 节。上面“答案替换关键词判断”“等答案再公开”都只在开关打开后生效。
- **新闻反查官方原文**（TASK-0923，`backend/pipeline/news-originals.ts`，不调用模型）：法规信源的目录只扫最近几页，扫不到的原件会漏。每轮 `policy.pipeline.sweep`（采集未暂停时）按 `publication.news_links (updated_at, article_id)` 游标读最多 500 篇已读好外链的报道（`readNewsLinksAfter`；不按报道公开状态过滤，因为报道之后才公开时外链时间不变、游标已越过它，而原件本身另有信源规则、许可、身份核对和门槛把关），每篇最多 20 个链接；链接被某个已启用、带自动化配置的法规信源的 `officialRole.singleObjectPattern` 认出，且该信源当前许可对此地址的 fetch 与 store_metadata 都是 allow，就经内容模块记为该信源的材料（`article_discoveries.via = news_link`；已有的同址材料只多一条发现记录，`upsertMaterial` 对 news_link 不改标题、不产生修订），并立即排进 acquire。目录管理的信源里，这类材料不在目录中也算当前（`materialDiscoveredVia`）；取得原件时照常核对身份规则，之后照常过关键词门槛和初筛，新闻本身不进法规栏。游标与计数写在 sweep 的 `job_runs.result.news`（暂停时保留游标）。`POLICY_NEWS_TIPS=off` 单独关掉这一步（默认开，TASK-0924）：法规线只把资讯线的网址当线索，不带入新闻的文字或判断，关掉后其余照常。

## 读原件（TASK-1062，`backend/pipeline/reading/`）

存档的每个文件都变成段落和表格；读不了的部分用读者看得懂的话说出来，页面的“尚待明确”照着显示。全是纯函数，不连数据库、不上网；只有 `extraction.ts`（存、取结果）和 `recognition.ts`（付费识别）例外。法规考试用同一套程序读题卷里的原件。

- **`document.ts` 管一份文书**：正文要么全读到，要么停下；附件读不了就说明白，文书照常往下走；还没取到、还没识别的附件先等着。正文提到几份附件（`annexes.ts`，只数文书自己的附件）、信源的附件规则挑出几份，和手上的对不上就写“正文提到 3 份附件，本站只取到 1 份”。哪个文件是几号附件，只看它自己怎么说：链接上的字、开头的标题、每页的文件号；附件自己的链接没取到就一定写明，别的文件不能顶替，通知自己的 PDF（`likeness.ts` 按成段的原文认）不算附件，“政策解读”“起草说明”“宣传手册”“附件1的说明”“Guía”“Anexo I (resumen)”这类讲解也不算，除非文件自己的标题或文件号说它就是；“附件1编制说明”通常就是附件1的标题，旁边另有一份也叫附件1的才当成讲解。**规定在附件里的**（`annexed-rules.ts`，TASK-1064）：正文只是印发、批准某份附件，或者拿它征求意见，或者把税率、收费、限额、具体要求、修改了什么留给它写，而那份附件没读全，就只出基本信息，第一条提示写明“具体内容写在哪一份里”，不做解读（BR-POL-12“原件完整门”）；表格、样式这类要填的，和别的附件没读到，只写明缺哪份。
- **网页（`html.ts`）**：裸文字、嵌套样式、空段都成段落，表格和清单整块保留，图标、按钮、占位小图不算内容；正文里的图片当附件识别。信源可配 `omitSelector`，去掉正文框里的相关新闻、分享条。
- **PDF（`pdf.ts`、`layout.ts`）**：按版面位置还原成条款，去掉页眉、页脚、页码和行尾连字符，有框线的表格保持行列，分栏的先读完左栏再读右栏；横放的页按横放读；没有文字层或以图为主的页转去识别。一页上还有横放、倒置的字，或者大片是画出来的图，照样写明没读。
- **扫描件、图片、Word、幻灯片（`recognition.ts`、`recognised.ts`）**：发给 DeepSeek 的文档识别接口（`packages/backend/src/providers/deepseek-ocr.ts`），用它的两种读法各识别一次，结果按文件哈希存进 `policy.file_recognitions`，几份文书共用一个附件也只付一次。官方价每千页 1.5 元，读两遍是每千页 3 元；24 小时内最多 2,000 页（`RECOGNISED_PAGES_PER_DAY`，两遍都算，最多 3 元），单份最多 200 页。结果还不知道的请求按它最多能有的页数算进当天：PDF 和图片按 200 页；一份 Word 有几页，读完第一遍才知道，所以它按一整天算，在读的时候、或者读到一半断了线，别的请求都等它。超过上限的只可能是当天最后一份，超出的也只有它自己的长度。初筛之前只识别正文，判定和矿业有关以后才识别附件；识别完用存档的原件接着往下走，不重新下载。
- **识别不成的**：接口明说读不了的（加密、损坏、太长、太大、不收）只问一次；超时和看不懂的回答隔 6 小时再试，最多三次。其余的拒绝（5xx、401、402、403、404、408、409、429、451）看不出是这份文件的事还是账户、接口的事：这一份排到后面，隔 1 小时再试，先读下一份，连着两份都被拒，这一轮就停。拒满 24 次，而且其中至少三次的前后一小时里别的文件读得出来，才算是这份文件的事，写明“一直没能读出来”。
- **两遍互相核对**：识别会漏掉整条，也会把错字写得和对的一样有把握，所以每份读两遍，`agreement.ts` 选较好的一遍做底。`signs.ts` 把文字变成能比的字、数和条号；`landmarks.ts` 先找两遍肯定都有的行，把全文分成小段，`align.ts`（`lay.ts`）只在同一小段里逐字对，`moved.ts` 认出分栏、页眉这样整块挪了位置的；`lines.ts` 判断两行是不是同一行，`counterparts.ts` 找出一句话在另一遍里的另一种读法，两遍分段不同、一遍读成表格、先后不同都照样找；`merge.ts`（账记在 `sheet.ts`）把另一遍多出来的条款和表格行放回原位：按句子放，一段中间漏的放回那两句中间，漏的是一条的开头就连条号一起放回去，剩下的几款才不会算到上一条名下；两遍在同一处各漏了几行的，`clauses.ts` 按条号排出先后。每一条（“第X条”“ARTÍCULO N”）都另起一段，整页被认成一大段的也按条号拆开（`articles.ts`），因为切条款（`core/provisions.ts`）只认行首的条号。提到别的条不算新的一条：条号要接得上前一条，写在一句话结束之后，写法和前面几条一样，后面跟的是条文，不是“的规定”“明确了”“de la Ley”；引号里面的也不拆。拿不准就不拆：少拆一条，条号还在原文里；错拆一条，后面几条都排到它名下。附件的条从头数：附件、章节的标题和条连成一段的也拆开（“附件：某某办法 第一条”“ANEXO I REGLAMENTO CAPÍTULO I. OBJETO. ARTÍCULO 1°.-”），附件的条不算到正文名下。附件是不是真的开始，看后面几条接着谁数：接着这一条数（第一条、第二条……）才是开始；接着正文上一条数的，这里只是提到附件或者附件的某一条（“按照《某某办法》附件1第一条执行”“详见：附件1。”“la Resolución N° 12 ANEXO III”）；分不出接着谁（正文只有一条，或者后面没有条了）时，标题要独占一处、带着名字，或者这一条写得和正文的条一样（“ARTÍCULO 1°.-”），才算开始。附件的名字里可以自己提到某一条（“《某某条例》第十条实施细则”）。“附件1”后面跟的是名字（“中央财政……办法”）还是一句话（“中的标准……”），字表只有一处（`core/provisions.ts` 的 `ZH_GOES_ON` 到 `ZH_LIKELY_GOES_ON` 几个常量）。认错的代价不一样，所以分两档：把名字当成一句话，整份附件会并进正文最后一条，所以切条款、拆段、跨页接句子（`layout.ts`）时，只有肯定是一句话的（“附件1中的”“附件1和附件2”）才不当标题，列不全的名字一律当名字，而且每个词都写到能肯定为止（“为准，”，不是“为准”：“第一条为准确掌握……”是条文），加词先查词典里有没有更长的词也这样开头；认图表标题（`captions.ts`）、文件自己说是几号附件（`annexes.ts`）时认错不要紧，再加上多半是一句话的那些词。跨页、跨行时先看前面那一行说完没有：停在“按照”“以及”或者顿号上的，后面的“附件二”是在接着说；停在动词上的不算（“本表由企业填写”就是一张表的末行）。这里也是宁可断开：断错了只是一句话分成两段，接错了就少一份附件。章和附件的标题下面紧接着的条，标题再长也另起一段。同一条两遍认成两个条号的，看哪个和前后几条接得上：接得上的放行首，另一种读法前面加“… ”，两种都列、都不引用；两个都接不上的，整条存疑。
- **不一样时怎么办**：两遍的字不一样，就两种读法都列出来，不替读者选（`wording.ts`）。“报检/拒检”“omisión/emisión”长得像，只说明有一遍看错了，说不出是哪一遍，也没有哪张词表列得全，所以不靠词表判断。不可能是另一个词的才当成同一句：印出来一样的字母（l/I/1、rn/m、cl/d）、冠词和“的”“了”多一个少一个、“釆/采”“曰/日”。另一种读法标 `again`，只列不一样的那一句，不整段重复；两句都记进 `disputed`：读者看到“两遍识别不一样的地方，两种读法都列了出来”，程序不从那里取日期，解读引用到它的那一条丢掉。有没有疑问看位置，不看整句像不像：逐字对齐以后，同一个位置上两遍都有字又对不上，两边就都存疑；条号相同的是同一条；先后颠倒的，在同一页和前后一页里找读起来像的那一句。同一处两遍各有一行对方没有的，长短又差不多，分不清是一行的两种读法还是各漏了一行，也是两行都列、都不引用；只有一遍有、另一遍那里什么都没有的，是另一遍漏了，补回原位，字可以引用。两遍各漏了几行、又说不清其中一行归哪一条的（“（一）”上面可能是第三十条，也可能是第三十一条），照样放进去，但不引用；同一句话一遍挂在这一条下、另一遍挂在那一条下的，两条下都列、都不引用。识别得越差，列两遍的句子越多，能引用的越少；真文件上占多少，上线以后才量得到。
- **数字**：数字、月份、百分比、写成文字的数和“附件二”“Anexo II”这类编号（`core/numbers.ts`，中、西、英）按同一套词表认，条和项的编号（行首的，或者跟在冒号、分号、句号后面的“（一）”）不算；两遍不一致的记进 `unsure`，同样取不出日期、撑不起结论；只有一遍有的数字也算不一致。PDF 自己的文字层和识别结果也这样对，字以文字层为准。两遍连字都对不上的页不采用，并说明是哪几页。
- **页边和图表**：页边的行（`edges.ts`）只有逐字重复或确实在数页的才去掉；图表标题、单位和注（`captions.ts`）不接进句子。已知还分不清的：页边单独一个数字或罗马数字，按页码去掉，也可能是上一句的最后一个数；三栏以上、每行又以长编号开头的页，和不到十来行的双栏页，偶尔把两栏读混；没有框线的三栏表，处罚一栏以小写字母开头时，有时被拆成几段；没有编号、也不以“图”结尾的表名（“矿区拐点坐标表”）还会接进句子；一遍按行、一遍按列读同一张表，同一格两遍又认成毫不相干的两个词时，标不出来（只差一两个字的能标）；两遍在同一处各漏了几行，其中没有编号、或者编号是“2.1”这种的，谁先谁后可能排反，归哪一条说不清的都已标明不引用。
- **读者看到的话（`core/extraction-parse.ts readingNotices`）**：先说没读的，再说机器识别的，最多四条，放不下的合成一条。压缩包、Excel 表格、文件里嵌的文件、大幅图片（可能是地图）都不读，会写明。
- **新读法不改旧结果**：配方名变了就另存一份；已经切好的条款不重做。老文书要等它再次进入全文阶段才按新读法读。

## 成本设计（Owner 2026-11-05：解读段不设预算上限，成本靠设计）

原则：能用程序确定的都用程序；模型只说“这次改了什么、影响谁”；引文、条号、数字和日期由程序核对。全部模型调用走 DeepSeek，只在其错峰时段发送（错峰按官方价目半价）。

- **全文翻译：没有许可的不买，买过的不再买（`domain/translation-memory.ts`）。**全文译文只在来源准许公开译文时才放得出来，所以没有这项许可的外文文书直接用原文解读，全文阶段不调用模型（TASK-1064；156 个来源里 150 个没有这项许可）。有许可的，请求只含语言和按哈希去重的原文段（`{sourceHash, format, source}`），不带标题、文号、段落编号，同一段文字在任何文书里请求字节完全相同；记忆键是“语言 + 提示词/配方 + 原文段的精确哈希”。新修订、其他文书或同一文书内重复出现的同一段，直接复用已付费且由真实回执证明的译文，复用后仍逐段重跑程序校验；只有新增或改动的段落才发请求。中文原件本身就是阅读文本，全文阶段不调用模型。
- **解读：一段一段问（`domain/interpretation-units.ts`、`interpretation-engine.ts`，做法在 `pipeline/interpretation/`，TASK-1064）。**程序先把各段按条号（第X条 / Artículo N / Article N）归入条款，每次约 16 KB 送去解读，每一段都问到。模型按固定的格子写：规定（名目、现在怎样、原来怎样、适用于谁、改的是哪份文件的哪一条）、义务（谁、必须/可以/不得/不用、期限、后果、条件、例外）、日期、要点、关系、项目、原文自己留着没定的事；每一条带 1～4 处逐字引文。程序读出的日期和改废作为已知事实交给它；这份文件自己哪天施行、有效多久、废止了哪些文件，各条里都不许写，只有概要可以照着已知事实说一句。原件换了版本，整份重新解读；只有名称、文号、机关、种类、程序读出的事实和每一段文字都和上一次核验过的一模一样，而且上一次没有没读成的段落，才整份沿用、不调用模型。**不再只问改动的条款**（原来的做法，2026-12-24 取消）：没改的那一条，说法常常靠别的条里的日期、例外或税率才成立，那边一改，旧说法就错了，却没人再看；考试考的也都是整份解读，新旧拼起来的那种没有考过。多花的很少：16 KB 以内的文书两种做法都是 4 次调用，最长的一份（约 160 KB）改一次约 0.4～0.7 元，一年没有几回。
- **核验：坏一处丢一处。**先由程序对（`check.ts`），对不上的丢那一条：
  - **引文**（`source.ts`）逐字在原文里：空格、引号、重音怎么写都行，长一点的引文多抄或漏抄一个冠词、一个“的”也认，差了别的字一律不认（“现有矿山”和“新建矿山”是两条规定）；两遍识别对不上的字不算；省略号两头不在同一句、后一头也不是条文开头的不认，那常常是把表格的两行接成了一句。
  - **数字、日期、单位、百分比**（`core/amounts.ts`）都在所引的那几句里。引文漏了同一句里的数字，只有这一条把那一句里同类的数字都写到了，才替它补上：只写其中一个的，说不清它说的是哪一件事。
  - **这份文件自己哪天施行、有效多久、收意见到哪天**（`own-days.ts`）只由程序说：说得一样的那半句不用引文，说得不一样的丢掉；别人的期限碰巧是同一天，也要自己有引文。认的是这半句由哪几类词组成（它的叫法、日子、年数、“上路”“管”“到期”这类词），不是哪几句套话。它自己的有效期不能借给别的事：原文只有“本办法有效期 5 年”，写不出“记录保存 5 年”。
  - **期限从哪天算起**（`counted-from.ts`）：写“办法施行后 30 日内”“公布后 30 天内”的，原文里那个 30 天也要是从这份文件施行或公布算起的；从签合同、收到通知那天算起的，写成这样就丢掉。看的是离这个数字最近的那句“自……之日起”“……后”，不是这一条里随便哪一处提到的事。
  - **废止或者修改了哪份文件**（`done-to-others.ts`）也只由程序说：程序没读出来的，所引的那一条没有提到的，或者程序只读出其中几条、它写成整份的，丢掉。不管用哪个词都算（“不再适用”“到此为止”“由本办法接续”），文件是用文号、书名号、简称还是“老规定”叫的也都认。中文标题也照这条核对，原标题自己写明废止、修改了谁的除外。同一个文号在原文里属于两个不同机关的（`core/shared-numbers.ts`），不给它配中文名字；写明是哪一家的、又说它被废止或修改了的，丢掉。
  - **数字说的是谁**（`whose-number.ts`）：先把原文拆成一行一行（`numbered-rows.ts`：条件和它管的那几句、清单的每一项、“分别”按次序配对、后一句省掉的话从前一句补上）。有这个数的每一行，都有另一行更合这半句说的对象、而那一行的数不是这个，就丢掉（原文大型矿山 1.5%、小型矿山 0.5%，写成“大型矿山 0.5%”）；“以上”和“以下”、“正职”和“副职”这样正好相反的也算另一行。只比得了中文原文；标题和概要不论原文是什么文字，都和留下的那些条比。
  - **说反的**（`turned-round.ts`）：原文“不得”写成“可以”，“可以”写成“必须”，原文没有禁止写成“不得”，只认说得死的那几种，设了条件、限额的不判。
  - 提到的文号原文里要有；“取消”要有这样的字眼。

  留下的再交 `policy_verify` 对着同一段原文判，每次最多 24 条：不是“支持”的（漏了条件、说得比原文宽、相反、把甲的数字写成乙的、原文没说）丢那一条。标题和概要只用留下的内容写，先过上面同样的核对，再由模型对着这些内容核一遍，没过就不用。丢了什么、为什么，存在运行记录里，后台“法规文书”页能看；没能解读的段落、丢得多的，页面写明。一份回复不成形时带着原因再问一次；整份一条都没站住才算不合格。程序分不出、留给第二遍核对的模型的有三种：西文一句话里有两个数字，各说的是谁；两处引文各说各的，被写成一件事；数字都对，说的事不对。故意把数字换成旁边那一行的来试，`whose-number.ts` 单独拦得住约一半；拿人工逐条核过的 490 条对的话来试（`industry/laws/`），没有误丢的。改这几道核对，先这样两头各量一遍再合。
- **分组：程序决定。**原来的 `policy_group`（逐组核对与归并摘要）由按条号归组取代；文书身份（法域 + 机关 + 文号等）和法规之间的关系目标（文号 + 官方链接）本来就由程序认定，不存在要交给模型的归组，所以 `policy_group` 不再调用（用途名保留以兼容回执）。
- **文字识别：同一个文件只付一次。**扫描件、图片和 Word 文件由 DeepSeek 的文档识别接口认出文字，按页计价，和错峰无关；默认不开。读法、互相核对和上限见下文“读原件”。
- **幂等：**原件未变不产生新修订，什么都不跑；所有付费步骤以问题的原话为键（提示词版本加上发给模型的内容，不含是哪一次存档、哪一版授权），同样的话已经买过回答的，只读不再买。存下来的解读记着是哪一套程序写的（`pipeline/exam/program.ts` 的 `interpretingProgram`）：还是这一套，就照当时告诉模型的事实原样重放；换了一套，事实重新读、模型的回答重新核对，只有问法变了的才再问，而且要等这一套考过线（`pipeline/exam/releases.ts` 的 `interpretAgain`，由考试的定时任务叫起）。
- **错峰（`packages/backend/src/providers/peak-hours.ts`）：**高峰为工作日 UTC 01:00–04:00 与 06:00–10:00（北京时间 09:00–12:00、14:00–18:00；中国法定节假日不单列，按工作日处理），其余时间（含周末）为错峰。全文、解读两个法规模型任务若在高峰被取到，不发请求，按原队列机制改为错峰开始时刻再执行；存档、结构化、公开、初筛和文字识别（价钱不分时段）不受影响。

预计调用次数（S = 正文字节数；英文/西文约 2 KB 一次翻译请求，每次最多 12 段）：

| 情形 | 全文翻译 | 解读 | 核验 | 归组 | 合计（示例） |
|---|---|---|---|---|---|
| 新文书，外文 | 0；来源准许公开译文的为 ⌈S/2 KB⌉，减去记忆命中 | ⌈S/16 KB⌉，加标题 1 | 每段 1（超过 24 条的多 1），加标题 1 | 0 | 10 KB 西文法令 4 次，约 0.05 元 |
| 新文书，中文 | 0 | ⌈S/16 KB⌉，加标题 1 | 同上 | 0 | 20 KB 中文法规约 6 次 |
| 修订（文字有改动） | 0；准许公开译文的通常 1 | 和新文书一样 | 和新文书一样 | 0 | 16 KB 以内 4 次 |
| 重抓未变 / 新修订但文字全同 | 0 | 0 | 0 | 0 | 0 次 |

翻译、解读、核验都在错峰时段发出，按官方价目为高峰价的一半。部署只需在 api 与 worker 中设置 `POLICY_MODEL_STAGES_ENABLED=true`（及已有的 `POLICY_PILOT_ENABLED=true`；`MODEL_CALLS_ENABLED` 默认开启，不要设为 `false`）；要读扫描件和 Word 附件再加 `POLICY_VISION_ENABLED=true`。详细解读要有资格才公开：法规考试过线自动发、不过线自动收回（`POLICY_EXAM_ENABLED=true`，TASK-1061，用法见 `docs/runbooks/exam.md`；还要 `POLICY_TRIAGE_ENFORCE=true`，因为考的就是初筛说了算的样子），或者 Owner 亲自抽检后按现行配方登记（`installPolicyQualityRelease`）。

读者端呈现（2026-11-07 线上核查后）：

- **读取层统一清洗**（`backend/reader-copy.ts`，列表、详情、版本记录、对照、报告、RSS、开放接口、MCP 都经 `read.ts` 取卡片和详情，所以只在这里做一次）：标题、原题、文号和机关名里来源遗留的标签与转义字符读作纯文本（`</br>` 在中文之间直接连上）；没有中文标题时投影写的“文书 <文号>”换成官方原题；来源时刻恰为当地零点的读作只有日期；主题名按产品七主题的正式名称；“本站取得修订 N（法定版本标签未核实）”读作“本站存档第 N 版”；“附件清单尚未完整”改为读者能懂的说法；“完整解读尚不可用”不再在待核实事项里重复。已存数据和投影内容哈希不变。
- **主题**：经营主题只随完整解读给出，基本事实文书没有主题。国家页按该国全部文书计主题篇数（每页 50 份读取，超过 1,000 份时退回逐主题计数），没有主题的文书列在网页自有的 `theme=none`“未归入主题”下（不进 API）；没有文书的主题收成一行。
- **详情只读本文书**：详情、版本记录和对照按 `detail` 方式读版本（正文只在数据库里数段数，不把每个版本的全文带出来）；政策脉络和关系只读与本文书有存储关系可达的文书，不再读全部现行文书；相关报道与关系并行读取。找出链接本文书官方地址的报道，`relatedNewsForPolicy` 查报道外链表 `publication.news_links`（发布时写入每篇报道正文里的明确外链，绝对 http(s) 地址、去掉 # 片段；按地址有索引），每次访问都按当前公开状态过滤（撤回立即生效），不再读报道正文，也不再在进程内缓存。外链尚未读取的报道（迁移时已有的报道在后台补读完成前，或正文刚改过）仍直接核对其正文，所以补读期间结果也完整。报道页的“相关法规文书”同样只按报道引用的地址查对应文书（`policyPublicRecordsByOriginalUrl`，按官方地址索引），不再读全部现行文书（TASK-0567）。
- **网页**：日期、语言名、国名、版本标签和标题经 `web/features/reader.ts` 统一取得；站内链接和表单用 `@amp/web/extension` 的 `Link`/`Form`，`/en` 下不会跳回中文页；法规汇总不显示修订号和修订导航，只在当前汇编移除了文书时写一行更正说明，旧的 `edition` 链接仍能打开并提示查看当前内容。

TASK0500：公开说明仅表达正文、附件、解读及资料覆盖的实际可读范围，不显示处理回执、配置、容量或采集失败明细，也不在暂停时承诺自动复查。读取历史公开版本时只转换已知系统诊断模板和匹配附件状态的旧提示；法条、人工自定义说明、历史记录和原始运行证据不改写。法规汇总保留覆盖不足提示与AI标识，既有覆盖数据字段不变，网页不再展示内部回执统计表。

本轮不扩建法规业务、不接新模型。采集与模型处理已按Owner决定暂停，入口和已发布阅读保留。server注册法规公开读取接口、既有处理队列及三个定时任务，队列名/重试/并发/出刊节奏保留；国家地区查询留在通用站点入口，继续服务新闻筛选。模块队列通过统一worker注册器校验名称后安装，运行时仍执行原有暂停/许可/版本校验。read、reports、language与relations拥有法规公开列表/详情/正文/版本/报告、语言选择与关系投影的实际实现，旧publication入口只兼容转发。core拥有原件存档与版本、条款切分、文书判定等确定性代码；domain拥有原始资料采集、正文提取、解读、证据与处理状态；provider、jobs和publication拥有既有模型适配、任务及发布/报告实现（分区见上文“代码分区”）。处理状态直接从本模块读取，相关新闻经引擎具名只读入口取得；许可、现行修订和公开完整性仍在每次读取时核验。旧核心路径仅保留已登记消费者需要的兼容转发；质量资格到期提醒、回执放行后的任务恢复和信源对账的原件计数已经由server经扩展挂口（`alerts`、`on.receiptReleased`、`sourceEvidence`）交给引擎，引擎里剩下的两个转发（`packages/backend/src/policy/fallback-quality.ts`、`packages/backend/src/policy/model-evidence.ts`）只服务备用模型准入，待旧模型步骤删除时一并收掉。

目录新增或变化材料经on.materialDiscovered在同一事务交接，本模块使用实际policy.acquire队列定义与原directory单例键安排后续处理；重复任务视为已接收，无模块接收或入队失败不能提交材料应用结果。定时、手工收集与最终暂停规则保持。

法规工作流轮询按采集、处理、公开三个控制分别筛选到期阶段，并在批次上限前排除暂停阶段，避免其挤占其他允许阶段的名额。采集暂停或采集环境开关关闭时不发现新工作流，成功轮询沿用上次发现游标；明确恢复后从原位置继续。只暂停处理仍可采集，模型调用总开关关闭时不安排全文、视觉和解读阶段；既有已入队任务仍由执行端二次核验暂停、许可与材料版本。该入口不改变资讯线控制。

## 试点信源（2026-12-23 复核）

试点范围按法规线重启设计第 5 节，2026-12-22 Owner 又定了四个：国家矿山安全监察局，阿根廷卡塔马卡、圣胡安、门多萨三省公报（TASK-1063）。每个来源的 robots 与许可结论写在 `industry/policy-sources.ts` 的 `POLICY_PILOT`；Owner 156 条清单之外补的来源放在 `industry/policy-sources.json` 的 `pilot_additions`（编号 `CN-P01` 式），与清单一起初始化、启用。各来源怎么空跑、怎么换上新配置、怎么启用，看 `docs/runbooks/policy-sources.md`。

| 来源 | 从哪里取 | 附件 | 单件页最早多久复查 | 状态 |
|---|---|---|---|---|
| CN-002 国务院文件与行政法规 | 中国政府网“最新政策”官方 JSON（条件请求），收 `/zhengce/content/` | 正文里链接的 PDF、Word、WPS、OFD、Excel | 7 天 | 已核对 |
| CN-004 生态环境部令 | 列表页 `/zcwj/bwj/ling/` | 同上 | 7 天 | 待服务器核对 |
| CN-P01 应急管理部规章（含煤矿、非煤矿山安全） | 列表页 `gz11`（条件请求）；首次公布的部令编号作文书，最近一次“公布/修订”记录作版本 | 同上；有的规章正文只在附件里 | 7 天 | 待服务器核对 |
| CN-P02 国家矿山安全监察局 | “征求意见”“通知公告”两个栏目；案例通报、名单、公示、检查情况通报按标题不收 | 正文里的附件（`./W0…`） | 7 天 | 待服务器核对 |
| CN-003 自然资源部 | 列表页（已有），缺单件页身份配置 | — | — | 开发环境连不上，须服务器取样补配置 |
| CN-005、CN-007、CN-010 新疆、云南自然资源厅，中国地质调查局 | 各自列表页 | 正文链接的文件；CN-010 的 robots 禁止取 doc、pdf，只读网页正文 | 7 天 | 已核对 |
| CN-001 国家法律法规数据库 | 不采集：robots 禁止 | — | — | blocked |
| AR-001 阿根廷国家公报第一部分 | 当日列表页；一个工作日约百件，什么题目都有 | 页面脚本里的附件编号，向 `/pdf/download_anexo` 提交表单取；只对写到矿业、RIGI 的文书取 | 30 天 | 待服务器核对 |
| AR-007 萨尔塔省公报 | 当期列表页（只列当期） | 正文链接的附件，在同一公报的另一个主机上 | 30 天 | 已核对 |
| AR-008 胡胡伊省公报（对照） | WordPress REST 目录整轮 | 无 | 30 天 | 已核对 |
| AR-010 圣克鲁斯省公报立法栏目 | 全站 RSS 里只留立法类 | 无：附件并在正文后面 | 30 天 | 已核对 |
| AR-011 门多萨省公报 | 公报网站自己的接口：当期首页给出期号，目录和单件都靠提交表单；读者的“原文”链接指向它公开的 PDF | 单件页的附件；只对写到矿业的文书取 | 30 天 | 待服务器核对 |
| AR-P02、AR-P03 卡塔马卡省、圣胡安省的法律和法令 | 阿根廷司法部法规库 argentina.gob.ar/normativa，今年和去年的法律、法令名录；比省公报晚约 3 到 5 周，没有部门决议 | robots 禁止取文件，所以没有附件 | 7 天 | 待服务器核对 |
| AR-005 卡塔马卡省公报 | 不采集：连 robots.txt 都要过人机验证，不绕过；由 AR-P02 代替 | — | — | blocked |
| 圣胡安省公报 | 不采集：每期只有整期扫描件，按期切成一份份文书须另开任务；由 AR-P03 代替 | — | — | 未登记 |
| 国家标准、GISTM、ICMM | 不采集，人工登记；只存元数据与官方链接（ICMM 只许链接首页） | — | — | reference_only 或待核对 |

- **身份字段**：文书身份（标题、标记、文号、版本）由 `titleSelector` 等选择器和 `policyProfile.fieldPatterns`（带一个捕获组的正则）从官方页面取出，`core/identity-fields.ts` 一处读取，取得、空跑和考试用同一份代码。空白的文号格退回“来源+URL”。
- **读者看到的标题、文号、发布机关、种类**（`core/printed-facts.ts`）：来源用 `policyProfile.printed` 写明这几样印在页面哪里，从已存档的页面当场读出。国家公报、门多萨公报这类来源一天登几十个机关的文书，以前发布机关一律写成公报局。它不改存档的身份：改 `printed` 不产生新修订，不重做解读，公开内容在下一次复查时跟着变。外文机关名的中文写法在 `industry/policy-issuers.ts`，查不到就照原文。文书门槛、初筛和解读模型看到的是页面自己的写法。
- **要填表单才给的页面**（`packages/backend/src/sources/form-address.ts`）：配置里的 `forms` 列出表单地址；`表单地址?字段=值` 就代表那一页，身份、许可、存档、复查都用这个地址，读它时改成提交表单。读者点开这种地址什么也看不到，所以链接改到 `printed.link` 指的公开文件，没有就到来源登记的官方页。
- **附件和正文里的图片**跟着正文一起取（`core/annex-links.ts`、`pipeline/reading/document.ts pageFiles`、`domain/acquire.ts`），一份文书最多 `maxResources` 个。取不到的先等三天（从第一次没取到算起），每天再试；还不行就写明缺哪一份，文书照常往下走，之后补到了再更新。超过大小上限的不等，直接写明没读。`filesOnlyIf` 让什么都登的公报只取写到矿业的文书的附件，其余写明没取。来源以后学会了找附件，早先存档的文书也会补上。
- **增量与省钱**：`json_list`、单页 `web_list` 列表带上次成功入库响应的 ETag/Last-Modified，304 时不解析、不入库（配置变化或跳转到别处时重新完整读取）。单件页复查时，若标题、标记、文号、版本、正文文字、链接的指纹和附件的字节都没变，就沿用原修订，不产生新的提取、条款或公开版本；网页里的生成时间、nonce 等变化不制造假修订。
- **复查越来越稀**（`domain/automation.ts recheckMinutes`）：处理完的文书隔“自身年龄的一半”再查，最早不早于来源的 `recheckMinutes`。公报每天新增几十件，要是都按固定周期一直查下去，会占满网站允许的次数。没取到的页面几小时后再试，间隔同样越来越长；还等着附件的每天查一次，页面自己偶尔取不到也一样；网站一时不应答的，隔这一趟已经等的时间的一半再问（`jobs.ts policyRetryAt`），最久隔一天；换了新配置、许可换了版本或换了新配方，每份只叫醒一次，一天之内本来就要复查的照原来的时间。

## 后台控制（TASK-0610）

后台“法规文书”页（`/admin/policies`）列出已有公开记录的文书，可按标题或编号查找。Owner 可以对单份文书做两件事，都必须写原因并记入审计：

- **下架 / 恢复公开**：读者端每次读取都看 `withdrawn`，下架后立即返回“已下架”，列表、脉络和报告里不再出现，不需要重新发布。
- **暂停更新 / 恢复更新**：`publishing_paused` 为真时，这份文书的新版本不发布，读者已经看到的内容保留。

**读者看哪一版**（`read.ts shownRevisions`，TASK-1065）：最后公开的那一版，“当前可读版本”也指它。官网改了字、换成了另一个文号或版本，存档里先有了新的一版，还在排队、等半价时段、等模型，或者有人停着它，读者照旧看原来那一页；只有公开这一步（`publication/policies-publish.ts`）会换掉它，官网又换回从前的文字也一样。页面只在这几种情况下消失：人工下架、判定不该收、许可不许公开、来源的清单里不再有它。许可每次读取时按现在的算：不许引用原文了，页面上的引文和附件清单当场就没有（日期在原文里怎么写的那几个字算事实，照旧）。两个网页是同一份文书的，各换各的。

整条法规线的暂停仍在后台“运行控制”里（`lane-controls`），不在这一页。
