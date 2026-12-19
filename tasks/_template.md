# 任务卡模板

复制为 `tasks/TASK-nnnn.md`（编号递增、不复用），随实现同一个 PR 提交；动到受保护路径（`lanes.yaml` 的 `guarded:`）时卡先单独合并。`npm run check` 会检查字段和卡外文件。

```yaml
---
id: TASK-0000
lane: architect                 # lanes.yaml 里的泳道
title: 动词开头，一句话说清交付的行为
allowed_paths: [path/to/file.ts, tests/xxx.test.ts, tasks/TASK-0000.md]   # PR 改动的每个文件都要在这里
verify: [node scripts/dev/doctor.ts --check]  # 包含 npm run check，另补本任务的离线验证
contracts: {change: none}       # none | additive | breaking（breaking 要 ADR 和 Owner 决定）
integration_owner: root         # 改共享区（公共类型、根配置等）时必填
budget: {model_calls: 0}        # 允许的真实模型调用次数，默认 0
---
```

开工前读 [开发工作流](../Agent.md)，运行 `node scripts/dev/doctor.ts`。不可逆删除、高风险迁移、付费和正式对外发布须经 Owner 当次确认。

## 背景

2–5 句业务语言：谁遇到什么问题，做完后能怎样。

## 交付内容

## 同类问题

修问题时填：问题的模式、怎么搜的、一起改了哪些、有意不改的同类和理由。

## 不做

## 验收

可观察、可复核的结果，包括失败和重复执行时的表现。
