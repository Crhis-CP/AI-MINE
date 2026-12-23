# 自动更新：服务器自己取核验过的新版本

服务器每 5 分钟看一次有没有新签发的版本。有，就先下载，等 60 分钟，再备份、换上、盯 15 分钟；中间任何一步不对，自动换回上一版。换一次版或退回一次，网站有几秒没有应答（演练机器上约 4 秒）；新版本起不来、或者装上后页面打不开时，两三分钟内换回；它把数据库拖垮时，约十一分钟内换回。程序是 `deploy/auto_update.py`，装在 `/usr/local/lib/aimine-maintenance/`，由 `aimine-auto-update.timer` 定时运行。人工通道（`release-one.sh`、`production-release.sh`）原样保留。

## 边界

- **它只换 api、web、worker（和一次性的 setup）用的镜像**：`.env` 里至多三个键（`APP_IMAGE`、`AMP_RELEASE`、`SELECTION_CONFIRMED_VERSION`），加上重建这几个容器。
- **服务器上以 root 运行的东西从不来自新版本**：更新程序自己、`docker-compose.yml`、Caddyfile、systemd 单元都只能由人登录服务器更换。新版本改了 compose 或 Caddyfile，状态会显示“要有人先在服务器上换好”，不会自己装。
- **退回不碰数据库**：只停新容器、写回那三个键、按旧镜像重建。所以每个数据库改动都必须让上一版程序照常能跑；做不到的要走下面的“退不回去的改动”。也因为这样，退回之后修好的那一版必须原样带着失败那一版的数据库改动文件（名字和内容都不变），少了就会被拒绝：“数据库里有新版本不认识的改动”。
- **一次只退一版**：退回之后的那一版如果也被作废了，它不会自己再往前退，只在状态里大声说出来。
- 服务器上没有任何能登录 GitHub 或镜像仓库的凭据，也不开入站通道。

## 谁能让服务器装上新版本

只有 GitHub 上 `verify.yml` 在 main 上手动触发的那次运行能签出发布单。签名用 Sigstore 的一次性证书，没有长期私钥可偷。更新程序逐项按相等核对证书里的仓库编号、工作流、分支、触发方式和运行编号，再按单子里的摘要取镜像；镜像差一个字节 Docker 就拒收。编号只增不减，旧单子重放无效。

因此能让新版本上线的，是能把代码合进 main 并能手动触发工作流的 GitHub 账号。发现账号可能被盗时，先按下一节停掉自动更新，再处理账号。

能往镜像仓库写标签的人伪造不了单子，但能让服务器看不到最新的作废单。怀疑仓库被人动过时用“暂停”，不要只靠作废。

## 怎么停

| 做法 | 在哪做 | 多久生效 |
|---|---|---|
| 后台“设置”页的“暂停自动更新” | 网站后台 | 下一次检查，最多 5 分钟；正在下载的停下，正在备份的在切换前停下 |
| 作废某一版：运行 `release-revoke.yml` | GitHub 网页 | 通常 5 分钟内；正好在下载或观察另一版时最多约 10 分钟。24 小时内自动装上的会退回上一版 |
| 服务器上的 `pause 原因` | 服务器 | 立刻 |
| 服务器上的 `handover` | 服务器 | 彻底停用，重启服务器也不会再开始。做到一半的先收拾完整再停，最多等 15 分钟 |

- **人工暂停最优先**：暂停期间不下载、不切换，收到作废也不动网站，只在状态里提醒。要退就运行 `rollback`，或者解除暂停。
- 已经切换的那一次不受暂停影响，照常观察完，不正常就退回，不会停在中间。
- 后台设的暂停在后台解除，服务器上设的用 `resume` 解除，互不覆盖。
- 不要只用 `systemctl disable --now aimine-auto-update.timer`：它只关掉“下一次”，正在进行的那次会接着做完。
- 几次作废都有效，后一张不会取消前一张。作废不收回已经登记的更新日志。

## 服务器上的命令

都以 root 运行，前面是 `python3 -B /usr/local/lib/aimine-maintenance/auto_update.py`：

| 命令 | 作用 |
|---|---|
| `status` | 现在的状态、定时器开没开、模式、没做完的安装、网站正不正常、线上版本 |
| `pause [原因]` | 暂停 |
| `resume` | 解除服务器上的暂停，并打开定时器 |
| `rollback` | 退回自动更新最近装上的这一版，不限时间；上一版镜像已被清理就会拒绝，改走人工发布。正在装的那一版刚被它拦下或退回时，它只告诉你已经退回，不会再多退一版；真要再退一版，照它给的写法加上版本号 |
| `confirm <版本号前 12 位>` | 允许装一个含“退不回去的改动”的版本 |
| `handover` | 人工接手：关掉定时器、暂停，把做到一半的收拾完整（没切换的放弃，切换到一半的退回，已经换上正在观察的留下，之后仍可用 `rollback` 退）。交还时运行 `resume` |
| `mode shadow`、`mode on` | 只看不装、自动安装。`on` 要求装着的这份程序在这台机器上演练过退回 |
| `install` | 安装或更换这套程序，见下 |

日志：`journalctl -u aimine-auto-update.service`。每次结果在 `/opt/aimine/.ops/auto-update/history.jsonl`，失败版本的容器日志在同目录 `logs/`。

## 状态是什么意思

| 状态里的话 | 该做什么 |
|---|---|
| 线上已经是最新签发的版本 | 不用管 |
| 已下载，某时之后安装 | 等待期。要拦就暂停或作废 |
| 没有装成，已退回…… | 看 `logs/` 和原因，修好后重新签发。同一张单子不会再试 |
| 退回还没有完成 | **马上看**。旧版可能还没起来，也可能起来了但健康检查没过（多半是数据库不通）。先用 `status` 看网站正不正常，再看日志里的原因。定时器开着，它每 5 分钟再试一次 |
| 退回还没有完成：有容器删不掉 | 网站已经换回旧版，只是卡住的后台任务占着位置，采集和处理停着。挑人少的时候重启服务器（网站中断一两分钟），之后它自己收尾 |
| 网站已经退回，但硬盘写不进去 | 网站没事。腾出空间，它会接着把记录做完 |
| 已退回 X，但它现在也不健康 | **马上看**。旧版重建了三次仍不健康，而数据库是通的。修好后以 X 为基线签发的新版本会照常安装 |
| 安装时的演练没有做完 | **马上看网站**。定时器每 5 分钟会再把网站拉起来；恢复后重新运行 `install` |
| 线上这一版现在不健康、网站现在也不正常 | **马上看网站**。自动更新没在动手，是网站自己的问题。以它为基线签发的修复版会照常安装 |
| 线上这一版已经被作废，但…… | 它没有自己退：暂停着，或者那一版不是自动更新最近装的、装上超过一天、旧镜像不在了。照后半句做 |
| 读不到有没有作废指令，先不装 | 服务器半小时没连上 ghcr.io，连上后自动继续 |
| 正在运行的程序和 .env 写的版本对不上 | 有人手工操作过。照“手工理顺”核对，对上之后自动恢复 |
| 线上程序被手工改过 | `docker diff amp-web-1` 里 `/app` 有改动（api、worker 同样看），重建会丢。确认不要了，运行“手工理顺”里的重建命令 |
| 这份发布单要装在 X 上，线上是 Y | 线上版本变过。按现在的版本重新签发 |
| 硬盘不够 | 见 `release-retention.md`。7.5 GB 底线不放宽 |
| 要先更新服务器上的更新程序 | 按下节重新运行 `install` |
| `attempt.json` 读不懂 | 不要删。先看 `status` 里网站正不正常，不正常照“手工理顺”做；再运行 `handover`（它把读不懂的记录改名留下）和 `resume` |
| `state.json` 读不懂 | 不影响退回。先 `pause`，把它改名留着，再 `resume`。它会把现在签发的那一版当成没见过的：刚失败过的那一版不想再试，就先在 GitHub 作废它 |
| `installed.json` 读不懂 | 改名留着即可。在装上下一版之前，`rollback` 和作废都退不了现在这一版 |

状态里的时间都是北京时间。状态每次运行都会写进后台。**超过 30 分钟没有新状态，说明更新程序没在跑**，用 `systemctl status aimine-auto-update.timer` 看。

## 手工理顺

自动更新的程序跑不起来、或者 `handover` 说没能收拾完的时候用。先 `handover`，再：

```bash
cd /opt/aimine
# 看：.env 写的是哪一版，容器跑的是哪一版（只看这几行，不要把整个 .env 打出来）
grep -E '^(APP_IMAGE|AMP_RELEASE|SELECTION_CONFIRMED_VERSION)=' .env
docker ps -a --filter label=com.docker.compose.project=amp --format '{{.Names}}  {{.Image}}  {{.Status}}'

# 上一版的这三行：没做完的安装记在 attempt.json；没有这个文件，就看最近一份备份里的
python3 -c "import json; print(*[line for lines in json.load(open('.ops/auto-update/attempt.json'))['old']['env'].values() for line in lines], sep='')"
grep -E '^(APP_IMAGE|AMP_RELEASE|SELECTION_CONFIRMED_VERSION)=' "$(ls -td /opt/aimine-backup/release-*/ | head -1)environment"

# 用编辑器把 .env 里这三行改成要的那一版（那一版没有的行就删掉），别的行不动。然后重建：
docker rm -f amp-update-setup
docker compose --project-name amp --env-file .env -f docker-compose.yml up -d --no-deps --no-build --pull never --force-recreate api web worker

# 核对：ok 是 true，release 是要的那一版
curl -s -H 'Host: aiminingpolicy.com' "http://$(docker port amp-web-1 3000/tcp)/api/health"
```

重建时报找不到镜像，说明那一版的镜像已经清掉了，走人工发布。理顺后把 `.ops/auto-update/attempt.json`（如果还在）改名留着，再 `resume`。

## 首次安装、更换这套程序

以 root 在服务器上运行。三种情况，做的事一样，只是从哪里取工具不同：

```bash
# 第一次，线上那一版已经带着这套程序（人工通道发布的）
python3 -B /opt/aimine/deploy/auto_update.py install

# 第一次，线上那一版比这套程序还早：从一个指定的镜像里取，摘要抄它那次运行的 registry.json
I=ghcr.nju.edu.cn/crhis-cp/ai-mine@sha256:<64 位摘要>
docker pull -q $I && docker run --rm --network none --entrypoint cat $I /app/deploy/auto_update.py > /root/auto_update.py &&
  python3 -B /root/auto_update.py install --from $I

# 以后更换
python3 -B /usr/local/lib/aimine-maintenance/auto_update.py install
```

工具总是从镜像里取出来，再由取出的那份接着做：不加 `--from` 就取**线上这一版的镜像**里的，所以从哪一份启动都不会装错版本；线上那一版带的比现在装着的旧，它会拒绝。`--from` 下载的镜像用完会打上 `amp-release:tools-…` 标签，由维护器一起清掉。它依次：

1. 核对服务器上的 `docker-compose.yml`、Caddyfile 与线上镜像自带的一致，容器没有被手工改过，网站健康；放好工具和 systemd 单元。
2. **演练退回**：用退回时的同一个函数把线上这一版原样重建一次，证明在这台机器上退得回来。先等后台任务收尾（最多 8 分钟，网站照常），再重启网站（演练机器上中断约 5 秒，生产机器会慢一些）。同一份程序证明过就不再做。
3. 只看不装地跑一次，启用两个定时器（自动更新；清理旧版本的 `aimine-release-retention.timer`，有人关掉过的不替他打开），最后才切到自动安装。

任何一步不对就停下，不启用。**中途断线、关掉窗口、断电都不要紧**：定时器 5 分钟内会把没做完的收拾好，之后再运行一次同一条命令。先试看几天可以加 `--mode shadow`，转正用 `mode on`，不中断网站。原来就暂停着的，装完仍然暂停，最后一行会说。

状态里 `tools` 显示 `outdated`，说明最新版本带了更新的工具，方便时重新运行 `install`。显示“要先更新服务器上的更新程序”时，那一版不能自动装：先人工发布一次含新程序的版本再运行 `install`，或者用 `--from` 指定那一版的镜像。人工发布会顺带更换其中三个维护文件，不影响自动更新。

这条命令不替换 `docker-compose.yml` 和 Caddyfile。那两个文件变了，先走一次人工发布。

## 退不回去的数据库改动

删表、删列、改名、改类型、收紧约束这类改动，旧程序在新结构上可能跑不了。发布侧会把它们列进发布单，服务器看到就停下等人。确认备份和时机后，在服务器运行 `confirm <版本号>`，下一次检查就会装。这样装上的版本如果失败，自动退回**不保证**旧程序能用，要准备人工恢复数据库。能拆成“先加、下一版再删”的，就不要走这条路。

任何数据库改动都不该长时间锁表：跑改动时旧版本还在对外服务，首页、列表、法规页和接口连续一分钟没有应答，这次改动就被打断并退回。

## 备份和硬盘

- 每次切换前备份数据库和上传文件，格式和人工发布的一样，少了程序归档（旧镜像就是旧程序，`recovery-point.json` 里 `programs` 是 `image`）。
- 成功后由维护器按“现役加一个回退”清理（`release-retention.md`）。
- **没有切换就放弃的那次**（暂停、硬盘不够、断电），数据库一个字没变，那次自己做的副本当场删掉。
- **切换后又退回的那次**，备份留着，不自动删。里面是切换前最后一刻的数据，要不要删由 Owner 定。
- 失败的新镜像会删掉，需要时能从仓库重新下载；旧日志只留最近 12 份。
- 同目录的 `reserve` 是给退回留的 64 MB 空档：新版本把硬盘写满时，先停掉它、再放出这块空间，退回才写得进 `.env`。不要删。

## 和人工通道的关系

- 两边共用 `/opt/aimine/.ops/release.lock`，不会同时动手；人工发布前仍建议先 `pause`，发完 `resume`。
- 自动更新装过又退回的提交，`.ops/release-<版本>-<时间>.json` 还在，`release-one.sh` 会要求先看过。看完把它改名（例如加 `.seen`）再发。没有切换就放弃的那次不留这个文件。

## 签名的信任根

`deploy/sigstore-root.json` 是 Sigstore 公共实例的信任根，内容与 npm 自带的 `@sigstore/tuf` 种子文件和官方 TUF 目标一致（sha256 `6494e21ea73fa7ee769f85f57d5a3e6a08725eae1e38c755fc3517c9e6bc0b66`）。Sigstore 换证书机构时它要跟着换，否则新单子验不过、更新停住，线上不受影响。发布侧签完会先用仓库里的这份自验，验不过就不发出。换法：从新版 npm 的种子文件取出 `trusted_root.json`，与 `https://tuf-repo-cdn.sigstore.dev` 核对，改仓库里这份并走独立审查，随人工发布上线后在服务器重新运行 `install`。

## 演练

`sudo python3 -B deploy/rehearse_update.py` 在一台可以扔掉的机器上用两个真实发布过的镜像、真 PostgreSQL、真 Compose 走一遍：装上、退回、故意弄坏的版本、每个阶段强行杀掉、重启、作废，有 systemd 的机器上还走一遍首次安装和安装中途断线。每一步都报网站最长多久没有应答。机器上已有别的 `/opt/aimine` 或 `amp` 容器时它拒绝运行，**不要在生产服务器上试**。
