---
type: 优化
audience: 运营
title: 键盘展开列表后，焦点稳稳落在新的一行
highlights:
  - 用键盘按“再看几条”这类按钮，焦点本来就会走到新出现的第一行；页面刚打开、还在忙的那一瞬间按，偶尔会落空，下一次 Tab 要从页顶重来，现在不会了。
reader_unchanged:
  paths:
    - apps/web/reader/lib/reveal.ts
    - apps/web/reader/tracking/board.tsx
    - apps/web/reader/item/tools.tsx
  reason: 只改了移动键盘焦点的时机，从“画完以后再移”改成“新的一行出现时就移”。页面上的字、按钮、顺序和样子都没有变。首页、追踪、事件页和法规页的新版还没有上线；文章页的分享菜单，只有在页面刚打开的一瞬间按方向键才可能碰到。
---

起因：main 上一次检查里，首页“再看 4 个国家”那条测试等不到焦点。原因和修法写在 `apps/web/reader/lib/reveal.ts`。
