// What every page of the reader tells search engines, shared links and the cache, in both languages, read from the HTML
// the production server sends over the demo's content (e2e/demo-api.ts). The rules every page keeps are written once
// (its own address, the other language's, the picture); what is its own is in the table. An article's and a list's
// further tags are in reader-item.test.ts and reader-feed.test.ts. Run after `npm run build --workspace @amp/web`.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { headOf } from "./head.ts";
import { startDemo, startWeb, type Web } from "./web-server.ts";

let demo: Web, web: Web;
before(async () => {
  demo = await startDemo();
  web = await startWeb(demo.origin, { release: "search-tags" });
});
after(async () => {
  await web?.stop();
  await demo?.stop();
});

const LISTS = "public, max-age=0, s-maxage=30",
  FIXED = "public, max-age=300, s-maxage=300, must-revalidate",
  OWN = "private, no-store";
const HOME = ["AI-MINE（AI矿策）— 全球矿业资讯、法规政策与金属价格", "AI-MINE (AI Mining Policy) — Global mining news, policy and metal prices"] as const;
const SITE = [/^AI-MINE（AI矿策）用中文追踪全球金属矿业/, /^AI-MINE follows global metal mining/] as const;
/** Page, title in each language (AI-MINE follows it), the start of its description in each, how long it may be kept. */
const PAGES: Array<[path: string, titles: readonly [string, string], says: readonly [RegExp, RegExp], cache: string]> = [
  ["/all", ["全部矿业动态", "All mining news"], [/^AI矿策 收录的全部矿业动态/, /^Every mining story on AI-MINE/], LISTS],
  ["/hot", ["矿业热点榜", "Trending"], [/^近三天矿业领域讨论最多的事件/, /^The mining events drawing the most coverage/], LISTS],
  ["/daily", ["矿业日报", "Daily brief"], [/^AI矿策 每天 08:00/, /^The AI-MINE mining daily/], LISTS],
  ["/daily/archive", ["矿业日报 · 历史存档", "Daily brief · Archive"], [/^AI矿策 历史日报/, /^Past issues of the AI-MINE daily report/], LISTS],
  ["/topics", ["分类", "Topics"], [/^按国家与地区、金属、矿企聚合/, /^Metal mining topics by country and region/], LISTS],
  ["/topics/china", ["中国", "China"], [/^中国的矿业动态/, /^中国的矿业动态/], LISTS],
  ["/metals", ["金属价格", "Metal prices"], [/^官方机构定期发布的金属价格/, /^Metal prices published regularly/], FIXED],
  ["/policies", ["法律法规", "Laws & regulations"], [/^各地矿业法律法规最近改了什么/, /^What mining laws and regulations changed lately/], LISTS],
  ["/policies/rules", ["现在的规定 · 法律法规", "Rules now · Laws & regulations"], [/^现在的矿业规定/, /^The mining rules in force/], LISTS],
  ["/policies/rules/ar-rigi", ["大型投资激励制度（RIGI）", "Large investment incentive regime (RIGI)"], [/^投资够大的项目/, /^投资够大的项目/], LISTS],
  ["/policies/all", ["全部文件 · 法律法规", "Documents · Laws & regulations"], [/^各地和矿业有关的法律/, /^Laws, regulations, notices and drafts/], LISTS],
  ["/agent", ["让你的 AI 每天来看矿业新闻", "Have your AI read mining news every day"], [/^选好你关心的/, /^Choose what you follow/], LISTS],
  ["/about", ["关于", "About"], [/^关于 AI矿策：/, /^About AI-MINE\./], LISTS],
  ["/terms", ["使用规则", "Terms of use"], [/^本站网站、RSS、公开 API/, /^Rules for using the AI-MINE website/], FIXED],
  ["/privacy", ["隐私说明", "Privacy notice"], [/^本站如何处理浏览器本地数据/, /^How AI-MINE handles data/], FIXED],
  ["/changelog", ["更新日志", "Changelog"], [/^AI矿策 的功能更新/, /^What changed on AI-MINE/], FIXED],
];
/** Pages with a picture of their own when shared; the others show the site's. */
const PICTURES: Record<string, string> = {
  ...Object.fromEntries(
    ["/hot", "/daily", "/topics", "/agent", "/about", "/terms", "/privacy", "/changelog", "/feedback"].map((path) => [path, `/og/pages${path}.png`]),
  ),
  "/daily/archive": "/og/pages/daily.png",
  "/topics/china": "/og/topics/china.png",
};
/** Pages that are the reader's own: kept out of search engines. */
const HIDDEN: typeof PAGES = [
  ["/starred", ["追踪", "Tracking"], [/^保存在这台设备上的/, /^What you track and save/], LISTS],
  ["/feedback", ["反馈", "Feedback"], [/^告诉 AI矿策/, /^Tell AI-MINE what could be better/], FIXED],
  ["/more", ["设置", "Settings"], SITE, FIXED],
];

test("every page names itself, its other language and how long it may be kept", async () => {
  const pages = [...PAGES, ...HIDDEN].map(([path, titles, ...rest]) => [path, titles.map((name) => `${name} · AI-MINE`), ...rest] as const);
  for (const [path, titles, says, cache] of [["/", HOME, SITE, LISTS] as const, ...pages]) {
    const hidden = HIDDEN.some(([own]) => own === path);
    const links = { "zh-CN": path, en: path === "/" ? "/en" : `/en${path}`, "x-default": path };
    for (const [i, address] of [path, links.en].entries()) {
      const head = await headOf(web, address);
      assert.deepEqual(
        [head.title, head.canonical, head.alternates, head.robots],
        [titles[i], address, hidden ? {} : links, hidden ? "noindex, follow" : undefined],
        address,
      );
      assert.match(head.description!, says[i]!, address);
      assert.deepEqual(
        head.shared,
        { title: titles[i]!.replace(/ · AI-MINE$/, ""), description: head.description, url: address, image: PICTURES[path] ?? "/og/site.png" },
        address,
      );
      assert.equal(head.cache, cache, address);
    }
  }
});

test("only the whole home page names the site in search results", async () => {
  const types = async (address: string) => ((await headOf(web, address)).data?.flat() ?? []).map((data) => `${data["@type"]} ${data.name}`);
  assert.deepEqual(await types("/"), ["Organization AI-MINE", "WebSite AI-MINE"]);
  assert.deepEqual(await types("/?category=capital_ma"), []);
});

test("a page that is not there says so in one way, and is neither listed nor kept", async () => {
  for (const path of ["/no-such-page", "/items/none", "/story/none", "/topics/none", "/daily/2020-01-01", "/country/ZZ"])
    for (const [address, title] of [
      [path, "这里没有内容 · AI-MINE"],
      [`/en${path}`, "Nothing here · AI-MINE"],
    ] as const) {
      const { status, title: said, robots, cache, canonical } = await headOf(web, address);
      assert.deepEqual([status, said, robots, cache, canonical], [404, title, "noindex", OWN, undefined], address);
    }
});
