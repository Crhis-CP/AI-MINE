---
type: 优化
audience: 运营
title: 新版关于页写好了
highlights:
  - 新版关于页把口号下面换成四个数字（跟踪信源、收进动态、进入精选、编成日报）和一幅圆点流程图：灰色圆点进来，被选中的变成金色走到日报。
  - 新增“过去 24 小时”圆点图，每小时一列，一眼看出消息什么时候进来、哪些小时有精选；数字来自统计接口新增的逐小时计数，24 小时相加与原有的当日数完全一致。
  - “刚进精选”每 4 秒上移一条，“正在跟踪”的信源名称两行缓慢滚动；鼠标或键盘停在上面时都会停下，系统设置了减少动态效果时不自动滚动。
reader_unchanged:
  paths:
    - apps/web/reader-impl.ts
    - apps/web/reader/about/flow.tsx
    - apps/web/reader/about/hours.ts
    - apps/web/reader/about/words.ts
    - apps/web/reader/routes.ts
    - apps/web/reader/routes/about.tsx
    - apps/web/reader/styles/ios.css
    - apps/web/reader/styles/motion.css
  reason: 关于页只登记进可切换页面清单（apps/web/reader-impl.ts 的 READER_PAGES），没有加入 NEW_READER_PAGES，/about 仍由现在的页面回答。样式文件只新增两个颜色变量和四个动效类名，已上线的新版页面没有用到。统计接口多出的逐小时字段是可选的，现在的关于页不读它，画面不变。
---

下一步单独一张卡把 /about 加入新版页面清单上线，并给 Owner 看预览。
