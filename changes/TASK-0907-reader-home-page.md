---
type: 优化
audience: 运营
title: 新版首页写好了
highlights:
  - 新版首页有了和现在一样的精选时间线（往下自动加载）、热点榜、资讯地图、本国动态和“↑ 有新资讯”提示。
  - 内容改从新版公开接口读取，将来 App 和其他 agent 用的是同一套接口。
  - 中英文、电脑和手机宽度下，新旧首页的文字逐字一致；精选还没开始、精选读不到这两种情况也一致。
reader_unchanged:
  paths:
    - apps/web/app/lib/home-country.ts
    - apps/web/app/lib/world-points.ts
    - apps/web/app/lib/zones.ts
    - apps/web/app/routes/country.tsx
    - apps/web/reader/feed/card.tsx
    - apps/web/reader/feed/days.tsx
    - apps/web/reader/feed/filters.tsx
    - apps/web/reader/feed/groups.tsx
    - apps/web/reader/feed/home-country.tsx
    - apps/web/reader/feed/map.tsx
    - apps/web/reader/feed/reads.server.ts
    - apps/web/reader/feed/timeline.tsx
    - apps/web/reader/feed/ui.tsx
    - apps/web/reader/feed/words.ts
    - apps/web/reader/i18n/locale.ts
    - apps/web/reader/lib/live.ts
    - apps/web/reader/lib/meta.ts
    - apps/web/reader/routes/all.tsx
    - apps/web/reader/routes/home.tsx
    - apps/web/reader/shell/ContentGuard.tsx
  reason: 新版首页和全部动态还没有加入新版页面清单（apps/web/reader-impl.ts 的 NEW_READER_PAGES 仍只有文章页），首页仍由现在的页面回答。现在页面里改的只是三份共用数据（本国选择、时区表、地图坐标）搬到 app/lib 后的引用路径，画面不变（本国块、国家页、地图的旧测试照旧通过）。
---

下一步把首页和全部动态一起加入清单上线（TASK-0908）。
