# 每周误差核对抽样

最后核对：2026-12-04。

## 这是什么

`scripts/accuracy-sample.ts` 每周从生产库只读抽一批样本，按判定手册（`docs/05-quality/selection-handbook.md`）给两个判定者背靠背判。抽四项：

| 项 | 抽什么 | 判定者回答的问题 | 系统的答案 |
| --- | --- | --- | --- |
| E1 预筛误杀 | 窗口内模型预筛最后一次判为 BLOCK 的稿 | 这篇该不该在“全部”里 | 不该 |
| E2 全部混入 | 窗口内读者在“全部”里看得到的稿（和列表用同一组条件） | 这篇该不该在“全部”里 | 该 |
| E3 精选错选 | 窗口内有精选稿的事件 | 这件事该不该进精选 | 该 |
| E4 精选漏选 | 窗口内在“全部”里、到截止时还没有任何精选稿（包括窗口之前选的）、最高分 45 及以上的事件，按最高分分 45～55、55 以上两层 | 这件事该不该进精选 | 不该 |

每项默认 80 条，各层按大小分配，每层至少 1 条。每项都记下各层的总体，误差按 `packages/backend/src/pipeline/accuracy/metrics.ts` 的 `measure` 算。抽哪几条由“周次 + 编号”的哈希决定：谁也挑不了抽哪几条。一周只抽一次：目录已经存在时脚本会拒绝运行，不会覆盖已经交给判定者的样本。

**只读、不调模型、不写数据。** 在一个只读事务里跑，事务内实测 `transaction_read_only` 为 on 才读。

## 怎么跑（Codex，生产，每周一次，负载低的时段）

```bash
docker compose exec -T api node scripts/accuracy-sample.ts                 # 上一个完整的北京周（周一 0 点到周一 0 点）
docker compose exec -T api node scripts/accuracy-sample.ts --until 2026-12-08T00:00:00+08:00
docker compose cp api:/tmp/aimine-eval/samples/<周> .
```

样本是内部材料：里面有没发布过的稿件标题和模型理由。只放私有评测仓库 `Crhis-CP/AI-MINE-eval` 的 `samples/<周>/`，公开看板 #348 只贴屏幕上的计数。判定格式和背靠背的规矩见该仓库的 README。
