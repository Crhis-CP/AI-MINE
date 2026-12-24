---
type: 优化
audience: 运营
title: 新的法律法规首页，旧一点的手机也打得开
highlights:
  - 新的法律法规首页用了一个 iOS 17.4 才有的功能，更早的手机打开只剩“暂时无法加载”；上线前查出来改掉了，读者没有碰到过。
  - 以后每个读者页面，都会按网站支持的最老版本（iOS 16.4、Chrome 111）自动开一遍，打不开就不能合并。
reader_unchanged:
  paths:
    - apps/web/reader/laws/lists.ts
  reason: 只换了把同一天的几件事归到一起的写法，算出来的结果一样，页面上的字、顺序和样子都没有变；受影响的新版法律法规首页还没有上线。
---

起因：上线前的整体审查发现 `apps/web/reader/laws/lists.ts` 用了 `Map.groupBy`。同类的上一次是 `AbortSignal.any`（`apps/web/app/lib/older-browsers.ts`）。
