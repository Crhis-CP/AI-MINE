# 检查入口

| 命令 | 什么时候用 | 跑什么 |
|---|---|---|
| `npm run check` | 每次提交前 | 快速子集：仓库自身的规矩、格式与告警、类型、接口契约、已合并的迁移没被改，和改过的测试换个时间还过不过 |
| `node scripts/verify/run.ts --quick --only rules` | 只想跑某一步 | 单个阶段，多个用逗号隔开 |
| `node scripts/verify/run.ts` | GitHub 在每个 PR 的最终提交上自动跑（必过检查 `make-verify`） | 全部阶段，写回执 `.verify/receipts/<sha12>.json` |

先 `npm ci`。后台测试要本机 PostgreSQL，要 Docker 的阶段没有 Docker 就跳过。

## 在 GitHub 上怎么跑

`run.ts` 的 `STAGES` 写明每个阶段归谁。`checks` 作业分在 7 台机器上同时跑：`code` 一台（规矩、格式、类型、契约、网页构建、浏览器冒烟、换时间重跑）、`web` 两台、`db` 四台。每台全过了才交出自己那份结果。`make-verify` 等它们跑完，核对份数齐、全过、都是这个提交，再跑剩下的（已合并的迁移、密钥、依赖审计，和真镜像：空库迁移、冒烟、接口隔离、MCP、回滚演练），写出总回执。测试再变慢，就加机器：改 `.github/workflows/verify.yml` 里的分份。

- 失败的阶段在 GitHub 上打出整份日志；本机打最后 60 行，全文在 `.verify/logs/` 或 `.verify/check-logs/`。
- PR 描述由 `pr-check.ts` 看：动到高风险路径（清单在它的 `HIGH_RISK`）要有“- 独立审查：<链接>”一行。同一个脚本拦住对已合并迁移的修改和删除。

## 仓库自身的规矩（`rules` 阶段，`scripts/verify/tests/`）

| 文件 | 管什么 |
|---|---|
| `structure.test.ts` | 谁能引用谁：包与包、读者页与后台页、法规线新旧两侧 |
| `workflow.test.ts` | 两个工作流：只读权限、锁定 SHA 的 action、不读密钥；发布的四个作业和 `release-revoke.yml` 整体按哈希比对，改了要先独立审查再更新哈希。它防手滑，不是安全边界 |
| `pins.test.ts` | 一份锁文件、一个 npm 版本、不跑安装脚本、镜像写摘要 |
| `compose.test.ts` | 网页进程拿不到密钥、连不上数据库 |
| `image-scripts.test.ts` | 镜像里要跑的脚本不依赖开发用的包 |
| `docs.test.ts` | 文档里的路径和链接都在 |
| `names.test.ts` | 原项目的名字和标记只留在许可证声明里 |

其余是检查程序和发布工具自己的测试。产品的测试在 `tests/`（要数据库）、`tests/contracts/`（不要数据库）和 `apps/web/tests/`。

## 要知道的几件事

- 密钥扫描误报：本项目规则在该行写 `secret-scan:allow` 和理由，trufflehog 写 `trufflehog:ignore` 和理由。
- `later-clock`：PR 里新写或改过的测试（改的是夹具，就找用它的测试），换一个更难的时刻再跑一遍：一年多以后、某月 1 日、北京时间零点半。红了，多半是测试把日子写死、代码却在看真实的钟，或者“今天”和“刚才”各看了一次钟。改法：都从同一个“现在”往前往后数，并把它传给代码。
  - 只改了代码里跟日子有关的规则、没改测试的，它看不出来。改这类规则时手工把全部测试跑一遍：`VERIFY_LATER_TESTS=all node scripts/verify/run.ts --allow-dirty --only later-clock`（也可以写几个文件名，逗号隔开）。一次改了 150 个以上测试文件的 PR，也要手工跑。`VERIFY_LATER_AT=2027-01-01T00:31+08:00` 换时刻。
- 检查进程只看得到白名单里的环境变量（`run.ts` 的 `PASS_ENV`），拿不到任何真实凭据；测试不连外网、不调真实模型。
