# 法规线新写入侧（计划 2.13）

> **已开工**（TASK-0920 路线，2026-12-08）：DEC-79 一次一块的顺序轮到法规线。新写入侧的代码放这里，旧写入侧（`../domain/**`、`../jobs.ts`）只做接线所需的最小改动。

这里放法规线重写后的写入侧：取得原件之后的提取、条款、变化与发布前判定。现有代码：`reading/`（取正文，TASK-1062：网页、PDF、扫描件、Word 和附件都变成段落，见上级 README“读原件”；替换了 `../domain/extraction.ts` 和逐页看图的 `../domain/vision-*.ts`）；`news-originals.ts`（新闻反查官方原文，TASK-0923：公开资讯正文链到的官方原件，凡某法规信源的单份原件规则能认的，经内容模块记为该信源的材料，`via` 为 `news_link`；本身不写 SQL，不调用模型；没记成的链接和游标一起存在巡检结果里，隔 5 分钟起逐次加倍重试，最多 12 次）；`attachment-recheck.ts`（附件单独核对，TASK-1047：复查时网页没变也重新取已存附件、比对内容，由 `../domain/capture.ts` 调用）；`exam/`（法规考试，TASK-1060：题卷、读者页文字、监考、假卷、判分和报告，纯函数，模型和文件都从外面传进来；把旧写入侧各步串起来的 `../exam-chain.ts` 因为要引用旧写入侧，放在这个目录外面，用法见 `docs/runbooks/exam.md`）。分区见上级 README“代码分区”。

- **可以引用**：`../core/` 里的确定性代码、`../publication/policy-provisions-project.ts`、`../pilot.ts`，以及法规模块已经在用的引擎入口（`@amp/backend/...`）。其中几个文件会间接带进旧代码，见下一条。
- **不引用旧写入侧**：`../domain/**`、`../jobs.ts`、`../provider.ts`。直接引用会被 `scripts/verify/legacy-zones.ts`（遗留区 `policy-write`）拦下，但检查只看直接引用；一个文件不在遗留区引用方名单上，只说明它不直接引用旧写入侧。间接路线：`core/originals.ts`、`core/metadata.ts`、`core/public-state.ts`、`core/automation-profile.ts`、`core/identity-fields.ts` 经引擎里的法规转发 `packages/backend/src/policy/fallback-quality.ts` 间接碰到 `domain/fallback-quality.ts`，读取接口 `../read.ts`、`../relations.ts`、`../reports.ts`、`../compare.ts`、`../http.ts` 经 `core/public-state.ts` 也走这条路，`../publication/policies-project.ts` 经 `core/metadata.ts` 也是。路线明细和开工前要定的事见上级 README“代码分区”。取正文用 `reading/`，不要经 `structurePolicyRevision`（现在 `../domain/structure.ts`）。
- **不写旧写入侧的表**：条款结果不写 `policy.revision_structures` 和 `policy.revision_provisions`。现行发布读这两张表（`core/provision-store.ts` 的 `readPolicyProvisions`），写进去就会改动读者看到的内容。例外是 `reading/`：它已经接替旧程序取正文，结果照旧存 `policy.document_extractions`，用新的配方名和旧结果并存。
- **数据归属**：带 SQL 的新文件在 `scripts/verify/data-ownership-map.json` 的 `fileModules` 里登记归属：写 `policy.*` 表登记 `policy`，写 `publication.policy_*` 表登记 `publication`。
