# 事件归组切换口：规则先判（TASK-0741）

最后核对：2026-12-04。

## 这是什么

资讯归组重写（DEC-79，切换路线见 [TASK-0740](https://github.com/Crhis-CP/AI-MINE/blob/6f5cad1f0a5d3ffc1b0bb4fe1530ab3876968c6b/tasks/TASK-0740.md)）的第一个切换口。所有归组都经 `packages/backend/src/events/engine.ts`；设置键 `events.engine` 为 `"rules"` 时，一篇稿子先交给新管线 `packages/backend/src/pipeline/events/rules-first.ts`：

- **只接一种稿子**：换了网址、正文几乎一字不差的转载稿，或同一页面重新采集换了地址（同内容哈希、近乎相同的正文；开了向量时还有“确定重复”）。条件全部满足才接：第一次归组、没有任何归属、没有重新归组请求、没有人工决定、不是历史稿、编辑类信源、内容分析通过且是单一事件带事实框架，而且**一次模型调用都不需要**（被比较的事实里没有公开精选、附近没有精选背景）。
- 接了就直接并入规则认定的那个事实，**不调模型**；写法与现网“同网址并入”一致：报道归属（第一方信源且事实还没有主报道时作主报道并改标题）、热度信号、归组判定（`verdict='same-fact'`，清单里 `engine: "rules"` 和所用规则）、精选价值“没有已公开精选的相关报道”，再重新发布这一篇。
- 其余稿子一律照走现网，和开关关着时一样。新管线出错（暂停除外）只记一行日志 `[event-engine] rules-first failed …`，这篇交给现网归组：最坏多花一次模型调用，不会漏归组。

省下的是现网对这类转载稿的那一次“关系判断”调用。读者看到的归属与现网让模型答“同一次发生”时相同。

## 开关

没有这一行、或值不是 `"rules"`，就是现网；**默认关**。每个 worker 进程最多一分钟读一次，改了一分钟内生效，不用发布、不用重启；写入时在锁内再读一次，关掉以后已经判定、正在等锁的稿子也不再按规则写入。读开关出错时这篇照走现网。编辑要求的重新归组（`force`）和讨论帖不经规则。

打开（生产库一条语句，Codex 按 [TASK-0740](https://github.com/Crhis-CP/AI-MINE/blob/6f5cad1f0a5d3ffc1b0bb4fe1530ab3876968c6b/tasks/TASK-0740.md) 第 3 步的放行条件执行）：

```sql
INSERT INTO settings(key, value, updated_by) VALUES ('events.engine', '"rules"', 'deploy')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
```

关闭：

```sql
UPDATE settings SET value = '"live"', updated_by = 'deploy', updated_at = now() WHERE key = 'events.engine';
```

关掉之后已经按规则并入的稿子留在原处；要重判，在后台对它们发重新归组（走现网）。

## 打开前先确认

1. 事件影子 `events.shadow` 已在生产打开满 14 天（`docs/runbooks/event-shadow.md`）。
2. 对照达标：`node scripts/shadow-agreement.ts --days 14`，规则判“同一件事”、依据为内容哈希或正文指纹的行，与现网现在的归属一致率 ≥ 98%，这些稿子没有人工纠正。
3. 当前生产版本包含本卡代码（`events/engine.ts` 里有 `rulesFirstEnabled`）。

## 打开后看什么

- 按规则并入了多少：`SELECT input_manifest->>'rule' AS rule, count(*) FROM grouping_decisions WHERE input_manifest->>'engine'='rules' AND created_at > now() - interval '1 day' GROUP BY 1;`
- 失败退回现网的日志：worker 日志里的 `[event-engine]`。
- 人工纠正：后台把按规则并入的稿子拆出或改归属的次数（审计日志 `content.detach`）。出现一次就看是哪条规则的问题。
- 影子对照：打开后按规则并入的稿子，影子行与现网必然一致，不能再用来量一致率；打开前的对照才算数。

## 已知局限

- 判定在锁外先做一次筛掉大部分稿子；要写入的，在同一把归属锁内按当时的数据**再判一次**，并核对开关、材料版本、来源日期版本、信源仍是编辑报道、第一方标记、是否转成历史稿、人工决定、目标事实（仍在、未被合并、目标报道仍是有效成员且未撤下）。再判结果不是同一条规则、同一个目标（例如期间出现了要问价值的公开精选或精选背景、同网址稿件已归到别的事实），就交回现网。代价是被接的稿子在归属锁里多做一次召回（6,000 篇池约半秒）。
- 只接第一次归组；重新采集出新版本、要求重新归组的稿子照走现网。
