// The words around a changelog film: its poster, its storyboard and the player. What a film itself says is in its script.
import type { Locale } from "../../i18n/locale.ts";

const ZH = {
  highlights: "本次更新亮点",
  storyboard: "分镜",
  taken: "画面为 {date} 的截取",
  play: "播放演示：{title}（约 {seconds} 秒）",
  view: "查看分镜：{title}",
  demo: "演示 · 约 {seconds} 秒",
  cannotPlay: "这个浏览器放不了动画，下面是同样内容的分镜。",
  failed: "演示没读出来，下面是同样内容的分镜。",
  items: "{count} 条",
  topOf: "热点榜前 {count} 件",
  reading: "解读",
  original: "原文",
  sketch: "示意图",
  chooseCountry: "选择国家",
  withdrawn: "（该条已撤下）",
  topOfList: "热点榜上排在前面的 {count} 件",
  hotRule: "最近 {hours} 小时内被至少两家独立来源报道的矿业事件，按热度排列。",
  trend: "{metal}价格走势，共 {count} 期",
  /** Where a scene's subject lives, by its address. */
  ways: { "/": "打开首页看本国最新动态", "/metals": "查看金属价格", "/hot": "看现在的热点榜", "/policies": "打开法规政策" } as Record<string, string>,
  // In the player.
  official: "官方公布的每一期价格，不补数、不估算",
  hot: "热点榜",
  topRule: "热点榜上排在前面的 {count} 件 · 最近 {hours} 小时 · 至少两家独立来源报道",
  revisions: "修订痕迹",
  dialog: "{title} · 演示",
  about: "动画演示，内容与页面上的分镜相同。空格键播放或暂停，Esc 关闭。",
  replay: "重播",
  pause: "暂停",
  resume: "播放",
  progress: "播放进度",
  scene: "第 {at} 段，共 {count} 段",
  length: "约 {seconds} 秒",
};

export type FilmWords = typeof ZH;

const EN: FilmWords = {
  highlights: "Highlights of this update",
  storyboard: "Storyboard",
  taken: "Snapshot of {date}",
  play: "Play the demo: {title} (about {seconds} s)",
  view: "View the storyboard: {title}",
  demo: "Demo · about {seconds} s",
  cannotPlay: "This browser can't play the animation; the storyboard below shows the same scenes.",
  failed: "The demo couldn’t be loaded; the storyboard below shows the same scenes.",
  items: "{count} items",
  topOf: "Top {count} on the hot list",
  reading: "Interpretation",
  original: "Original",
  sketch: "Illustration",
  chooseCountry: "Choose a country",
  withdrawn: "(removed)",
  topOfList: "the top {count} on the hot list",
  hotRule: "Mining events reported by at least two independent sources in the last {hours} hours, ranked by heat.",
  trend: "{metal} price trend, {count} periods",
  ways: {
    "/": "Open the home page for your country's latest news",
    "/metals": "See metal prices",
    "/hot": "See the hot list now",
    "/policies": "Open regulations",
  },
  official: "Each officially published price, nothing filled in or estimated",
  hot: "Trending",
  topRule: "The top {count} on the hot list · last {hours} hours · at least two independent sources",
  revisions: "Revision marks",
  dialog: "{title} · demo",
  about: "An animated demo with the same content as the storyboard on the page. Space plays or pauses; Esc closes.",
  replay: "Replay",
  pause: "Pause",
  resume: "Play",
  progress: "Playback progress",
  scene: "Scene {at} of {count}",
  length: "About {seconds} s",
};

export function filmWords(locale: Locale): FilmWords {
  return locale === "en" ? EN : ZH;
}
