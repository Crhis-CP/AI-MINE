# 自动更新：服务器自己取核验过的新版本

服务器每 5 分钟看一次有没有新签发的版本。有，就先下载，等 60 分钟，再备份、换上、盯 15 分钟；中间任何一步不对，自动换回上一版。程序是 `deploy/auto_update.py`，装在 `/usr/local/lib/aimine-maintenance/`，由 `aimine-auto-update.timer` 定时运行。人工通道（`release-one.sh`、`production-release.sh`）原样保留。

## 边界

- **它只换 api、web、worker（和一次性的 setup）用的镜像**：`.env` 里至多三个键（`APP_IMAGE`、`AMP_RELEASE`、`SELECTION_CONFIRMED_VERSION`），加上重建这几个容器。
- **服务器上以 root 运行的东西从不来自新版本**：更新程序自己、`docker-compose.yml`、Caddyfile、systemd 单元都只能由人登录服务器更换。新版本改了 compose 或 Caddyfile，状态会显示“要有人先在服务器上换好”，不会自己装。
- **退回不碰数据库**：只停新容器、写回那三个键、按旧镜像重建。所以每个数据库改动都必须让上一版程序照常能跑；做不到的要走下面的“退不回去的改动”。
- 服务器上没有任何能登录 GitHub 或镜像仓库的凭据，也不开入站通道。

## 谁能让服务器装上新版本

只有 GitHub 上 `verify.yml` 在 main 上手动触发的那次运行能签出发布单。签名用 Sigstore 的一次性证书，没有长期私钥可偷。更新程序逐项按相等核对证书里的仓库编号、工作流、分支、触发方式和运行编号，再按单子里的摘要取镜像；镜像差一个字节 Docker 就拒收。编号只增不减，旧单子重放无效。

因此能让新版本上线的，是能把代码合进 main 并能手动触发工作流的 GitHub 账号。发现账号可能被盗时，先按下一节停掉自动更新，再处理账号。

## 怎么停

| 做法 | 在哪做 | 多久生效 |
|---|---|---|
| 后台“设置”页的“暂停自动更新” | 网站后台 | 下一次检查，最多 5 分钟；正在备份的也会在切换前停下 |
| 作废某一版：运行 `release-revoke.yml` | GitHub 网页 | 5 分钟内；24 小时内自动装上的会退回上一版 |
| `python3 /usr/local/lib/aimine-maintenance/auto_update.py pause 原因` | 服务器 | 立刻 |
| `systemctl disable --now aimine-auto-update.timer` | 服务器 | 立刻，彻底停用；正在切换的会先退回再停 |

作废不收回已经登记的更新日志。暂停只挡“开始装新版本”。已经切换到一半的会照常做完或退回，不会停在中间。后台设的暂停在后台解除，服务器上设的用 `resume` 解除，互不覆盖。

## 服务器上的命令

都以 root 运行，前面是 `python3 /usr/local/lib/aimine-maintenance/auto_update.py`：

| 命令 | 作用 |
|---|---|
| `status` | 现在的状态、模式、没做完的安装、线上版本 |
| `pause [原因]`、`resume` | 暂停、恢复 |
| `rollback` | 退回自动更新装上的这一版，不限时间；上一版镜像已被清理就会拒绝，改走人工发布 |
| `confirm <版本号前 12 位>` | 允许装一个含“退不回去的改动”的版本 |
| `handover` | 人工接手：停定时器、暂停、关掉没做完的安装。交还时 `systemctl start aimine-auto-update.timer` 再 `resume` |

日志：`journalctl -u aimine-auto-update.service`。每次结果在 `/opt/aimine/.ops/auto-update/history.jsonl`，失败版本的容器日志在同目录 `logs/`。

## 状态是什么意思

| 状态里的话 | 该做什么 |
|---|---|
| 线上已经是最新签发的版本 | 不用管 |
| 已下载，某时之后安装 | 等待期。要拦就暂停或作废 |
| 没有装成，已退回…… | 看 `logs/` 和原因，修好后重新签发。同一张单子不会再试 |
| 退回还没有完成 | **马上看**。程序已换回旧版，但健康检查没过，多半是数据库不通。它每 5 分钟再试 |
| 正在运行的程序和 .env 写的版本对不上 | 有人手工操作过。核对 `docker ps` 和 `.env`，理顺后自动恢复 |
| 线上程序被手工改过 | 容器里 `/app` 有改动，重建会丢。确认不要了再重建容器 |
| 这份发布单要装在 X 上，线上是 Y | 线上版本变过。按现在的版本重新签发 |
| 硬盘不够 | 见 `release-retention.md`。7.5 GB 底线不放宽 |
| 要先更新服务器上的更新程序 | 按下节重新运行 `install` |
| 某个状态文件读不懂 | 不要删。先看内容，再决定修还是 `handover` |

状态每次运行都会写进后台。**超过 30 分钟没有新状态，说明更新程序没在跑**，用 `systemctl status aimine-auto-update.timer` 看。

## 首次安装、更换这套程序

前提：线上那一版的代码里已经有 `deploy/auto_update.py`，并且是人工通道核验后装上的。在服务器上以 root 运行：

```bash
python3 -B /opt/aimine/deploy/auto_update.py install
```

它会依次：核对线上版本、compose 和 Caddyfile 与这一版一致、容器没有被手工改过；放好工具和 systemd 单元；**用退回时的同一个函数把线上这一版原样重建一次**，证明退回这条路走得通（后台任务先收尾，网站中断几秒）；只看不装地跑一次；最后才启用定时器。任何一步不对就停下，不启用。先试看几天可以加 `--mode shadow`，转正再运行一次不带参数的。

以后更换工具（新版本改了上述文件，状态里 `tools` 显示 `outdated`）用同一条命令。人工发布会顺带更换其中三个维护文件，不影响自动更新。

这条命令不替换 `docker-compose.yml` 和 Caddyfile。那两个文件变了，先走一次人工发布。

## 退不回去的数据库改动

删表、删列、改名、改类型、收紧约束这类改动，旧程序在新结构上可能跑不了。发布侧会把它们列进发布单，服务器看到就停下等人。确认备份和时机后，在服务器运行 `confirm <版本号>`，下一次检查就会装。这样装上的版本如果失败，自动退回**不保证**旧程序能用，要准备人工恢复数据库。能拆成“先加、下一版再删”的，就不要走这条路。

## 备份和硬盘

- 每次切换前备份数据库和上传文件，格式和人工发布的一样，少了程序归档（旧镜像就是旧程序，`recovery-point.json` 里 `programs` 是 `image`）。
- 成功后由维护器按“现役加一个回退”清理（`release-retention.md`）。
- **没有切换就放弃的那次**（暂停、硬盘不够、断电），数据库一个字没变，那次自己做的副本当场删掉。
- **切换后又退回的那次**，备份留着，不自动删。里面是切换前最后一刻的数据，要不要删由 Owner 定。
- 失败的新镜像会删掉，需要时能从仓库重新下载；旧日志只留最近 12 份。

## 签名的信任根

`deploy/sigstore-root.json` 是 Sigstore 公共实例的信任根，内容与 npm 自带的 `@sigstore/tuf` 种子文件和官方 TUF 目标一致（sha256 `6494e21ea73fa7ee769f85f57d5a3e6a08725eae1e38c755fc3517c9e6bc0b66`）。Sigstore 换证书机构时它要跟着换，否则新单子验不过、更新停住，线上不受影响。发布侧签完会先用仓库里的这份自验，验不过就不发出。换法：从新版 npm 的种子文件取出 `trusted_root.json`，与 `https://tuf-repo-cdn.sigstore.dev` 核对，改仓库里这份并走独立审查，随人工发布上线后在服务器重新运行 `install`。

## 演练

`sudo python3 -B deploy/rehearse_update.py` 在一台可以扔掉的机器上用两个真实发布过的镜像、真 PostgreSQL、真 Compose 走一遍：装上、退回、故意弄坏的版本、每个阶段强行杀掉、重启、作废。机器上已有别的 `/opt/aimine` 或 `amp` 容器时它拒绝运行，**不要在生产服务器上试**。
