// The 2026-11-14/15 update as a short film (Owner 2026-11-21). Read on the server with its recording
// (recordings.server.ts) and sent with the page's data. Its figures are the recording beside it (snapshot.json, captured
// 2026-11-22 03:08 Beijing time by scripts/changelog-film-snapshot.ts); each scene's change is told in its own text, so
// the entry's lines keep to what the film does not show.
import type { Script } from "../../player/types.ts";

export const FILM_20261115: Script = {
  title: {
    zh: "首页先看本国，还有金属走势、热点榜和法规页新版式",
    en: "Your country first, plus metal trends, the hot list and the new regulation layout",
  },
  scenes: [
    { kind: "title", ms: 3500, heading: { zh: "这次更新", en: "In this update" } },
    {
      kind: "feed",
      ms: 8000,
      heading: { zh: "首页先看本国", en: "Your country first on the home page" },
      text: {
        zh: "在中国或阿根廷打开首页，先看到本国最新的 5 条动态，也可以换国家或选“全球”。",
        en: "Open the home page in China or Argentina and your country's 5 newest items come first; you can switch country or choose “Worldwide”.",
      },
      to: "/",
    },
    {
      kind: "trend",
      ms: 7000,
      heading: { zh: "金属走势线", en: "Metal price trends" },
      text: {
        zh: "每种金属多了一条走势线，只用官方公布的每一期价格，不补数、不估算。",
        en: "Each metal has a trend line drawn only from officially published prices, nothing filled in or estimated.",
      },
      to: "/metals",
    },
    {
      kind: "count",
      ms: 5500,
      heading: { zh: "热点榜", en: "Trending" },
      text: {
        zh: "热点榜每天统计最近 72 小时内被多家独立来源报道的矿业事件，不再分周几。",
        en: "Every day the hot list counts the mining events reported by several independent sources in the last 72 hours, whatever the weekday.",
      },
      to: "/hot",
    },
    {
      kind: "sideBySide",
      ms: 6000,
      heading: { zh: "法规页解读与原文并排", en: "Regulations: reading and official text side by side" },
      text: {
        zh: "法规页左边是解读、右边是原文，点条款号就跳到原文那一条。",
        en: "Regulation pages show the reading on the left and the official text on the right; select an article number to jump to it.",
      },
      to: "/policies",
    },
    { kind: "outro", ms: 4000, heading: { zh: "打开看看", en: "Take a look" } },
  ],
};
