# 2026-12-04 去掉工程来源后的原件对照（TASK-0767）

TASK-0767 按 Owner 2026-12-04 的决定，把原工程和原作者的名字从仓库文件里改成“原工程”“原作者”。下面这些文件的 SHA-256 记在当年的证据清单里，改动后仓库里的字节与清单不再相同：仓库里的是整理后的副本，**原件留在 git 历史里**，按 blob 编号取出即可逐字节核对，不需要知道当年的文件名。

清单本身（`outputs.sha256`、`manifest.json` 等）一字未改，仍是当年的记录。

| 现在的路径 | 原件 blob | 原件 SHA-256（与清单一致） | 清单所在 | 仓库副本 |
|---|---|---|---|---|
| `docs/acceptance/2026-10-02-M0-baseline/outputs/llms.txt` | `0b287f4d96cfee07547fa911b693e3031da63caf` | `7c85045f98041c41dd0c5149f369dd336524a8aec25f419175b62e7f58538ba4` | `2026-10-02-M0-baseline/outputs.sha256` | 已整理 |
| `docs/acceptance/2026-10-02-M0-baseline/outputs/openapi-v1.json` | `50f2360b18e963da2a2ebdbc64d75c416c39bd8c` | `be4ff42b17ac555fd7fcf49a13f44ea0416106b1d682e5d61b2f4fece24538f5` | `2026-10-02-M0-baseline/outputs.sha256` | 已整理 |
| `docs/research/optimization-plan-20261022/evidence.md` | `fb0e2e3b810be513cc2b041221e4b216c6a57da4` | `71e6c3e88b7aa69bd8dc5e822b58766f7f74853a55ceab11997f41c8115ceedf` | `optimization-plan-20261022/manifest.json` | 已整理 |
| `tasks/TASK-0022.md` | `8b058ca14b4abe7208b208ea7cbf190a39dc001d` | `4558919ded39f4f54a5882f15707dc5c4c38a113fc7a6a66fe234cccc8a8eb0e` | `baseline-alignment-20261015/branch-archive-20261019/manifest.json` | 已整理 |
| `LICENSES/THIRD-PARTY-MIT.txt`（只改了文件名） | `2d848c9f3fed5317d59e0b88cafa289b42a29d2d` | `b7f53d07ea4ae2eef26a4f8b28cb7d4df95586e2aa713df408f1ffde9f5a0fea` | 原工程文件清单（已删除，见 git 历史） | 与原件逐字节相同 |

另有三个分支存档文件（`baseline-alignment-20261015/branch-archive-20261019/` 下的 `08-audit-ledger.md.txt`、`TASK-0352.md.txt`、`source-date-integration-plan.patch`）只随目录改名，字节没变，仍与该目录 `manifest.json` 的摘要一致。

核对方法：

```bash
git cat-file -p <原件 blob> | sha256sum      # 与上表和清单里的 SHA-256 相同
sha256sum LICENSES/THIRD-PARTY-MIT.txt        # MIT 原文：与原件相同
```

本次改动前的完整仓库是提交 `f816228f880f391e13ee7c03e5fc45e453460b92`；其他整理过的文件，原文都可以在那个提交里查到。
