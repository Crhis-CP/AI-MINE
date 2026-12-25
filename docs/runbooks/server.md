# 服务器与日常运维

上线看 [auto-update.md](auto-update.md)（自动）和 [registry-release.md](registry-release.md)（人工），磁盘与旧版本看 [release-retention.md](release-retention.md)，线上安全检查看 [SECURITY.md](../SECURITY.md)。

## 事实

| 项 | 现状 |
|---|---|
| 服务器 | 腾讯云轻量应用服务器，上海，Ubuntu 24.04，4 核 4 GB，3 Mbps，每月 300 GB 流量，按年买，到期日 Owner 掌握；系统盘可用约 42 GB |
| 域名解析 | 在火山引擎；**只加记录，不搬 nameserver** |
| `www` | 备案登记的首页地址，301 到主域名；旧的 `admin` 子域也 301 到主域名，都不能删 |
| 备案号 | 只放在服务器的运行配置里，生产环境没配就不开放公网 |
| 证书 | Caddy 自动签发，要占用 80 端口 |
| 异地备份 | 没有（Owner 2026-12-04 决定不做） |

换云厂商或换主机之前，先确认备案的接入信息。

## 不许做

全局 prune、强删镜像、删数据卷、重装系统、为了腾空间删业务数据。空间不够就先做有界清理，仍不够就停，不暂停网站的处理。

## 从备份恢复

1. 先套用最新的下架名单，再开放访问；恢复不能让撤下的内容在任何出口重新出现。
2. 付费账本恢复后要对账；结果不明的那几笔不当作没花过。
3. 许可已经收紧的原文，不因为恢复而重新公开。
4. 备份文件存在不算恢复成功，要真的打开网站核对。

## 数据保留

每日维护删 7 天前的分享图缓存、30 天前的代理图缓存；每小时清完成超过 2 天的队列任务（`packages/backend/src/operations/retention.ts`、`packages/backend/src/jobs/queue-retention.ts`）。AI 回答原文暂不清理，要清先问 Owner。

## 给 Owner 看候选版本

预览是单独的 Compose 工程，运行一个已经核对过的镜像，只读正式接口，不连业务数据。

1. 口令的 SHA-256 摘要 `PREVIEW_PASSWORD_HASH` 在服务器上安全录入，口令至少 32 字节随机数，Owner 从安全录入渠道取。
2. 预览域名走 CDN 但禁用缓存；没带口令应得 401，关着时应得 503。
3. `deploy/preview/preview.sh up <镜像>`，后面可以加小时数（1–24，默认 2）；`status` 看剩余时间，`down` 立刻关。开之前主机至少要有 1 GiB 空闲内存。
4. 主机或 Docker 重启后它保持关闭。核对过页面再把地址给 Owner。

## 本地演练回滚

`make local-release-check SHA=<提交> PREVIOUS_IMAGE=sha256:<正常镜像> CANDIDATE_IMAGE=sha256:<候选镜像> RECORD=<回执路径>`：只用本机已有的镜像，装上候选版、出故障、退回，全程不连正式服务器。候选失败时命令仍以非零退出，看回执里的 `failedPhase`、`passed`、`cleaned`。
