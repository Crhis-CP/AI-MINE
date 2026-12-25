# 法规信源：空跑、换配置、启用

最后核对：2026-12-24。

## 这是什么

法规线盯哪些信源由 Owner 定，登记在 `industry/policy-sources.json`；每个信源从哪里取、附件怎么取、眼下到哪一步，看 `modules/policy/README.md` 的“试点信源”。这里只写在服务器上怎么操作。

发布时的 `setup` 步骤会运行 `scripts/seed.ts`：登记表里新出现的信源建好但不启用，已经在库里的一概不动。所以：

- 新信源（CN-P02、AR-P02、AR-P03，以及库里还没有的）发布后就在库里，配置和许可都是新的，直接空跑、启用。
- 库里已有的信源，登记表改了以后要用下面的命令换上去，不要在后台手工抄。

## 命令

`list` 以外的命令都接受 `--ids A,B` 或 `--country CN`，一次最多 10 个，加 `--dry-run` 就只看不写。人在后台改过配置或许可的、停用了的信源不会被动，命令会说出是谁在什么时候改的；核对过、确定要盖掉，再加 `--over-manual`。

```bash
# 1. 看差在哪里：behind.settings 是和登记表不同的配置项，behind.hosts 是许可里还缺的主机
docker compose exec -T worker node scripts/policy-sources.ts list

# 2. 许可补上同一公报的另一个主机（附件或公开的 PDF 在那里）。只有后台账号能写许可，所以在 api 容器里跑
docker compose exec -T api node scripts/policy-sources.ts permit --ids AR-007,AR-011 --dry-run
docker compose exec -T api node scripts/policy-sources.ts permit --ids AR-007,AR-011

# 3. 换上登记表的配置：现场读一遍列表和最新一份文书，都读通了才写
docker compose exec -T worker node scripts/policy-sources.ts apply --ids AR-001 --dry-run
docker compose exec -T worker node scripts/policy-sources.ts apply --ids AR-001

# 4. 启用：同样先现场读通；配置或许可和登记表不同的不启用
docker compose exec -T worker node scripts/policy-sources.ts enable --ids AR-001 --dry-run
docker compose exec -T worker node scripts/policy-sources.ts enable --ids AR-001

# 5. 停用：不再取新文书，已存档、已公开的都不变
docker compose exec -T worker node scripts/policy-sources.ts disable --ids CN-002
```

- `permit` 只加主机，不改哪些用途允许、哪些不允许。许可换了版本，这个信源已存档的文书各叫醒一次，按新版本重存一版；读者照旧看原来的页面，直到新的一版公开。原来有详细解读的，新的一版先只有基本信息，等解读用存着的回答重做一遍才补回来；解读只在模型半价的时段做，所以避开工作日 9:00～12:00 和 14:00～18:00（北京时间）再 `permit`。正文没变的，问过模型的不再花钱；从没问过的，每份花一次初筛（不到 0.01 元）。这一国已经有详细解读在公开的，等它用现在的程序考过线再 `permit`：重存的一版只能由现在的程序写，还没过线，页面就先退回基本信息，过线以后自动补回来。按 2026-11 的看板记录，AR-007、AR-011 没有启用过，应当没有存档；运行之前用下面的 SQL 数一数，`archived` 就是会重存的份数。
- `apply` 不改启用与否。换上以后，这个信源已存档的文书各叫醒一次（一天之内本来就要复查的，照原来的时间）：重取一次页面，补上附件，标题、文号、机关照新规则读。正文和附件都没变的不再花钱；补到了附件的算新的一版，要再花一次初筛。
- 每条结果里的 `changes` 列出每一项的旧值（`stored`）和新值（`registered`）。把输出留着，换回旧配置要用。结果里有 `dates` 时，说明读公布日期的设置也变了，已经不在列表上的旧文书会丢掉日期。这一次只有 AR-011 应当有：它没有启用过，上面的 SQL 里 `archived` 是 0（或者没有这一行）就照常换。别的信源出现，或者 AR-011 已有存档，先贴回 #348 问，不要直接换。
- 同一主机的两次请求要隔够时间（门多萨 31 秒，司法部法规库 10 秒），所以一个信源可能要跑一分多钟；报 `deferred` 就过一会儿再跑，不要并着跑同一主机的信源。

```sql
SELECT source_id, count(*) AS known, count(expression_id) AS archived
FROM policy.material_workflows GROUP BY source_id ORDER BY source_id;
```

## 只读空跑

要细看某个信源读出什么，用空跑命令。它不连数据库、不写入、不调模型；每个主机先读 robots.txt，禁止的不读，请求之间至少 3 秒，网站或登记表要求更长的照更长的等：

```bash
docker compose exec -T worker node scripts/policy-pilot-discover.ts --source AR-011 --detail 2
```

看这几样：

| 输出 | 应当是 |
| --- | --- |
| `status` | `ok` |
| `counts.officialDocuments` | 大于 0。CN-P02 的“征求意见”栏可能一件也没有，看两个栏目合起来的数 |
| `details[].status` | `identity_ok` |
| `details[].told` | 标题、文号、机关和网页上印的一致；`link` 点得开 |
| `details[].files.read[].status` | `ok`；`robots_disallowed` 和 `outside_permission_scope` 说明这份附件不会取，页面上会写明 |
| `details[].reading.notices` | 空，或者说清楚哪一部分没读 |

`robots_disallowed`、`listing_failed`、`identity_failed`、`unreachable` 原样贴回 #348，不改配置绕过，也不换程序名去试。

## 恢复法规线时的顺序

法规线眼下暂停。考试过线以后（`docs/runbooks/exam.md` 的“法规考试”），按当次交接的版本号做：

1. 恢复采集之前，把已经启用的中国信源停用（`list` 里 `enabled` 为 `true` 的那几个），等中国的考试过线再开。采集开关管的是整条法规线，不分国家。
2. 阿根廷：`list` 看差异；`permit` AR-007、AR-011；`apply` AR-001、AR-007、AR-008、AR-010、AR-011；空跑 AR-P02、AR-P03；再逐个 `enable`。AR-001 被网站拒绝（403）时停下，贴回 #348，不要反复试。
3. 恢复采集和处理，看两天。
4. 中国过线以后：`apply` CN-002、CN-004、CN-005、CN-007、CN-010、CN-P01；空跑 CN-P02；再逐个 `enable`。

`apply` 一定在 `enable` 和恢复采集之前：一份文书的条文结构，每存一版只整理一次，先恢复就会照旧配置整理。

每一步把命令输出贴回 #348。停止条件：某个信源连着两次读不通，或者 `told` 和网页对不上。

## 退回

- 单个信源：后台“信源”里停用，已存的原件保留。
- 换回旧配置：在后台这个信源的页面把 `changes` 里的旧值填回去，存成草稿，“预览抓取”通过后按“应用配置草稿”。
- 整站退回到旧版本：旧代码认不得新配置，换过配置的信源会停在“缺少配置”，不再取新文书，已公开的不变。几天内会再升上来的不用管；要在旧版本上接着收，先照上一条换回旧配置。
- 整条线：把 `POLICY_PILOT_ENABLED` 关掉并重启，或者在后台“运行控制”里暂停法规线。
