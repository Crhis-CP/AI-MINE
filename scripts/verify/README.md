# 检查入口

| 命令 | 什么时候用 | 跑什么 |
|---|---|---|
| `npm run check` | 每次提交前 | 快速子集：卡外文件（path-guard，对工作区含未提交文件）、任务卡、读者说明、工具链、格式与告警、类型、边界、名称、角色配置、数据归属、检查自测与前端测试 |
| `make verify` | GitHub Actions 在每个 PR 的最终提交上自动跑（必过检查 `make-verify`，约 20 分钟） | 全部阶段，写回执 `.verify/receipts/<sha12>.json` |
| `node scripts/verify/run.ts --quick --only path-guard` | 只想看卡外文件 | 单个阶段 |
| `node scripts/verify/run.ts --allow-dirty --only later-clock` | 想知道改过的测试换个时间还过不过 | 改过的测试，从一年多以后的一个月初、北京时间零点半开始跑；后台测试要 Docker |

- 阶段的定义和顺序在 `run.ts` 的 `STAGES`；每个阶段失败时打印原因和日志最后 25 行，完整日志在 `.verify/logs/` 或 `.verify/check-logs/`。手续类阶段（读者说明、名称、path-guard、密钥、文档链接、任务卡）先跑，失败即停。
- 任务卡号：CI 从 PR 描述的“- 任务卡：TASK-nnnn”一行取；本地依次取 `--task`、`VERIFY_TASK`、分支名 `agent/<lane>/TASK-nnnn-<slug>`、改动里唯一的一张 `tasks/TASK-nnnn.md`。
- 受保护路径（`lanes.yaml` 的 `guarded:`）按基线上的卡判断，卡要先单独合并；已在基线上的迁移文件不能改或删。
- 告警数下降时 `node scripts/verify/lint.ts --write` 重写基线；只能减不能增。
- 密钥扫描误报：本项目规则在该行写 `secret-scan:allow` 和理由，trufflehog 写 `trufflehog:ignore` 和理由。
- `later-clock`：PR 里新写或改过的测试（改的是夹具，就找用它的测试），换一个更难的时刻再跑一遍：一年多以后、某月 1 日、北京时间零点半。测试进程、它启动的网页服务和浏览器、数据库的钟一起拨。红了，多半是测试把日子写死、代码却在看真实的钟（到那天起所有 PR 都过不了检查），或者“今天”和“刚才”各看了一次钟（零点过后那一阵必红）。改法：都从同一个“现在”往前往后数，并把它传给代码。
  - 只改了代码里跟日子有关的规则、没改测试的，它看不出来。改这类规则时请手工把全部测试跑一遍：上面那条命令前加 `VERIFY_LATER_TESTS=all`（约 20 分钟；也可以写几个文件名，逗号隔开）。一次改了 150 个以上测试文件的 PR，云端没时间再跑一遍，也要手工跑。`VERIFY_LATER_AT=2027-01-01T00:31+08:00` 换时刻。
- 数据归属：`npm run check:data-ownership`；全部 SQL 位置报告 `node scripts/verify/data-ownership.ts --report`。新表要同时登记 `database/migration-inventory.json`、`database/roles/table-grants.json`、`data-ownership-map.json`。
- 工作流 `.github/workflows/verify.yml` 的形状由 `toolchain` 阶段逐条核对（只读权限、锁定 SHA 的 action、不读密钥等），违规用例在 `tests/toolchain.test.ts`。推送镜像、演练、签发、盯公网的四个作业与 `release-revoke.yml` 按整体哈希锁定（规则 14），改了就要在同一个 PR 里更新哈希并走独立审查；它是防手滑的绊线，不是安全边界，能合并代码的人也能改哈希。镜像推送与发布见 `docs/runbooks/registry-release.md`。
- 检查进程只看得到白名单里的环境变量（`run.ts` 的 `PASS_ENV`），拿不到任何真实凭据；测试不连外网、不调真实模型。
