---
type: 优化
audience: 运营
title: 删掉已经没人调用的代码
highlights:
  - 删掉开场动画撤下后留在代码里的启动脚本，以及几个已经没有调用方的后台函数和接口类型。
  - 两份逐字节相同的浏览器测试工具只留一份。
reader_unchanged:
  paths:
    - apps/web/app/components/shell/intro-boot.ts
  reason: 开场动画在 TASK-0719 已经撤下，这个启动脚本从那时起没有任何页面引用；删掉它不改变任何页面的内容、样式或操作，所以不写入读者更新日志，也不改 industry/release-note.json。
---

开场动画撤下后留在代码里的启动脚本、批量重放失败稿件（后台接口早已关闭）的函数、只剩测试在用的旧写法和没人引用的接口类型一起删掉。读者和后台的功能都不变。
