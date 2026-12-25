# 发布制品与恢复版本保留

Owner于2026-10-12授权维护当前及必要回退版本，2026-10-19补充按原始证据核验容量、恢复和质量后再清理。以下新流程仍须取得最终提交的完整验证、正式部署及实际验收记录；代码存在不代表生产已采用。对应部署运维规格3.4；稿件、法规资料、数据库卷和历史账本不在自动清理范围内。

## 同一制品发布

既有非生产执行器完成准确SHA的Docker完整`make verify`后，`deploy/release_artifact.py pack`导出回执中实际参加演练的`normalImage`，不另建候选镜像。工作流只保存`source.tar.gz`、`image.tar.gz`、`verify-receipt.json`、`release-manifest.json`四个文件，保留七天。导出与上传属于同一个必过作业；失败不能进入发布。PR最终提交与合并main分别核对完整回执，生产使用最终main的制品。

从对应成功作业核对完整SHA、Git树和清单哈希后，正式入口接收六个参数：

```bash
bash "$VERIFIED_SOURCE/deploy/production-release.sh" \
  "$SHA" "$BUNDLE/source.tar.gz" "$SOURCE_SHA256" \
  "$BUNDLE" "$MANIFEST_SHA256" "$TREE"
```

`VERIFIED_SOURCE`须为已核对提交的源码根目录，发布脚本及其相邻校验工具来自同一提交。生产复核文件字节、完整回执和镜像绑定，导入后核对Docker解析的镜像身份、配置摘要、层及平台。清单哈希必须独立取自已核对的CI记录；哈希校验不构成签名验证。具体制品字段见[验证入口](../../scripts/verify/README.md)。

Docker29可能仅按OCI清单摘要登记导入的镜像，配置摘要不一定可直接查找。配置查找失败时，从同一字节校验通过的镜像包读取唯一、大小受限的OCI清单描述符，核对描述符摘要、大小及配置绑定，再查找该不可变镜像身份；平台、全部RootFS层和实际导出配置仍须核验。多候选、嵌套清单、链接、重复字段或成员以及包变化均拒绝，不扫描其他镜像或猜测标签。

导入镜像、解包源码和保存旧程序均在停止worker之前完成，生产不再构建候选镜像。依赖安装层先复制锁文件及各工作区清单，再复制源码；复用收益以同一构建器的缓存命中记录为准，临时CI任务间不承诺共享缓存。

## 健康端口与维护单元

正式发布的前驱、候选、回退健康检查和切换后页面检查，均从 `docker compose port web 3000` 读取实际的宿主机回环地址；维护器从现役 web 容器读取同一映射。容器内目标端口仍为 3000；宿主机 `PORT` 可以变化。空值、非法端口或多重映射会停止检查，不回退到写死的端口，也不经过代理或公网转向。

正式发布安装维护脚本时，仅在内容变化时以 0644 安装 service/timer，至少一份变化才重载单元定义，不额外启动一次清理或改变 timer 的启用状态。与同段维护脚本一致，业务回退有意保留这些在切换前安装的维护单元。service 可选读取 `/etc/aimine/release.env`；文件缺失时仍沿用默认目录，文件由部署负责人管理，本工具不创建或填写。改目录时，操作者 shell 与该文件两处都要改；目前不会自动交叉核对。质量 pending、既有发布锁、容量门槛与必要回退保护保持有效。

## 容量与恢复点

`deploy/release_capacity.py`在导入前和数据库备份前各检查一次。两阶段均要求 `MemAvailable` 至少 1 GiB，各文件系统在预计新增峰值之外保留 7.5 GiB。磁盘、inode或内存不满足时，在暂停worker前退出。

估算使用本次制品大小和最近完整备份文件大小；旧备份另加25%规划余量，不能当作增长率或新备份的上限。同一文件系统按各阶段峰值取最大值，已经落盘的压缩输入不重复加入；备份前重新采样时不再计入已导入镜像和已生成程序归档。最近一份恢复点来自自动更新时没有程序归档可量，改按本次镜像压缩包的两倍加源码包估（TASK-1050）。Docker共享层不推定为可释放空间，实际峰值仍须由每秒资源记录与发布阶段日志复算。

每次尝试使用独立的备份、暂存和证据路径，失败记录保留。`recovery-point.json`把尝试发布的版本、前一运行版本及镜像、程序归档和数据库备份对应起来；目录名中的候选版本不是该备份所恢复的版本。新生成的角色程序归档只有逐字相同时才共用硬链接，各角色恢复路径保留；不同程序覆盖继续分别保存。计算实际占用时按设备和inode去重。

隔离恢复须实际导入数据库，并配合对应镜像及必要程序覆盖验证读回和启动，记录时间、命令、输入哈希与结果。归档列表可读、哈希相同或清单中的成功声明均不足以证明可恢复。当前及必要回退的映射未核实前保留全部相关资产。Owner于2026-10-21明确：发布只保留现役和两个必要回退；**2026-12-06 改为只保留现役和一个回退（TASK-0792，生产盘不够放第二个回退的恢复点）**，日常同盘备份保留最新有效一份；不为窗口外旧版本继续扩建恢复方案。滚动清理规则见下文。

## 维护准入与范围

`deploy/release-retention.py`默认干跑。首次用经核对的完整`sha256:`镜像ID作为`--seed`（只给一个：上一版；给两个会被拒绝）；之后从`/var/lib/aimine-maintenance/state.json`读取历史，必须有当前加一个必要回退版本（TASK-0792 之前是两个；旧状态文件里的第三版自动落到窗口外）。全部容器引用（含停止容器）、创建未满24小时和带其他项目标签的镜像继续保留。`amp-app:latest`本身不提供额外豁免；它指向现役、回退或容器所需镜像时仍受相应保护。保留目录中的前任镜像、候选镜像及程序快照引用继续保护；未知或无法解析的保留引用仍阻止镜像清理。

**保留名单（TASK-0792，Codex 复审 6212993573）**：窗口缩短不等于窗口外已有的旧恢复点获得了删除授权。备份根目录下可选 `retention-hold.json`，格式恰为 `{"directories": ["<恢复点目录名>", ...]}`，由 Codex 在发布机上写。名单内目录不进删除清单，在干跑和执行回执里单列 `retained_held`；它引用的程序归档与镜像照常受保护。文件不是这个格式、列了不存在或是链接的目录、或规划后删除前名单有任何变化，整次不清。只有 Codex 能从名单移除目录，且须有与该目录身份和明细（目录名、`backup-sha256.txt`、恢复版本）匹配的 Owner 原话授权。首次在新规则下清理前，名单写入 11 月 14 日恢复 `d6d455aead36` 的那份目录。改名单须持 `release.lock`；维护器删除每个目录前还会重读一次名单，名单有变即停。干跑输出 `retained_held_points`（目录、前任镜像、文件清单、`backup-sha256.txt`）供核对。`--seed` 只接受一个回退镜像。层缓存不读名单：名单内恢复点的镜像只靠 Docker 里的镜像本身受保护，首次启用前确认该镜像仍在 Docker 中，否则维护器会以“Retained backup image references must be resolved”整次停下。

受管范围为`amp-app/amp-release/amp-rollback/amp-retained`。维护器先持久保存已观察到的完整镜像身份及标签归属，后续只接管有这份来源记录的无标签镜像；历史无标签镜像不会仅因无容器引用而被认领。每次删除前重查运行及备份引用，禁止强制删除镜像或连带删除父镜像。

实际运行历史与清理准入分别记录：维护器取得现役身份和健康证明后，即使质量仍待验收，也在原发布锁内保存已观察版本；该动作不扫描或删除恢复点、镜像及缓存，也不把质量状态改成accepted。正式发布的observe_previous阶段复用同一登记方法，在原锁内记录已经核对的前驱，避免连续发布间timer尚未运行而漏掉最近版本。只导入或构建的候选不登记为运行历史；干跑不写状态。新观察使下次已获准清理继续执行，不能因历史已保存就误判无需维护。

发布将质量记录置为 pending。维护器每 15 分钟核对源站数据库健康、运行版本和所有正式容器的启动时间。采样间隔超过 20 分钟时保留已确认的时长，空档不计时。实际健康探测失败、运行版本切换或正式容器重启时重新计时。清理被锁或恢复资料检查挡住时记录具体原因。这六小时是同一版本经成功采样累计的健康时长；超过 20 分钟的空档无法证明健康连续，因此比六小时无间断观测的保证弱。累计满 6 小时，且该版本发布日志证实源站核对通过，才自动记录 accepted。既有锁、回退映射、恢复点文件校验和正在使用的镜像保护仍逐项执行。

写入`pending`后、停止worker前，从已核验的暂存源码安装新维护器，避免异常退出后仍由旧规则清理。业务回退保留这一保护；原本没有质量记录时，失败尝试仍保持待验收。采样未启动或提前结束会阻止暂停；源站已健康后的采样失败单独记为`deployed_capacity_evidence_missing`并返回非零，保留健康网站及待验收状态。

安装脚本到`/usr/local/lib/aimine-maintenance/release-retention.py`，service/timer到`/etc/systemd/system/`，权限分别0755、0644，root所有。先干跑核对保护及候选清单，通过上述门槛后再`--apply --seed <上一版ID>`，然后`systemctl daemon-reload`与`systemctl enable --now aimine-release-retention.timer`。安装不重启Docker或应用。

timer每15分钟检查应用是否同镜像、数据库与入口是否运行，全部须持续至少10分钟且本机HTTP健康检查直接通过。通过恢复引用和质量门槛后，发现新版本、新受管身份或距上次清理满一天才执行。失败保留证据并在下轮复核，不回滚或暂停业务；十分钟健康不等于质量验收。

维护与部署必须共用`flock /opt/aimine/.ops/release.lock`，发布者持锁覆盖核验、导入、备份、迁移、切换及健康验证。不得删除或替换锁文件；锁忙自动延后。手工发布必须迁到正式入口。

缓存回收使用`docker builder prune --all --force --filter until=24h --keep-storage 2GB`，只涉及未使用的构建缓存，不涉及数据卷；24小时保护可能使短期缓存超过2GB，该值不是硬盘硬上限。保留的程序层仍受镜像引用保护。参考[Docker构建缓存命令](https://docs.docker.com/reference/cli/docker/builder/prune/)与[镜像删除语义](https://docs.docker.com/reference/cli/docker/image/rm/)。

`last-result.json`记录保护集合、受管删除结果及磁盘前后值，发布目录保存每秒资源记录和恢复点，`.ops`保存各次尝试的阶段JSONL日志；systemd journal受主机现有日志轮转约束。释放空间以可比较窗口的文件系统实际变化为准，镜像显示大小不能直接相加。`systemctl status aimine-release-retention.timer`与`journalctl -u aimine-release-retention.service`查看执行情况。停用只需`systemctl disable --now aimine-release-retention.timer`，不删除保留镜像、数据库或卷，也不改变网站版本。

离线检查：`python3 -B -m unittest discover -s deploy -p test_release_retention.py`。生产验收只做真实维护及只读读回，禁止拿生产主机运行测试或verify。

首次盘点发现现役镜像登记缺失且四个服务有历史代码热补丁。先按内容hash恢复原始程序镜像，另存四个服务的程序目录快照及清单；不使用`docker commit`封存运行时环境。恢复资料保存在`/opt/aimine-backup/program-retention-20261012`，自动清理器不会触碰该目录；恢复现役行为时还需逐服务恢复相应程序快照，不把基础镜像等同热补丁后的完整行为。

## 更新登记与业务控制

健康后在`.ops/changelog-pending.json`保存实际上线时间，再由worker的`scripts/register-release-notes.ts`登记读者更新；同版本重试不重复，登记失败不会触发网站回滚。维护器在运行与备份引用合格后补记，再判断清理条件；下一版本切换前必须处理上一版本的待补记。

维护器旁同时安装 `release_changelog.py`。持久更新记录使用现有 data 卷下 `site/release-notes.json` 原子替换，保留静态历史记录的读取方式，无新增业务数据库表；公开站每次读取合并结果，无需再次重启。发布说明以 `industry/release-note.json` 中读者文字为准并引用产品片段；`product-update` 门禁检查枚举、标题、要点及可见变更是否更新了实际登记文字。纯维护版本重复沿用说明时自动登记“例行维护”。不把内容采集任务记成软件发布。

2026-10-15的法规停更决定在统一发布中执行：迁移完成后、新worker启动前，运行 `scripts/apply-release-controls.ts`，按 `industry/release-controls.json` 的具名决定暂停法规采集和处理。它不关闭公开入口、不改内容、来源或模型配置，也不清除其他人工暂停。决定在审计中只应用一次；后续人工明确恢复后，旧决定不会因再次部署而重放。复核时间为执行后30天，仅用于运营复核，到期仍暂停，绝不自动恢复；负责人后续重做完成后明确恢复。程序回退保留已记录的负责人暂停，避免回退重新产生法规调用。

`industry/release-note.json` 可带独立 `announcement`。发布健康检查通过后，公告使用实际发布时间写入 `release-notes.json.announcements.json`，读者日志将其作为单独条目；相同内容只公告一次。原 `release-notes.json` 格式不变，旧程序回退仍可读取。两份登记都成功才清除待补记标记；后一份写入失败可重试，已成功的记录不会重复。

统一API拓扑迁移兼容：维护脚本识别现役web+worker+api，或旧web+worker+public-api+private-api。必须完整、同镜像、稳定十分钟；两种API同时运行、缺服务或混合镜像均保留全部版本。已停用旧容器仍保护它引用的镜像，自动维护不删除容器或数据卷。

## 2026-10-20 容量准备与日常恢复点

按现役及一个必要程序回退确定发布恢复点保留窗口（2026-12-06 起，原为两个）；窗口外的完整旧发布恢复点按下述规则滚动清理。真实前驱恢复点已在无外网隔离环境完成数据库、匹配程序、合成登录/权限及已有原始附件哈希核验，证据见 `https://github.com/Crhis-CP/AI-MINE/tree/7b907cbde3a0ed35f158eaec8a2d546e1fe0f1dc/docs/acceptance/depth-first-20261020`。生产恢复凭据没有复制到开发机；同盘备份不承诺应对整盘丢失。

正式脚本已核对受测制品并持有既有release.lock后，若可用空间不足 7.5 GiB，调用prepare_capacity.py：仅压缩字节hash、属主、权限完全相同且未在检查期间变化的程序归档为硬链接，每个原恢复路径保留；由Docker回收24小时未使用的构建缓存，保留512MB。操作前后检查全部容器和备份所指镜像仍存在、当前健康版本不变；实际回收量以文件系统差值登记。它不清理镜像、数据库dump、环境、附件、数据卷或其他恢复点；操作后仍必须通过原容量门禁。需要恢复独立物理副本时，可在足够空间下复制相同内容到新inode，原sha256不变。

发布恢复点新增persistent-files.tar.gz及成员/摘要清单，捕获uploads和站点更新记录/公告；只挂载数据卷，不挂载密钥卷，反馈截图继续排除。容量预检采集当前持久文件大小并另留25%计划余量；该系数不是已观测的增长率。

没有对象存储时，DB_BACKUP_LOCAL_ENABLED=true使原ops.backup计划每日北京时间04:10生成同盘备份，worker专用backups卷不向web挂载。只有新的数据库归档可读取、持久文件打包成功并有hash清单后，才清理该日常目录的较早生成副本；本地模式保留最近一份，发布恢复点另按版本窗口保留。数据库备份有写前空间检查和写入期间1GiB余量保护；失败保留此前有效副本。显式false不被发布覆盖，已配置的对象存储保持原上传与本地三份保留规则。本地模式不被表述为异地备份；需要异地资源或扩容时由Owner决定。

日常备份manifest记录当时的programRelease（无正式版本时为null）、每个数据库/持久文件对象的摘要与大小；据此关联已保留的正式发布程序。它不包含秘密凭据，不能单独证明新主机恢复；本次Mac隔离副本是一次旧恢复点验证，不是持续异地备份。

## 历史镜像已缺失时的恢复证明

原镜像能够按准确摘要恢复时，先核验完整原包再恢复登记；不能把任意现有版本改名为旧镜像。缺少原镜像包、但完整前驱数据库和每角色程序归档尚在时，先在无网络隔离环境用固定兼容运行镜像、全新空程序卷恢复原程序和真实数据库，验证所有角色启动、公开读取与合成身份鉴权。保留原始缺失镜像摘要及原previous-image/candidate-image记录；不把这种程序覆盖恢复写成找回原镜像。

通过后可在备份根目录追加recovery-bindings.json，schema_version为1。每条image_plus_program_overlays配方绑定original_image、runtime_image、准确recovery_directory、database、全部program_overlays及restore_evidence；文件描述符均含根内相对path、sha256和bytes，证据属于对应前驱目录并绑定同一输入、隔离和实际检查结果。脚本逐字核验数据库和归档，再经Docker核对固定运行镜像；同一次锁内检查可复用未变化的哈希结果，下一次运行重新核验。原镜像仍可解析时沿用原保护；无法解析且无完整配方时继续拒绝清理。

映射文件不是独立恢复工具或完成声明；按证据中的准确运行镜像和各角色归档执行恢复，不向旧/app树叠加文件。任何文件、前驱配对、角色、证据或镜像不匹配均需重新核查。正式发布同时安装recovery_bindings.py及维护器，保护配方依赖的运行镜像；必要版本的数据库、程序归档和人工控制保持；窗口外完整发布目录按下述规则处理。


## 发布恢复点的滚动窗口（2026-10-21）

维护器复用原发布锁，按上文六小时观察、HTTP 健康及当前版本质量记录执行。尚未到实际清理周期时先退出，不每十五分钟重算大归档hash。进入清理周期后，根据已有history的现役和回退镜像，以`previous-image.txt`经Docker解析的前驱归属分类；目录名和candidate-image代表尝试发布的后继，不能用它们代替恢复版本，也不按mtime简单保留两份。

必要回退必须有完整匹配恢复点。完整点要求成功候选health、前驱health、可读dump清单、环境文件存在、host及全部角色程序归档，以及backup-sha256逐文件实测一致；自动更新留下的恢复点没有程序归档（`recovery-point.json` 的 `programs` 为 `image`）：它只换镜像，前驱镜像就是前驱程序；它也用来替换正在出问题的前驱，所以不要求前驱health，其余要求不变；有recovery-point/persistent-files时，数据库、程序与持久资料的路径、hash和大小须相符。环境内容不读取或写入维护证据。回退前驱选最新的一份完整恢复点：新格式按recovery-point的created_at或at，旧格式按已校验database.dump的文件时间，只在同一前驱的完整候选中比较。同前驱更旧的成功重复点，以及仅恢复现役自身而不承担这项回退的成功点，可滚动清理；不因目录名或目录mtime更大而倒退到较旧数据库。失败、不完整、软链接、未知内容或无法映射的点明确列为保留待核，不因它较旧而删除。早期独立program-retention快照不在自动目录删除范围。

任何删除前先校验全部候选和必要保留点，再复核运行版本、质量记录、目录集合和全部文件身份；发现缺点或漂移时一份也不删。计划及原hash/health/恢复点等metadata先保存到`.ops/backup-retention-<时间>.json`，再删除确认过期或重复的完整release目录；发生I/O失败记录实际已删除部分并停止后续镜像/缓存动作。随后按现有镜像保护规则清理，仍不自动删除容器、数据卷、日常备份或业务数据。

## 评分确认值与镜像的成对恢复（TASK-0656）

[6851939469](https://github.com/Crhis-CP/AI-MINE/issues/348#issuecomment-6851939469)只批准正式入口显式接收非密钥`SELECTION_CONFIRMED_VERSION`，不提供其他配置编辑入口。原六个参数不变；未追加选项时沿原发布流程。含486的准确受测版本使用同批已核归档中的入口：

```bash
bash "$VERIFIED_SOURCE/deploy/production-release.sh" "$SHA" "$ARCHIVE" "$ARCHIVE_HASH" "$BUNDLE" "$MANIFEST_HASH" "$TREE" --selection-confirmed-version "${SCORE_STANDARD:?computed from exact tested candidate}"
```

`SCORE_STANDARD`由最终准确受测SHA的`scripts/eval-selection.ts --config-check --write <snapshot.json>`按实际规则组/布局计算；快照同时保存confirmation和steps.score，后者用于发布后的自然新评分观察，不用于确认门禁。shared/separate、classic/global版本均须真实候选验证，不复用参考串；旧六参数和旧family语法保留。

仅显式传值时，加载校验过的候选镜像后、备份和停机前，用无网络、只读、无生产挂载/环境文件的限额临时容器读取该镜像真实scoreConfirmationVersion及scoringConfirmed(true,请求值)；不把包含词典等完整步骤的PROMPT_VERSIONS.score当作确认标准。布局和规则组仅取当前受支持的.env字面值或镜像缺省，沙箱中显式绑定的只有非密钥确认输入与这些只读投影。确认标准、实际布局、规则组或生产门禁不一致及无法取得时停止，现役不动；插值和Compose覆盖不猜测放行。先保留原完整environment，单键的存在状态、定义指纹及API/worker生效值存入既有`recovery-point.json.selection_confirmation`；不另加会被维护器判为未知内容的备份文件，不输出环境全文。prepare_switch与镜像同阶段写该键，重复或歧义定义在写入前拒绝。切换失败沿原restore恢复完整environment及程序；原来缺键则恢复缺键，创建旧容器前检查定义，创建后、启动前核对原镜像ID，旧API/worker启动后检查实际值，质量记录仍按原规则保留。

捕获恢复点前，须证明备份与现役文件的这一键相同，且受支持的Compose继承下重建出的值与API/worker实际值一致。只接受字面值；缺键时只投影各当前不可变镜像中这一键的缺省，并核对实际生效状态，保留缺键和显式空值的区别。文件已新而进程仍旧、动态插值、覆盖或无法证明缺省时拒绝切换，不能留到恢复后才发现错配。

效果回调与整包故障恢复分开：保留新程序、仅把新评分规则调回classic时，必须由另行授权且受测的规则组与确认值同步路径执行，并使用该新程序实际计算的classic标准。本卡只提供一个确认键，不提供规则组修改或热改.env入口，不能用下面的整包恢复命令冒充仅调评分效果。

唯一发布线将实际切换起止、准确镜像和新确认值交原查询线，约T+25分钟只读一次新入库稿的新评分及精选供给，T30内判断；本脚本不触发评分或查询费用。无新评分或整包故障时使用**同一次受测入口**的显式恢复模式，保留该入口的临时源码目录，不热改现场脚本：

```bash
bash "$VERIFIED_SOURCE/deploy/production-release.sh" --recover "$EXPECTED_RUNNING_SHA" "$MATCHED_RECOVERY_DIRECTORY"
```

此模式持原release.lock，以完整恢复点和现役候选镜像/版本绑定，仅允许带单键快照的本次恢复点；保留原健康证据并用独立恢复日志记账。复用原restore的完整environment、镜像、角色程序和质量语义，旧程序恢复使用其原环境和原确认值（旧d6的a195），不拿新程序classic标准代替。恢复不还原数据库、重建稿件或调用模型。一次恢复意图已存在、绑定不符、锁或恢复步骤失败时停止，不重复执行或报告部分恢复成功；前驱没有质量记录时仍保留原保守pending行为。worker的480秒优雅停止不缩短，因此观察在30分钟内不等于完整恢复也必在T30前结束；成功后仍须原质量验收，不自动清理。

## 按提交号交付

`python3 deploy/fetch-release.py <完整提交号> <本地目录>` 查找该提交在 main 的成功推送检查，按 GitHub 提供的归档摘要核对下载内容，再核对四个文件、运行编号、Git 树和完整回执。这个入口只下载。

Owner 看过预览并明确批准后，执行 `deploy/release-one.sh <完整提交号>`。操作机通过 `AIMINE_SSH` 指定已配置主机校验的 SSH 目标；macOS 指定 GNU rsync 路径 `AIMINE_RSYNC`。工具会关闭预览，领取制品，从现役已核验镜像包建立 rsync 基底，复用已收的部分文件，核验身份和四文件后调用候选源码自带的正式入口。服务器已有基底不在 release-stage 下时，将该目录填入 `AIMINE_BASIS_DIR`。默认限速 2000 KiB/s，可用 `AIMINE_BWLIMIT` 调低。中断后重跑同一个提交可复用部分文件；进入过正式发布且已有日志则停下核对。

上线核对包含公网健康版本、读者页面和机器接口。后台检查经正式 web 容器回环地址发起。可用 `AIMINE_RELEASE_CHECK` 指向本地专项检查程序，参数为完整提交号和公网地址，`AIMINE_READER_CHANGE` 填入读者变化。末三行包含版本、读者变化、传输字节（本次 rsync）、总用时、实际剩余磁盘和后续负责人。首次现场验收应记录整个传输尝试的累计字节。旧 gzip 镜像基底在暂存区按 Docker tar 成员重新压缩；发布时始终核对 CI 产出的最终字节。首次真实清理前要读空跑清单，其中过期的受管恢复点可能含数据库备份；按 Owner 当次指令办理。

### 清理授权与空跑清单

维护器删除恢复点、或以自动模式（timer）清理时，必须有授权。授权有两种，范围和检查完全相同，区别只在“点一次头管多久”。

**长期授权（TASK-0981）。** 规则是“发布后只留现役和最近一次回退，其余受管旧版本自动清”。它落到服务器上是一份显式文件 `.ops/retention-standing.json`。Owner 已于 2026-12-08 同意这条长期规则（`docs/DECISIONS.md`“发布后的旧版本自动清”一段），运维人员据此创建它，并把 Owner 那句话所在的记录地址写进 `evidence`；Owner 撤回同意时当即删掉这份文件。维护器只读这份文件，不创建、不修改：

```json
{"policy": "live-plus-one-rollback", "keep_releases": 2, "authorized_at": "2026-12-08T20:01:28Z", "evidence": "https://github.com/…/issues/348#issuecomment-…"}
```

- 四个键不多不少、不重复。`policy` 与 `keep_releases` 必须等于程序里的常量：以后改保留份数或清理范围，旧文件自动失效，须重新取得授权。
- `authorized_at` 带时区（UTC 写 `Z`，北京时间写 `+08:00`，不要把北京时间配 `Z`），不在未来，也不晚于文件自身的修改时间。写错成未来时间的文件不会到点自己生效，必须重写。`evidence` 是 https 地址。
- 文件须是普通文件（不是符号链接）、不超过 4096 字节、属主是运行维护器的用户（生产为 root）、组和其他人不可写。建议 `install -m 0600`。
- 文件有效时，timer 每轮按当次清单执行，不需要 `retention-armed`。
- 文件存在但任何一项不符时，任何 `--apply`（自动或手动）都返回 `blocked / standing_authorization_invalid`，`detail` 说明是哪一项；本轮什么都不清，也**不会**改用 `retention-armed`。修好或删掉文件后下一轮恢复。
- 撤销：删掉这份文件，立即回到逐次授权。维护器在开始删除前、删每个恢复点前、删每个镜像前、清构建缓存前都会重读它，发现被撤销或改动就当场停止；已删的记在证据里，其余不动。

**逐次授权（没有上面那份文件时）。** 先不带 `--apply` 运行维护器，核对清单中的版本、旧恢复点、可回收的恢复文件字节和旧镜像逻辑大小上限（镜像共享层使上限可能大于实际释放量）。Owner 看过清单并明确同意后，运维人员在 `.ops/retention-armed` 写入该次输出的 `plan_sha256`。手动 `--apply` 和自动模式只要涉及恢复点删除，都必须匹配本次清单摘要。已用过的摘要此后只放行不含恢复点删除的程序清理；它不会变成长期授权。

两种方式下都不变的：持 `release.lock`；现役版本的质量门已接受（自动模式另要求连续健康满 6 小时）；现役和回退两个版本的镜像都在、回退的恢复点完整；逐项复核恢复点文件、备份对镜像的引用和保留名单 `retention-hold.json`。范围只有保留窗口外且格式完整的受管恢复点、无引用且超过 24 小时的受管镜像、构建缓存。认不出、不完整、被保留名单点名的留下，并在结果行的 `retained_uncertain`、`retained_held` 里列出。业务数据库、数据卷、法规原件不在可达范围内。程序包清理核对发布记录，保留现役和一个回退镜像。操作机缓存和服务器暂存目录中带额外文件、未确认完整或仍在传输的目录会保留。

**留痕。** 空跑输出的 `authorization` 说明当前会按哪种方式执行：`standing`、`plan-required` 或 `invalid`。它按运行空跑的那个用户判断属主和读权限，所以空跑要用维护器的用户（生产为 root）来跑，否则可能把一份 timer 认可的文件报成 `invalid`。每次清理的结果行（`journalctl -u aimine-release-retention`，不会被下一轮覆盖）、`/var/lib/aimine-maintenance/last-result.json` 和恢复点删除证据 `.ops/backup-retention-<时间>.json` 都记下完整的 `authorization`（方式；长期授权另有文件 SHA-256、`authorized_at`、`evidence`）和当次 `plan_sha256`。

包装入口优先传入操作人员明确指定的 `--selection-confirmed-version`。省略该参数时，在服务器上只取现役 .env 的 SELECTION_CONFIRMED_VERSION，原值交给正式脚本用候选镜像核对。缺键或空值才比对评分提示词、industry/selection.ts 和 packages/backend/src/editorial/analysis-layout.ts；任一有变化或无法比对，须提供已确认版本。重复定义或不支持的配置值会中止发布。

### 对照独立构建的镜像层

从两次成功的完整检查各取一份对应的 release-manifest.json，在含两个源提交的仓库执行：

```sh
python3 -B deploy/check-dependency-layers.py "$FIRST_MANIFEST" "$SECOND_MANIFEST"
python3 -B deploy/check-dependency-layers.py --all-stable "$FIRST_MANIFEST" "$SECOND_MANIFEST"
```

第一条核对锁文件字节及生产依赖层。第二条还要求镜像中除源码 COPY 和页面构建产物 COPY 以外的全部层逐层同位置、同摘要。构建 44726418703 和 44744073444 的历史依赖层对照见 TASK-0731，两次运行不用于证明本轮基础工具层已可复现。

apt 软件源未固定到 Debian 快照；上游包更新也会改变基础层。跨执行器稳定层及 ≤20% 目标本轮未通过，运行编号、退出码及估算范围见 [TASK-0731](https://github.com/Crhis-CP/AI-MINE/blob/6f5cad1f0a5d3ffc1b0bb4fe1530ab3876968c6b/tasks/TASK-0731.md)。
