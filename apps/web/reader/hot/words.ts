// The hot ranking's words in both interface languages.
import type { Locale } from "../i18n/locale.ts";

const some = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const ZH = {
  title: "矿业热点榜",
  most: (hours: number, count: number) => `过去 ${hours} 小时，矿业领域讨论最多的 ${count} 件事`,
  updated: (time: string) => `${time} 更新`,
  empty: "暂时没有热点",
  emptyText: "还没有足够多来源共同讨论的事件。",
  topThree: "热度前三",
  others: "其余热点",
  rank: (rank: number) => `热度排名第 ${rank} 位`,
  latest: "最新进展",
  heat: "热度",
  heatIndex: "热度指数",
  peak: (heat: number, ago: string) => `峰值 ${heat} · ${ago}`,
  line: (peak: number, ago: string) => `近 24 小时热度走势；最高 ${peak}（${ago}）`,
  gaps: "，部分时段缺少可比数据",
  ago: (hours: number) => (hours ? `${hours} 小时前` : "现在"),
  heatAt: (ago: string, heat: number | null) => (heat === null ? `${ago} · 缺少可比数据` : `${ago} · ${heat}`),
  /** The outlets of an entry: the first two by name, and how many there are. */
  outlets: (names: string[], count: number) => (count > names.length ? [names.join("、"), `等 ${count} 个来源`] : [names.join("、"), "报道"]),
  sources: (count: number) => `${count} 个来源`,
  voices: (count: number) => `${count} 个独立参与方`,
  badge: { surge: "爆", new: "新", rising: "发酵中" },
  badgeMeans: { surge: "讨论快速增加", new: "首报 6 小时内", rising: "讨论仍在增加" },
  up: "扣除时间自然衰减后，较 6 小时前",
  upBy: (percent: number) => `热度上升 ${percent}%`,
  flat: "持平",
  flatMeans: "6 小时内没有新的报道",
  down: "降温",
  downMeans: "24 小时没有新的报道",
  entered: "新上榜",
  how: "热度怎么算",
  howText: [
    "热度来自参与同一事件的独立账号与机构，重复采集只算一次，并按 24 小时半衰期衰减；只写日期的来源从我们第一次看到它时算起。它衡量讨论活跃程度，不是报道质量评分。",
    "榜单每天统计过去 72 小时。至少两家独立来源报道才上榜，按热度最多列出 50 件，不够也不凑数。趋势和 6 小时前比，先扣除时间带来的自然衰减：有新的来源加入才算升温，没有新报道算持平，一天没有新报道算降温。趋势只比较持续覆盖的同一组信源；它反映我们的监测范围，不代表全网人数。缺少可比历史时，不展示趋势线。",
    "信源名单只展示可公开阅读的报道来源；讨论参与者还包括只计入热度的账号与机构。同一机构的多个渠道可能合并计数，新闻稿转发平台和发稿方本身算一家，因此参与者不一定多于信源数。点击事件可查看各方报道与观点。",
  ],
};
export type HotWords = typeof ZH;

const EN: HotWords = {
  title: "Trending",
  most: (hours, count) =>
    count === 1 ? `The most-discussed mining event of the past ${hours} hours` : `The ${count} most-discussed mining events of the past ${hours} hours`,
  updated: (time) => `Updated ${time}`,
  empty: "Nothing trending yet",
  emptyText: "No event is being covered by enough sources yet.",
  topThree: "Top three by heat",
  others: "Other trending events",
  rank: (rank) => `Heat rank ${rank}`,
  latest: "Latest",
  heat: "heat",
  heatIndex: "Heat index",
  peak: (heat, ago) => `Peak ${heat} · ${ago}`,
  line: (peak, ago) => `24-hour heat trend; highest ${peak} (${ago})`,
  gaps: ", some periods lack comparable data",
  ago: (hours) => (hours ? `${hours} h ago` : "now"),
  heatAt: (ago, heat) => (heat === null ? `${ago} · no comparable data` : `${ago} · ${heat}`),
  outlets: (names, count) => (count > names.length ? [names.join(", "), `and ${count - names.length} more`] : [names.join(", "), ""]),
  sources: (count) => some(count, "source"),
  voices: (count) => some(count, "independent participant"),
  badge: { surge: "Hot", new: "New", rising: "Building" },
  badgeMeans: { surge: "Discussion rising fast", new: "First reported within 6 hours", rising: "Discussion still growing" },
  up: "vs 6 hours ago, net of the natural decay of time",
  upBy: (percent) => `Heat up ${percent}%`,
  flat: "Steady",
  flatMeans: "No new reports in 6 hours",
  down: "Cooling",
  downMeans: "No new reports in 24 hours",
  entered: "New",
  how: "How heat is calculated",
  howText: [
    "Heat comes from independent accounts and organisations taking part in the same event; repeated collection counts once, and it decays with a 24-hour half-life; a source that gives only a date counts from when we first saw it. It measures how active the discussion is, not the quality of the reporting.",
    "The ranking covers the past 72 hours, every day. An event needs at least two independent sources; up to 50 events are listed by heat, and the list is never padded. The trend compares with six hours earlier after taking out the natural decay of time: it rises only when new sources join, stays steady without new reports, and cools after a day without them. It only compares the same set of continuously covered sources; it reflects our monitoring range, not the whole web. Without comparable history, no trend line is shown.",
    "The source list only shows publicly readable reports; discussion participants also include accounts and organisations that only count toward heat. Several channels of one organisation may be counted together, and a press-release wire counts as the issuer itself, so participants are not always more than sources. Select an event to see each side's reports and views.",
  ],
};

export const hotWords = (locale: Locale): HotWords => (locale === "en" ? EN : ZH);
