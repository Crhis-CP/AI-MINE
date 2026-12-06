# 服务器数据精简（TASK-0772）

最后核对：2026-12-05。

Owner 2026-12-05 选了“按推荐全做”。代码部分随上线自动生效，一次性部分由 Codex 执行。删除和压缩都只限本文列出的范围；别的数据要动，另开卡、另问 Owner。

## 随上线自动生效

| 项 | 规则 | 在哪 |
|---|---|---|
| 分享图缓存 `/data/ogcache` | 每日维护删掉 7 天前的（原来 30 天）；删了下次请求时重画。首轮已手工做过（2026-12-05，1.13 GB） | `operations/retention.ts` |
| 代理图缓存 `/data/imgcache` | 仍为 30 天 | 同上 |
| pg-boss 已完成的任务 | 每小时第 25 分（计划任务 `ops.queue-retention`）删完成超过 2 天的。每轮只扫一次表，选出最多 20 万个候选，再按主键每批 5,000 个删（每批一个短事务，删时条件再核一遍），批间停 0.2 秒，一轮最多 5 分钟。每条语句等锁超过 250 毫秒、执行超过 2 秒就停，下一小时再来；两轮不会同时删（咨询锁）。失败、取消、未完成的任务，`news.events.shadow`，还没放行子任务的父任务（`blocking`），以及单例槽较新的都不删，仍按 pg-boss 原策略（7 天）；队列设置不改 | `jobs/queue-retention.ts`，`apps/worker/src/schedules.ts` |

每小时一轮的结果在 `job_runs`（`job = 'ops.queue-retention'`）的 `detail` 里：`candidates`（选出的候选）、`deleted`（删了多少）、`stoppedBy`（`done` 清完；`limit` 到了 20 万候选上限；`time` 到了 5 分钟；`busy` 等锁超时，如夜间压缩；`locked` 另一轮在删；`timeout` 某条语句超过 2 秒）、`remaining` 和 `oldestCompletedOn`（剩多少、最老的完成时间；`limit` 时另数一次，超时则为空）。

按 2026-12-05 03:00 的只读数（存量约 139 万行，每天新到期约 31 万），上线后约 7 小时清完存量；之后每轮应是 `done`，`remaining` 为 0。若连续多轮不是 `done` 且 `remaining` 不降（特别是一直 `timeout`），贴到 #348。一轮遇到意外的数据库错误时状态为 `failed`，`error` 里写着失败前已提交的批数和删除行数；进程被强停时那一行没有状态和 `finished_at`，这一轮删了多少未知（已提交的批次不会回滚），以表里的实际行数为准。删完后补查剩余量出错时，这一轮仍是成功，`remaining` 为空，`remainingError` 写着原因。20 万行只是行数上限，不是 WAL 上限：上线后前几轮记下 WAL 目录大小和可用空间的变化，贴到 #348；空间按实测算，不以计划中的删除或压缩量预支。分享图缓存的结果仍在每日维护（`ops.retention`）的 `prunedCache` 里。

AI 回答原文的清理推迟到约 2027-01（90 天以前的回执当时为 0 条），届时另开卡、再问 Owner。

## 一次性：删 11 月的旧程序包（按正向清单）

`.ops/releases`（盘点时 949,978,348 B）里混有 10-08 的 fc73d0328b21（含环境备份）和回退版本 2b0135fe8c3b 的制品，**不能整目录删**。

1. 持 `release.lock`，逐项列出：路径、对应提交、日期、大小、文件 SHA-256。
2. 只把同时满足以下条件的项放进删除清单：
   - 是程序包（程序归档或镜像归档），日期在 2026-11；
   - 对应提交不是现役 7f02ed9b，也不是回退 dcfdcfa48597、2b0135fe8c3b（以当时实际的三版为准）；
   - 没被任何恢复点、未决发布尝试或恢复绑定引用；
   - 路径和摘要与第 1 步一致。
3. 环境备份、10 月的项、证实不了无用的项一律保留。
4. 先把删前证据 JSON（清单和核实结果）写到 `.ops/`，再逐个删除清单上的路径，最后对照独占字节数和可用空间的变化，贴到 #348。

## 一次性：夜间压缩 `pgboss.job_common`

删行不会把空间还给硬盘，需要压缩一次。

**前提**：本卡上线已满 3 天，`ops.queue-retention` 最近几轮都是 `done`（存量已清完）。

**时间**：北京时间 03:00–05:00，避开每小时第 25 分起的清理：在 `job_runs` 里确认本小时那一轮已结束（`finished_at` 有值）再开始。它最多跑 5 分钟；撞上时它会在 250 毫秒内让开，压缩这边也会因 5 秒锁超时停下。

**全程持 `release.lock`**：从下面的容量和恢复点核对开始，到压缩结束后的健康核验做完，都在服务器上持 `/opt/aimine/.ops/release.lock`（与发布、回退、层缓存清理同一把锁，例如 `flock -w 15 /opt/aimine/.ops/release.lock <命令>`，或在一个持锁的 shell 里做完全部步骤）。否则发布或回退可能同时用掉刚测得的那份磁盘。拿不到锁就停，第二天再试。

**身份**：用对 `pgboss.job_common` 有表所有者权限的维护身份连接（pg-boss 建表用的那个），不要用应用的只读或业务角色。

```sql
-- 开始前（已持 release.lock）：可用空间不少于该表当前大小加 7.5 GiB 底线；WAL 和恢复点余量照正式预检口径核对
SELECT pg_total_relation_size('pgboss.job_common');
SET lock_timeout = '5s';
SET statement_timeout = '<距 05:00 的剩余分钟与 30 分钟中较小者>min';
VACUUM (FULL, ANALYZE, VERBOSE) pgboss.job_common;
SELECT pg_total_relation_size('pgboss.job_common');
```

- **核对真的压缩了**：`VERBOSE` 输出里要有 `vacuuming "pgboss.job_common"` 及其结果；出现 `WARNING: skipping "job_common" --- only table or database owner can vacuum it` 之类的“跳过”提示，或前后大小几乎不变，都**不算完成**，换有权限的身份再来。
- **取不到锁或超时**：停下，第二天同一时段再试。
- **影响**：压缩期间，处理、记账和后台任务链凡是碰到任务表都会等待，读者端网站不受影响。
- **结束后（仍持锁）**：检查站点健康、队列已恢复消费；记下前后大小、用时、可用空间和 WAL 目录大小，贴到 #348，然后再放锁。

只压缩这一次，以后靠保留期，表的大小会稳定下来。`receipts`、`receipt_attempts` 本卡不清，所以不压缩。
