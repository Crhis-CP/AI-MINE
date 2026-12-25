// The changelog's own words: the page, the notices of the large updates and the 2026.11 showcase. What an entry says
// comes with the data, in Chinese.
import { SITE } from "@amp/industry/site";
import type { Locale } from "../i18n/locale.ts";

/** One screen before and after the 2026.11 update: what changed on it. */
type Change = { title: string; text: string };

const ZH = {
  title: "更新日志",
  description: `${SITE.name} 的功能更新、优化、公告与下线记录。`,
  lead: "新功能、调整、下线，都写在这里。",
  byMonth: "按月份",
  month: "{year} 年 {month} 月 · {count} 条",
  ideas: "有想法或遇到问题",
  ideasText: "想要的功能、用着不顺的地方，都可以在反馈页告诉我们。",
  feedback: "去反馈",
  kinds: { 重大更新: "重大更新", 更新: "更新", 优化: "优化", 公告: "公告", 下线: "下线" },
  allChanges: "本次全部 {count} 项变化",
  // The notice of the test version.
  beats: ["测试上线", "试运行", "还在完善"],
  // How news is picked, drawn as a pipeline.
  pipelineTitle: "从采集到发布，一层层接上",
  pipelineText: "很多来源的消息进来，层层筛掉、合并，最后留下值得看的那一小部分。",
  pipelineName: "资讯处理流程",
  sources: ["部委", "协会", "矿企", "媒体", "交易所", "海外"],
  dropped: "无关 · 重复",
  // 2026.11.
  highlights: "本次更新亮点",
  star: "本次主角",
  map: "资讯地图",
  mapLead: "一眼看到矿业新闻发生在哪里",
  mapText:
    "首页顶部的地图按国家标出今天、近 7 天、近 30 天的资讯：圆点越大消息越多，涨得快的标成红色；鼠标移到圆点上才显示国家名，点一下就打开这个国家这段时间的全部资讯。",
  toMap: "去首页看地图",
  categories: ["资讯分成新的 9 类", "按文章量重新划分，每一类都有足够的内容；以前收藏的分类链接照常能用。", "按分类浏览"],
  nine: ["政策监管", "生产经营", "项目建设", "勘探资源", "并购融资", "市场价格", "技术装备", "安全环境", "会议观点"],
  storyline: ["事件脉络", "同一件事按进展排开，多家报道收在一起，关键数字的变化和接下来要关注的日期一目了然。", "看热点事件"],
  laws: ["法规逐条对照", "先选国家、再选主题，一层层找到法规；新旧版本逐条标出新增、修改和删除。", "打开法规政策"],
  metals: ["金属价格卡片", "每种金属一张卡片，先看最新价格和涨跌；报价异常跳动时只暂缓那一种。", "查看金属价格"],
  held: "待下期确认",
  beforeAfter: "改版前后",
  beforeAfterText: "同一页面、同一份演示数据；拖动画面中间的把手，比较改版前和改版后。",
  before: "改版前",
  after: "改版后",
  beforeOf: "改版前：{label}",
  afterOf: "改版后：{label}",
  drag: "拖动比较改版前后：{label}",
  changes: {
    logo: { title: "新标识“五臂星系”", text: "金色的五臂星系标识和字标，取代原来的方块文字标识。" },
    home: {
      title: "栏目移到顶部，首页有了资讯地图",
      text: "电脑上的栏目从左侧移到页面顶部，页面改为暖色纸面配金色；首页顶部是资讯地图。",
    },
    all: { title: "资讯分为 9 类，筛选合进一个面板", text: "分类按文章量重新划分；分类、来源和国家筛选放在同一个面板里。" },
    item: { title: "文章页", text: "标题和摘要统一用中文，AI 评分保留一位小数；正文可以切换宋体和黑体。" },
    storyline: { title: "事件脉络", text: "同一件事按进展先后排开，同一进展的多家报道收在一起。" },
    policies: { title: "法规政策动态", text: "先选国家或组织，再选主题，一层层找到法规。" },
    metals: { title: "金属价格卡片", text: "每种金属一张卡片，先看最新价格和涨跌；报价异常跳动时只暂缓那一种。" },
    more: { title: "手机上的“我的”", text: "分为内容、阅读设置、关于三组，还可以切换到英文界面。" },
  } satisfies Record<string, Change>,
};

export type ChangelogWords = typeof ZH;

const EN: ChangelogWords = {
  title: "Changelog",
  description: "What changed on AI-MINE: new features, improvements, notices and retirements.",
  lead: "New features, changes and removals are all recorded here.",
  byMonth: "By month",
  month: "{month}/{year} · {count} items",
  ideas: "Ideas or problems?",
  ideasText: "Features you want and anything awkward to use: tell us on the feedback page.",
  feedback: "Send feedback",
  kinds: { 重大更新: "Major update", 更新: "Update", 优化: "Improvement", 公告: "Notice", 下线: "Retired" },
  allChanges: "All {count} changes in this update",
  beats: ["Test launch", "Trial run", "Still improving"],
  pipelineTitle: "From collection to publication, one layer at a time",
  pipelineText: "News from many sources comes in, is filtered and merged layer by layer, and only the small part worth reading is kept.",
  pipelineName: "How news is processed",
  sources: ["Ministries", "Associations", "Miners", "Media", "Exchanges", "Overseas"],
  dropped: "Off-topic · repeats",
  highlights: "Highlights of this update",
  star: "The headline feature",
  map: "News map",
  mapLead: "See at a glance where mining news is happening",
  mapText:
    "The map at the top of the home page marks each country's news for today, the last 7 days or the last 30 days: bigger dots mean more news and fast risers turn red. Point at a dot to see the country's name; select it to open all of that country's news in this period.",
  toMap: "Open the map",
  categories: [
    "News in nine new categories",
    "Redrawn by article volume so every category has enough to read; saved category links still work.",
    "Browse by category",
  ],
  nine: [
    "Policy & regulation",
    "Operations & output",
    "Project development",
    "Exploration & resources",
    "M&A & financing",
    "Markets & prices",
    "Technology & equipment",
    "Safety & environment",
    "Events & opinion",
  ],
  storyline: [
    "Storyline",
    "One story laid out by its developments, with every outlet's report together and the key figures and dates to watch at a glance.",
    "See trending stories",
  ],
  laws: [
    "Clause-by-clause comparison",
    "Pick a country, then a topic, to find a regulation; old and new versions are compared clause by clause.",
    "Open regulations",
  ],
  metals: ["Metal price cards", "One card per metal with the latest price and change first; an unusual jump holds back only that metal.", "See metal prices"],
  held: "Awaiting next period",
  beforeAfter: "Before and after",
  beforeAfterText: "The same page with the same demo data: drag the handle in the middle to compare before and after.",
  before: "Before",
  after: "After",
  beforeOf: "Before: {label}",
  afterOf: "After: {label}",
  drag: "Drag to compare before and after: {label}",
  changes: {
    logo: { title: "The new five-arm galaxy mark", text: "A gold five-arm galaxy mark and wordmark replace the old square text logo." },
    home: {
      title: "Sections at the top and a news map on the home page",
      text: "On a computer the sections moved from the left to the top, the pages turned warm paper and gold, and the news map leads the home page.",
    },
    all: {
      title: "Nine categories and one filter panel",
      text: "Categories were redrawn by article volume; category, source and country filters sit in one panel.",
    },
    item: {
      title: "Article page",
      text: "Titles and summaries are in Chinese, AI scores keep one decimal, and the body text switches between serif and sans.",
    },
    storyline: { title: "Storyline", text: "One story laid out by its developments, with every outlet's report on a development together." },
    policies: { title: "Policy & regulation", text: "Pick a country or organisation, then a topic, to find a regulation." },
    metals: { title: "Metal price cards", text: "One card per metal with the latest price and change first; an unusual jump holds back only that metal." },
    more: { title: "“Me” on a phone", text: "Grouped into content, reading settings and about, with a switch to the English interface." },
  },
};

export function changelogWords(locale: Locale): ChangelogWords {
  return locale === "en" ? EN : ZH;
}
