---
name: verify
description: 把读者端真正跑起来看一眼，确认改动在电脑和手机尺寸下都是对的。改了读者能看到的页面、文案或样式之后，在说"完成"或提交之前使用。
---

# 实际跑起来看一眼

这个项目里"完成"指读者在公网、在手机上看得见的结果。测试和类型检查都通过，页面仍然可能是坏的：错位、空白、中英文混了、手机上挤成一团。所以改了读者看得到的东西，就把网站跑起来，打开改过的那一页，截图为证。

下面的步骤不需要数据库、模型或任何密钥，用的是仓库自带的合成数据，在没有屏幕的云端机器上也能跑。

## 1. 启动

```bash
npm ci
DEMO_API_PORT=3101 node e2e/demo-api.ts > /tmp/demo-api.log 2>&1 &
env -i PATH="$PATH" HOME="$HOME" API_BASE_URL=http://127.0.0.1:3101 npm run dev --workspace @amp/web > /tmp/web.log 2>&1 &
```

- `env -i` 不能省。网页进程发现环境里有任何名字以 `_TOKEN`、`_KEY`、`_SECRET`、`_PASSWORD` 结尾的变量就拒绝启动，这是有意的保护；开发机和云端会话的环境里几乎一定有这类变量。启动失败先看 `/tmp/web.log`。
- 等首页返回 200 再继续：`curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/`，通常两三秒。
- 中文界面在 `/`，英文界面在 `/en`。常用页面：`/all`、`/policies`、`/daily`、`/about`、`/items/<id>`（id 从首页链接里取）。
- 读者端有新旧两套（按页切换，见 `apps/web/reader-impl.ts`）。上面的命令跑的是旧版（`apps/web/app/`）。改的是重写版（`apps/web/reader/`）时，把最后一条命令里的 `npm run dev` 换成 `npm run dev:reader`，端口相同。

## 2. 看改过的那一页

电脑和手机各截一张。项目用的尺寸是电脑 1440×1000、手机 390×844：

```bash
npx --no-install playwright screenshot --channel chrome --viewport-size "390,844" --wait-for-timeout 1500 http://127.0.0.1:3000/<改过的路径> /tmp/shot-phone.png
npx --no-install playwright screenshot --channel chrome --viewport-size "1440,1000" --wait-for-timeout 1500 http://127.0.0.1:3000/<改过的路径> /tmp/shot-desktop.png
```

- 用机器上已有的 Chrome，不下载浏览器。
- 改动涉及深色模式加 `--color-scheme dark`；页面很长加 `--full-page`。
- 截完自己打开图片看：内容在不在、有没有错位或溢出、中英文是否各归各的。只确认"截图命令成功了"不算看过。

## 3. 再试一个应该失败的

确认改动没有让错误情况变得好看：

- 打开一个不存在的地址（如 `/no-such-page`），应该是 404 页面，不是空白或报错堆栈。
- 改了筛选、搜索或表单的，试一个空结果或非法输入，页面应当给出诚实的空状态，不显示假数据。

## 4. 整页重做时，请没参与的人走一遍

另起一个没参与制作的评审，只给它页面和界面标准（`docs/design/reader-design-principles.md` 第 3 节），让它以第一次来的读者身份走一遍。最多两轮，先修最影响使用的。小修不做这一步。

## 5. 收尾和汇报

```bash
pkill -f "e2e/demo-api.ts"; pkill -f "react-router dev --port 3000"
```

汇报时写明：打开了哪几个地址、各是什么尺寸、看到了什么，附上截图。没看的页面直接说没看。

## 这套办法看不到的

- 合成数据只覆盖读者端。后台（`/admin`）、采集、模型处理、真实数据下的表现不在其中；这些靠测试和上线后的线上核对。
- 重写版里有两处在合成数据下读不到，页面会如实显示"暂时无法加载"：卡片上"另有 N 家信源报道"的展开，和 `/agent` 页的简报预览。演示接口（`e2e/demo-api.ts`）没有它们要读的接口；这两处靠 `apps/web/tests/` 里的浏览器测试。
- 开发服务器和正式构建有差别。`npm run build --workspace @amp/web && node e2e/demo-shots.ts <输出目录>` 按正式构建截 5 张固定图；哪一页报错或没有演示内容，脚本会失败退出并说明是哪一张。截完仍要打开看。
