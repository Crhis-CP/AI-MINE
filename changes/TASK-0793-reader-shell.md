---
type: 优化
audience: 运营
title: 新版读者页面有了完整的页头、页脚和手机底栏
highlights:
  - 新版读者页面（还没有任何页面上线）换上与现在网站一样的外壳：电脑端页头的栏目、更多菜单、搜索框、中英切换、深浅色按钮，页脚的说明、链接和备案号；手机端顶栏和底部导航。
  - 打开的页面每分钟核对一次撤稿和新内容，规则与现在的页面相同：撤下的内容从页面移除并提示，新内容等读者点“加载最新”。
  - 电脑 1440、手机 390 宽度下，新旧外壳的截图对照一致。
reader_unchanged:
  paths:
    - apps/web/reader/i18n/locale.ts
    - apps/web/reader/routes/layout.tsx
    - apps/web/reader/shell/Chrome.tsx
    - apps/web/reader/shell/ContentGuard.tsx
    - apps/web/reader/shell/Footer.tsx
    - apps/web/reader/shell/Header.tsx
    - apps/web/reader/shell/Phone.tsx
    - apps/web/reader/shell/ThemeToggle.tsx
    - apps/web/reader/shell/Wordmark.tsx
    - apps/web/reader/shell/data.ts
    - apps/web/reader/shell/icons.tsx
    - apps/web/reader/shell/nav.ts
  reason: 只改新版读者页面。新版页面清单（apps/web/reader-impl.ts 的 NEW_READER_PAGES）仍为空，生产不设 READER_IMPL，每个地址仍由现在的页面回答；只有预览槽（READER_IMPL=new）看得到新外壳。
---

外壳是切第一页（文章详情）之前的前提。文章详情页由下一张任务卡写在新版里，再加入清单上线。
