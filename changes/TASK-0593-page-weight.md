---
type: 优化
audience: 运营
title: 第一次打开页面少下载约四分之一的脚本
highlights:
  - 中文页面不再下载英文界面的词表，所有页面共用的脚本从约118KB减到约90KB（压缩后）。
  - 网站标识的浅色、深色和小尺寸三个版本，只下载当前显示的那一个。
  - 带图的文章，第一张图照常加载，后面的图等读者滚动到附近再加载。
reader_unchanged:
  paths:
    - apps/web/app/components/Logo.tsx
  reason: 标识的样子、位置和大小都没变，只是被主题或屏幕宽度隐藏的那份图片文件不再下载；当前显示的那份照常出现。
---

内部优化，读者看到的页面、文字和排版都不变。本地测量（手机限速 1.6 Mbps）：页面可以点击的时间缩短约 0.3 秒，带 8 张图的文章缩短约 0.5 秒；测量方法和前后数字见 `https://github.com/Crhis-CP/AI-MINE/blob/7b907cbde3a0ed35f158eaec8a2d546e1fe0f1dc/docs/acceptance/speed-20261108/local-measurements.md`。
