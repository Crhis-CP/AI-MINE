# 法规底账：补一份、核一遍、撤一份

底账在 `industry/laws/`：一套规定一个 JSON，里面是这套规定的每一条，和写过它的每份官方文件（原来怎样、现在怎样、第几条、官方原文）。没归进哪套规定的放 `ar-others.json` 这类文件。“现在怎么规定”“这条规定改过几次”都由各份文件的生效日排出来，不另存一份。读取代码在 `modules/policy/backend/laws/`，公开地址见 `docs/03-data/02-public-api-contract.md` §4.1。

对读者公开的开关是 `industry/laws/index.ts` 的 `LAW_REGISTER_PUBLIC`。Owner 点头以前是 `false`，公开接口里没有底账的内容。

## 补一份文件

1. **取官方原文。** 只用下表的官方网站，每个站第一条请求先读 robots.txt。转述、新闻稿、搜索摘要、别处的译文和自动解读都不能当依据。
2. **写进所属那套规定的 JSON**，字段见 `industry/laws/index.ts` 的 `LawDocument`。要紧的几条：
   - 引文从原文逐字抄，中间跳过的地方写“ … ”；出自附件的写 `in`。
   - 中文里的每个数、每个日子都要能在引文里找到。是算出来的（例如“公布后第 9 天起生效”），把算法写进 `derived`。
   - “原来”只在三种情况下有：前面的文件写过同一条（自动接上，不用再写）；找到了旧条文（写 `before` 和 `before_from`）；原文自己说了旧数。都没有就留空，在 `open` 写“旧条文没取到”。以前根本没有这条规定，写 `"change": "new"`。
   - 征求意见稿写 `"kind": "draft"` 和意见截止日，意见怎么提、发到哪里写进 `comment_how`。它不改变“现在怎么规定”。只管一个项目的写 `"kind": "project"`。
   - 编号写成 `ar-decreto-105-2026` 这样，用了就不再改：它就是读者看到的网址，追踪的人也靠它认。
   - 写 `added`：哪天补进来的，写了就不再改。追踪这套规定的人靠它知道有新的一份，公布得早、补得晚也看得到。
3. **核对。** 网页存成 `.html`；PDF 用 `pdftotext -layout`、Word 用 `soffice --convert-to html` 转成文字。

   ```bash
   node scripts/laws-check.ts --text ar-decreto-105-2026 原文.html         # 正文；顺带打印 checked.sha256 要填的指纹
   node scripts/laws-check.ts --text ar-decreto-482-2026 附件.txt anexo     # 附件里的引文
   node --test tests/laws-register.test.ts
   ```

4. **改 `coverage.json`**：这个地方的官方文件查到了哪一天。没查全的不要写日期，页面会照实说。
5. **请第二方对一遍**：另一个会话只拿官方原件，不看作者的结论。只有基本信息、没写“变了什么”的不用。

## 定期核一遍

```bash
node scripts/laws-check.ts --live                     # 打开每份文件的官方网页，看引文还在不在；同一个站一份一份来，约 3 分钟
node scripts/laws-check.ts --live ar-me-1154-2026     # 只核一份；公报偶尔回 429，隔一会儿单独再来
```

`✗` 是引文不在了，照下一节处理；`－` 是没核成（打不开、是 PDF），不算错。云端环境要先 `export NODE_USE_ENV_PROXY=1`。

## 告警来了

| 告警 | 意思 | 怎么办 |
|---|---|---|
| 有一份法规的官方原文换了内容 | 库里存到了和核对那天不一样的正文，这一页已自动标明“原文有更新，正在核对” | 打开官网对照。只是排版或勘误：把 `checked.on` 改成今天。规定真的变了：改 JSON，走“补一份”的第 3、5 步。随下次发布生效后标记和告警自动消失 |
| 认不准库里哪一份是它 | 同一文号在库里有好几份，网址又都对不上，程序没有合并 | 查明是哪一份，把它的官方网址加进这份文件的 `aliases` |

## 撤下一份

- 库里也有同一份：在后台下架，立刻生效，七个地址里都不再出现。
- 只在底账里：从 JSON 里删掉，它写过的规定会自动退回上一份文件的说法，随下次发布生效。
- 整个底账先收起来：`LAW_REGISTER_PUBLIC` 改回 `false`，随下次发布生效。

## 官方网站

| 地方 | 用哪里 | 要注意 |
|---|---|---|
| 阿根廷全国 | 公报 `www.boletinoficial.gob.ar/detalleAviso/primera/<编号>/<年月日>`；老法律用 `servicios.infoleg.gob.ar` 的修订后全文 | 公报的附件要从正文页下载；robots.txt 不让取 `/segunda` |
| 萨尔塔 | `boletinoficialsalta.gob.ar` | |
| 圣克鲁斯 | `boletinoficial.santacruz.gob.ar` | |
| 中国全国 | `www.gov.cn`、`www.mem.gov.cn`、`www.chinamine-safety.gov.cn`、`fgk.chinatax.gov.cn`、`www.cgs.gov.cn`（自然资源部文件的转载） | `www.cgs.gov.cn` 不让取 .doc、.pdf；转载的要在 `open` 里说明是哪里转载的 |
| 中国地方 | 各省、市自然资源厅（局）网站 | |

不用的：`www.mofcom.gov.cn`（robots.txt 全站不让取）、`flk.npc.gov.cn`（禁止自动访问）、`shanghai.chinatax.gov.cn` 和 `ghzyj.gz.gov.cn`（拦自动访问，不绕）。
