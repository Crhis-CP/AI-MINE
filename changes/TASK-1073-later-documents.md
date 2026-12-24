---
type: 优化
audience: 运营
title: 法规写明后来被哪份文件改了、废止了
highlights:
  - 新文件写明废止、修改了哪一份，那一份的页首就写明是谁、哪天起、哪几条；认不准的写“还没核实”，不再当它有效。
  - 征求意见稿的正式文本公布以后，草案改成“正式文本已经公布”，两边互相点得开，追踪它的人会看到这一步。
  - 动了逐条对过的 116 份里的哪一份，那一份和那套规定都标明正在核对，运行告警里同时出现。
  - 义务、要点、相关文件很多的，先显示 8 条，点开看全部。
reader_unchanged:
  paths:
    - apps/web/reader/laws/address.ts
    - apps/web/reader/laws/blocks.tsx
    - apps/web/reader/laws/document.tsx
    - apps/web/reader/laws/model.ts
    - apps/web/reader/laws/parts.tsx
    - apps/web/reader/laws/rules.tsx
    - apps/web/reader/laws/words.ts
    - apps/web/reader/routes/law.tsx
    - apps/web/reader/routes/rule-set.tsx
  reason: 新版法律法规页面还没有上线；库里现有的法规都只有基本信息、没有写明和别的文件的关系，这些提示要等自动解读恢复以后才会出现。
---

起因：自动解读换了新版（TASK-1064），会写明一份文件改了谁、废止了谁，页面要接得住。
