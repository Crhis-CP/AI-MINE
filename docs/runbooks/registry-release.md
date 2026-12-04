# 镜像仓库发布（TASK-0760）

最后核对：2026-12-04。

发布改为“CI 把核验过的镜像推到 ghcr.io，服务器按摘要拉取”，分三步走。本文件记现在走到哪一步、出事怎么办。

| 步骤 | 内容 | 状态 |
|---|---|---|
| 0 | 服务器从 ghcr.io 下载的只读测速（Codex） | 待测：下次连上发布机时作为第一步（2026-12-04 Codex 暂无发布机通道） |
| 1 | CI 推送：推送 main 的完整检查成功后，`publish-image` 作业把同一次运行核验过的镜像原样推到 `ghcr.io/crhis-cp/ai-mine` | TASK-0760 |
| 2a | 影子拉取：`release-one.sh` 发布时在服务器上按摘要计时拉一次镜像，只核对、不使用，仍用整包发布 | TASK-0762 |
| 2b | 切换：服务器按摘要拉取，替代下载整包；拉取失败或核对不符退回整包 | TASK-0763，满足下面“进入 2b 的条件”后再写 |

现有的四文件整包发布在 2b 上线前照旧使用；`production-release.sh` 一字不改。

## 2a 影子拉取怎么看

`release-one.sh` 在整包传输之前多一个 `registry-shadow` 阶段，最后的发布报告多一行“镜像仓库影子拉取”，是一行 JSON：

| 字段 | 意思 |
|---|---|
| `result` | `ok` 成功且核对通过；`timeout` 超过 15 分钟；`failed` 拉取报错（`reason` 是 Docker 最后一行输出）；`mismatch` 拉到的层或身份不符（已删掉这次拉的名字）；`tag-failed` 打影子标签失败（不算样本，已收回这次新产生的名字，旧影子不动）；`skipped` 没拉（`reason`：无镜像记录、扣掉影子后正式发布余量不够、容量读不到、发布锁被占等） |
| `sample` | 这次样本是什么：`cold` 服务器上没有影子（冷拉）；`same` 影子就是这次的摘要（命中）；`incremental` 影子正是 CI 估算用的上一版（基线明确）；`other-baseline` 有影子但不是 CI 的基线（跳过了发布、换过机器或上次没核对过） |
| `held_before` | 拉之前服务器上实际持有的影子摘要 |
| `capacity` | 扣掉影子大小和尚未传来的整包（两份）后，`release-transfer.py prepare` 的门槛和正式预检两个阶段（`before_import`、`before_backup`，持久文件按正式发布同样实测）是否仍通过；不通过就跳过，并把旧影子的本地标签和摘要名都删掉，免得它挤掉正式发布的余量 |
| `seconds` | 拉取用时 |
| `new_bytes` / `total_bytes` | CI 估算的“已有上一版时要新拉的字节”和镜像压缩总大小；`previous` 为空表示按全新估算 |
| `bundle_bytes` | 同一次发布的整包 `image.tar.gz` 大小，和上一行“整包传输 … 字节，用时 … 秒”对照（那里只算 rsync 段；全流程用时另列） |
| `free_before` / `free_after` | 拉前拉后的剩余磁盘 |

影子阶段任何结果都不会让发布失败，拉到的镜像也不给任何容器用。服务器上只留最近一次的影子镜像（本地标签 `amp-registry-shadow:latest`），下次拉取时它就是“已有的上一版”，所以第二次起测到的才是增量。保留清理器不管这个标签；要手动腾空间时可以 `docker image rm amp-registry-shadow:latest` 和 `ghcr.io/crhis-cp/ai-mine@…`，不影响发布和回退。

第一次影子拉取时服务器上还没有从仓库拉过的层，通常接近全量（约 195 MB），可以当作第 0 步要的下载速度。

## 进入 2b 的条件

至少两次真实发布的影子拉取都是 `ok`，其中至少一次 `sample` 是 `incremental`，且用时明显少于同次整包传输。`same`、`other-baseline` 只作参考。Codex 把两次的报告行原样贴到 #348，Claude 据此写 TASK-0763。

## 推上去的是什么

- 标签 `sha-<完整提交号>`：每次合并一个。同一提交整次重跑时，标签会指到重跑那次的镜像；之前那次的镜像仍按摘要留在仓库里。
- **没有移动标签**（没有 `main`、`latest`）：两个 main 提交的检查可能同时跑，旧提交也可能最后才跑完或被重跑，共享的标签会被指回旧版。**服务器永远按 `registry.json` 里的摘要拉，不按标签拉。**
- 镜像不重新构建：就是四文件制品里的 `image.tar.gz`，推送时把层压缩了，所以仓库里的清单摘要和本地导出的不同。身份以**配置摘要**为准：它等于发布清单里的 `config_id`，配置里列着每一层的内容摘要（`rootfs_layers`）。作业推完会从仓库读回核对这两项，不符就失败，不写 `registry.json`。
- 运行摘要页和小制品 `registry-release-<提交>-attempt-<n>` 里的 `registry.json` 记着：拉取地址（`ghcr.io/crhis-cp/ai-mine@sha256:…`）、配置摘要、逐层压缩大小，以及“已有上一版的机器还要新拉多少字节”。上一版是最近一个已发布的第一父提交（往上最多找 10 个）；找不到就按全新计算。层和配置同一口径。“同内容、不同压缩”的层单独计数：这类层说明压缩不稳定，和 TASK-0733 要解决的“层内容不可复现”是两回事。

## 出事怎么办

- **`publish-image` 失败**：这次 main 运行会显示失败，现有发布脚本 `fetch-release.py` 只认成功的运行。处理：在 Actions 页面对这次运行选“重跑全部作业”（Re-run all jobs）。**不要选“只重跑失败的作业”**：制品名里带运行 attempt，只重跑失败作业会让 attempt 加一而四文件制品还是上一个 attempt 的，现有发布脚本和本作业都会找不到制品。
- **推送报权限错误**：仓库设置里 Actions 的工作流权限、或包设置里“管理 Actions 访问”没有给本仓库写权限。由 Owner 在包设置里给 `Crhis-CP/AI-MINE` 加写权限（不花钱）。
- **服务器匿名拉不到**：包是私有的。由 Owner 在 GitHub 个人主页 → Packages → `ai-mine` → Package settings → Change visibility 改为 Public。镜像只含公开仓库的代码，不含密钥与部署信息。

## 费用与清理

公开包在 ghcr.io 的存储与流量免费（[GitHub Packages 计费说明](https://docs.github.com/en/billing/concepts/product-billing/github-packages)）。相同的层只存一份，每次合并实际只新增变化的层。暂不清理旧版本；以后如需清理，按“保留现役与两个回退版本对应的摘要”另开卡，删除前照规矩问 Owner。

## 第 0 步：只读测速（给 Codex）

2a 上线后，第一次影子拉取就是这项测速，不必再单独做。想在发布前先摸底，可以在服务器上做，不写磁盘、不改配置、不用任何凭据（匿名令牌只能读公开包）：

```bash
# 取某次运行 registry.json 里记的镜像中最大的一层，匿名下载到空设备，测 3 次
REPO=crhis-cp/ai-mine
REF=sha-<那次的完整提交号>
TOKEN=$(curl -fsS "https://ghcr.io/token?scope=repository:$REPO:pull" | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')
LAYER=$(curl -fsS -H "Authorization: Bearer $TOKEN" -H 'Accept: application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json' \
  "https://ghcr.io/v2/$REPO/manifests/$REF" | python3 -c 'import json,sys;print(max(json.load(sys.stdin)["layers"],key=lambda l:l["size"])["digest"])')
for i in 1 2 3; do
  curl -fsSL -o /dev/null -H "Authorization: Bearer $TOKEN" -w 'bytes=%{size_download} seconds=%{time_total} speed=%{speed_download}B/s\n' \
    "https://ghcr.io/v2/$REPO/blobs/$LAYER"
done
```

如果 `ghcr.io/token` 报 401/403，说明包还是私有的，先请 Owner 改公开再测。记下三次的字节数、用时和速度，以及当时的北京时间。
