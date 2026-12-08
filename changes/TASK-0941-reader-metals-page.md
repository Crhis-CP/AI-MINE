---
type: 优化
audience: 运营
title: 新版金属价格页写好了
highlights:
  - 新版金属价格页左边是各金属的最新价和涨跌，右边是选中金属的大走势图、区间最高最低和其他报价；手机上点哪个金属就在它下面展开。
  - 走势图每一期一个点，位置按实际日期和公布的数值来画，手指或鼠标放上去读出的就是那一期公布的价格；这些都有自动核对。
  - 旧页有的价格、折算、“较早期数据”“待下期确认”、来源与许可、说明和官方查询入口，新页一样不少；没有报价和读取失败两种情况各有说明。
reader_unchanged:
  paths:
    - apps/web/reader-impl.ts
    - apps/web/reader/metals/chart.tsx
    - apps/web/reader/metals/quotes.ts
    - apps/web/reader/metals/words.ts
    - apps/web/reader/root.tsx
    - apps/web/reader/routes.ts
    - apps/web/reader/routes/metals.tsx
    - apps/web/reader/styles/motion.css
    - apps/web/reader/styles/reader.css
  reason: 金属价格页只登记进可切换页面清单（apps/web/reader-impl.ts 的 READER_PAGES），没有加入 NEW_READER_PAGES，/metals 仍由现在的页面回答。新样式文件只新增几个动效类名，已上线的新版页面没有用到；新版外壳只是在同一页的查询参数变化时不再重读一份进程内不变的数据（版本号与站长验证码），画面与行为不变（reader-feed、reader-home、reader-item、reader-shell 测试照旧通过）。
---

下一步单独一张卡把 /metals 加入新版页面清单上线，并给 Owner 看预览。
