# 镜像仓库发布（TASK-0760）

最后核对：2026-12-05（TASK-0771）。

发布改为“CI 把核验过的镜像推到 ghcr.io，发布时只传变化的层”，分三步走。本文件记现在走到哪一步、出事怎么办。

| 步骤 | 内容 | 状态 |
|---|---|---|
| 0 | 测速（Codex，2026-12-04） | 完成：生产服务器 ← ghcr.io 3 轮 0 轮完成（约 15 KB/s）；发布机 ← ghcr.io 中位 0.541 MB/s；发布机 ← GitHub 制品 0.101 MB/s |
| 1 | CI 推送：上线前对 main 手动运行 `verify.yml`（`publish=true`），完整检查成功后 `publish-image` 作业把同一次运行核验过的镜像原样推到 `ghcr.io/crhis-cp/ai-mine` | TASK-0760、TASK-0771 |
| 2 | 层缓存发布：发布机按摘要只下载缺的层，rsync 只传服务器缺的层，服务器从本地层缓存导入；任何一步失败退回整包 | TASK-0764（见下文“第 2 步”） |
| 3 | 自动更新：同一次运行再加 `basis` 和 `review` 两项，就在演练后签一张发布单，服务器自己按摘要取镜像、装上、不对就退回 | TASK-1050、TASK-1051（见 `auto-update.md`；没启用前照旧走第 2 步） |

服务器直接从 ghcr.io 拉取（原 TASK-0762 影子拉取）因实测太慢而停用；自动更新先从镜像站 `ghcr.nju.edu.cn` 取，每个字节都按签过名的摘要核对。整包路线保留，作为每一步的退路。

## 什么时候推（TASK-0771）

每次合并 main 只跑检查、传四文件制品，**不推镜像**。上线前由 Codex 在发布机上对 main 触发一次：

```bash
gh workflow run verify.yml --ref main -f publish=true
```

这次运行先对该提交重跑完整验证，再把它自己验证过的镜像推上去。等 `publish-image` 作业成功（`gh run list --workflow verify.yml --branch main --event workflow_dispatch` 找到这次运行），再照常运行 `release-one.sh`；发布机的 `oci_cache.py fetch` 同时认 push 和 dispatch 两种运行，取这个提交最新的那个带 `registry-release-<提交>-attempt-<n>` 小制品的，不看后面的作业（演练、签发、盯公网）红不红、跑没跑完。没推过就取不到，自动走整包。

**几次一起触发也不会丢**：`publish-image` 按作业串行，后来的排队等着，不互相顶掉（TASK-1051）。只是同一个提交最多一次在跑、一次排队，合并后自动跑的那次也算；再触发，排队的那次就被 GitHub 换掉。触发后记下这次运行的编号（`gh run list --workflow verify.yml --branch main --event workflow_dispatch --limit 1 --json databaseId,headSha,status`），只看这一个运行的结果。实际上线以 `registry.json` 记录的运行编号和 attempt 为准（`fetch` 会核对清单里的 `workflow` 与 GitHub 上的运行一致），不按“最近一次”推断。

**上线节奏**：平时的改动攒一批再一起上线；紧急修复照常单独上线。

## 推上去的是什么

- 标签都只新增、不移动（TASK-0771）：
  - 推送时：镜像先推到这一次运行自己的 `build-<完整提交号>-<运行编号>-<attempt>`（已存在就失败，不覆盖），读回核对后，`sha-<完整提交号>` 和 `candidate-<完整提交号>` 没有才加到同一清单上。`candidate-` 只说明这是按新流程推的候选，不代表已经上线。读不到标签列表就不推。
  - `release-<完整提交号>`：每次运行先读现役版本（`/api/health` 的 12 位 `release`），只有它在 `sha-` 标签里唯一匹配一个完整提交时，才给那个版本补打；匹配不到或不唯一只记录。上线要先推，所以每个正式版本最晚在下一次推送时打上。
  - 回填：TASK-0771 以前用老方式推过又上线过的版本写在 `deploy/registry_publish.py` 的 `RELEASED_BEFORE_0771`（起始只有 `7f02ed9b35e0`）。**Codex 上线 TASK-0771 前按生产成功发布日志核对这份名单，有缺先补再上线。** 名单里的版本补打 `release-`，永远不删。
  - 同一提交重跑时：镜像相同，标签已在，记 `present`；镜像不同（层不可复现时会这样），`sha-`/`candidate-` 不动，仍指第一次的镜像，新镜像只在它自己的 `build-` 标签下，运行摘要“Tag conflicts”一节和 `registry.json` 的 `tags.conflicts` 写明两份摘要。这个提交从此有两份镜像，补打 `release-` 时无法从仓库判断生产导入的是哪一份，所以不打，记在 `release.ambiguous`，由 Codex 按生产发布记录里的摘要手工判断。已有的 `release-` 标签如果指向别的镜像，只记 `failed`，不移动。
- 只有 `server-release`、`server-revoke` 会移动（TASK-1051）：它们放的不是镜像，是给服务器的发布单和作废单，靠签名和只增不减的运行编号认新旧，不靠标签。清理不碰它们。
- **镜像没有移动标签**（没有 `main`、`latest`）：两个 main 提交的检查可能同时跑，旧提交也可能最后才跑完或被重跑，共享的标签会被指回旧版。**服务器永远按 `registry.json` 里的摘要拉，不按标签拉。**
- 镜像不重新构建：就是四文件制品里的 `image.tar.gz`，推送时把层压缩了，所以仓库里的清单摘要和本地导出的不同。身份以**配置摘要**为准：它等于发布清单里的 `config_id`，配置里列着每一层的内容摘要（`rootfs_layers`）。作业推完会从仓库读回核对这两项，不符就失败，不写 `registry.json`。
- 运行摘要页和小制品 `registry-release-<提交>-attempt-<n>` 里的 `registry.json` 记着：拉取地址（`ghcr.io/crhis-cp/ai-mine@sha256:…`）、配置摘要、逐层压缩大小，以及“已有上一版的机器还要新拉多少字节”。上一版是最近一个已发布的第一父提交：用推送前读的那份标签列表，往上最多找 200 个；找不到就按全新计算。层和配置同一口径。“同内容、不同压缩”的层单独计数：这类层说明压缩不稳定，和 TASK-0733 要解决的“层内容不可复现”是两回事。

## 出事怎么办

- **整包退路（TASK-0773）**：层路线失败时 `release-one.sh` 改走整包。取层已成功时，整包只用层路线选定的那一次运行、同一 attempt 的四文件制品（`fetch-release.py --run --attempt`），服务器预留的空间和日后补打的 `release-` 都是这份镜像；那份过期就失败，不换别的运行。取层本身失败时按同一规则选：最新的推过镜像的运行；一次都没推过时只用 push 运行，没勾 `publish` 的手动运行不用。合并 7 天后才上线、push 的制品已过期也不影响，只要上线前 `publish=true` 跑过。发布机上同一提交的本地目录换了运行会整体替换，不再因清单不同而中止。实际用的哪次，看 `proof.json` 的 `run_id`、`run_attempt`、`bound`。同一台发布机上同一时间只能跑一个 `release-one.sh`（不论提交）：它开头持有 `<缓存>/.release-one.lock`，第二个调用在碰任何共享文件和服务器之前就停，报“Another release-one.sh is running”，等前一个结束再跑即可；锁随进程结束自动释放，崩溃也不会留死锁。ssh、scp、rsync 都不继承这把锁，开了 `ControlPersist` 的后台 ssh 主连接也不会让它在发布结束后还被占着。
- **`publish-image` 失败**：没有镜像登记，发布脚本不认这次运行。处理：在 Actions 页面对这次运行选“重跑全部作业”（Re-run all jobs）。**不要选“只重跑失败的作业”**：制品名里带运行 attempt，只重跑它会让 attempt 加一而四文件制品还是上一个 attempt 的，它自己会找不到制品。它后面的三个作业失败时可以只重跑失败的：它们记得镜像登记是第几次留下的，发布脚本也找得到。
- **推送报权限错误**：仓库设置里 Actions 的工作流权限、或包设置里“管理 Actions 访问”没有给本仓库写权限。由 Owner 在包设置里给 `Crhis-CP/AI-MINE` 加写权限（不花钱）。
- **服务器匿名拉不到**：包是私有的。由 Owner 在 GitHub 个人主页 → Packages → `ai-mine` → Package settings → Change visibility 改为 Public。镜像只含公开仓库的代码，不含密钥与部署信息。

## 费用与清理

公开包在 ghcr.io 的存储与流量免费（[GitHub Packages 计费说明](https://docs.github.com/en/billing/concepts/product-billing/github-packages)）。相同的层只存一份。

**清理（TASK-0771）**：带 `release-` 或 `candidate-` 标签的版本全部保留。`publish-image` 打完标签后顺手删掉同时满足以下条件的版本：有标签且全部是 `sha-<40 位提交>`；这些提交都不是现役（从 `https://aiminingpolicy.com/api/health` 读，读不到就整次不删）、不在 `RELEASED_BEFORE_0771`、不是本次刚推的；删之前按版本号重新读一次，摘要和标签都没变；本次最多发出 200 个删除请求（失败的也算）。没标签的版本不删，带 `build-` 的也不删。每个删除请求发出前在作业日志打一行 `prune {"event": "deleting", 版本号, 摘要, 标签}`，有结果后再打一行 `deleted`/`failed`/`unknown`，每次都把 `registry.json` 重写一遍，作业中途被杀也留得下记录。删除请求报错时（404 视为已删，其他 4xx 视为失败）按版本号读回一次：已不存在算删掉，还在算失败，读不到记 `unknown`，摘要里单列，下次运行会重新判断。`publish-image` 是作业级串行的（`concurrency: registry-publish`，不取消），两次发布不会同时打标签或清理。这些都是 TASK-0771 之前每次合并推上去、从没上线的临时版本，服务器回退不靠它们（TASK-0764、TASK-0768）。删除用这一步的 `github.token`；删不了不影响已推好的镜像，每条失败都写在运行摘要的“Temporary versions”一节和 `registry.json` 的 `prune` 字段；补打 `release-` 的结果在“Release tags”一节和 `release` 字段。**第一次会真删之前**，Codex 先把 `RELEASED_BEFORE_0771` 与当时 ghcr.io 的标签列表、生产成功发布日志再对一遍（列表可能在本卡合并后又有变化），有缺先补名单再触发。第一次按新流程上线时，Codex 把 dispatch 运行链接、新标签和清理结果（删了几个、失败几个、结果未知几个、原因）贴到 #348。

## 第 0 步：只读测速（给 Codex）

在服务器上做，不写磁盘、不改配置、不用任何凭据（匿名令牌只能读公开包）：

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

## 第 2 步：层缓存发布（TASK-0764）

`deploy/release-one.sh` 默认走层缓存，`AIMINE_RELEASE_ROUTE=bundle` 直接走整包。三段各自计时，最后一行报告里写明走的哪条路、各段字节和秒数；退回整包时写明在哪一段、什么原因。字节从第一次传输起累计：先传层再退回整包时，报告写两段之和并分列（层路线已传的，包括中途断掉的那部分，也算）；发布机取层的字节含小制品；传输秒数从小文件算到层传完。被中断、没打出统计的 rsync 单独计次，总字节写成“以上”的下限。只有走到最后一行报告才算成功，之前任何地方以 0 退出都改成 1。脚本不用可能为空的数组（macOS 自带的 Bash 3.2 在 `set -u` 下把空数组当未定义）。

| 段 | 在哪里 | 做什么 | 失败时 |
|---|---|---|---|
| 取层 | 发布机 `oci_cache.py fetch` | 只下载同一次运行的小制品 `registry-release-<提交>-attempt-<n>`（`registry.json` 和三个小文件），按 GitHub 摘要、发布清单、验证回执、运行号逐项核对；再按摘要从 ghcr.io 匿名下载本地缓存 `~/.cache/aimine-release/blobs/sha256/` 里没有的清单、配置和层，边下边算 SHA-256，不符重下一次 | 改走整包（下载 237 MB 制品） |
| 传层 | rsync | 先由服务器 `oci_cache.py prepare` 把关空间，按最坏情况算：新层传完、服务器导入失败（失败那次展开的源码，以及已经载入或载入一半的镜像，按正式预检算导入的口径全额算作还占着）、整包再传过来。每一项从它实际所在的盘扣：层、整包和失败那次展开的源码在暂存盘，Docker 留存在正式预检的根盘，同一块盘就合并；整包传输门槛和随后的正式预检用同一套分配。此时 `release-transfer.py prepare` 自己的门槛要够，临时基底取它实际会选的现役整包，包括 `AIMINE_BASIS_DIR` 指定的；上线前的两段正式预检（`release_capacity`）也要过。任何一项不过就不传层，直接走整包，因为单走整包可能还够。小文件进 `/opt/aimine-release-stage/channel-<提交>/files/`；层用 `--ignore-existing` 进 `/opt/aimine-release-stage/blobs/sha256/`：文件名就是摘要，服务器已有的不传。限速、续传、`release.lock` 与整包相同。之后服务器逐个重算摘要（`oci_cache.py verify`），坏的删掉 | 改走整包（空间不够时也是）。现役如果是从层缓存导入的、服务器上没有它的整包，整包不带基底传输（约 2 分钟） |
| 导入 | 服务器 `production-release.sh` | 开头像整包的 verify 一样先核对小文件和每一层（`oci_cache.py check`）。到导入阶段，也就是核对运行容器、登记现役保护、记下前任镜像之后，`oci_cache.py archive` 把清单、配置和层拼成 Docker 的导出格式流式交给 `docker image load`，再用 `release_artifact.py loaded` 核对配置摘要、层列表、平台。经典存储里镜像 ID 是配置摘要，containerd 存储里是 `registry.json` 记的清单摘要 | 退出码 75，没碰现役：开头核对失败时不写发布日志；导入失败时日志阶段记 `layer_import_failed`。`release-one.sh` 当场改走整包重来，“已有日志就停”只放行全是 `layer_import_failed` 的日志 |

导入记录写在 `/opt/aimine/.ops/import-<提交前 12 位>-<时间>.json`：来源（`layers` 或 `bundle`）、导入秒数、镜像 ID。

**层缓存的清理**：每次发布一开始，无论走哪条路（服务器 `oci_cache.py protect` 持 `release.lock`，从现役往回证明保护历史，发布机随后按同一份历史）清一次，发布成功后 `release-cache.py` 再清一次，所以连续失败时过期的候选也会被放掉。现役和回退版本不能都证明时（例如日志不全），一律不清层。发布成功后 `release-cache.py` 先按原规则删掉回退窗口外的发布目录，再删掉没有受保护发布目录（`<提交>/registry/registry.json` 或 `channel-<提交>/files/registry.json`）引用的层。受保护的是现役、一个回退版本（TASK-0792，原为两个）、本次候选，以及 24 小时内动过的发布目录（可能还在传输或等恢复）；更早失败后没再重试的候选目录留着，但不再保住它的层，以后真要再发它会重新下载缺的层。读不懂任何一个受保护的 `registry.json` 时一个也不删。超过 24 小时的半截文件（服务器 `.rsync-partial/`、发布机 `.download-*`）一并删掉，更新的留着续传。服务器上清理和导入、传输都在 `release.lock` 下互斥；发布机上清理和下载共用 `blobs/.lock`。

**发布机证书**：python.org 装的 Python 在 macOS 上可能没有根证书，此时脚本自动改用系统的 `/etc/ssl/cert.pem`。若报告仍写证书错误，设 `SSL_CERT_FILE=/etc/ssl/cert.pem` 再试；不影响整包路线。

**回退**：回退用的是已导入、打了 `amp-retained:` 标签的镜像，不读层缓存。

**第一次上线核对（Codex）**：报告里的发布机下载字节和秒、rsync 传输字节和秒、服务器导入秒、全流程秒和发布后剩余磁盘，原样贴到 #348。只改代码的发布，传给服务器的字节应不超过整包的一半；第一次服务器缓存为空，会传全部约 195 MB。
