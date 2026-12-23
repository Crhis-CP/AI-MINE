/**
 * 法规底账：逐条对过官方原文的矿业规定，“原来怎样、现在怎样、第几条、原文怎么写”。
 * 一套规定一个 JSON 文件；一条规定的先后不另存，由各份文件里写到它的条目按起用日排出来。
 * 纯数据，不连数据库；补写和核对的办法见 docs/runbooks/laws-register.md。
 */
import coverage from "./coverage.json" with { type: "json" };
import known from "./known.json" with { type: "json" };
import arGlaciers from "./ar-glaciers.json" with { type: "json" };
import arMiningInvestment from "./ar-mining-investment.json" with { type: "json" };
import arMiningRights from "./ar-mining-rights.json" with { type: "json" };
import arOthers from "./ar-others.json" with { type: "json" };
import arProvinces from "./ar-provinces.json" with { type: "json" };
import arRigi from "./ar-rigi.json" with { type: "json" };
import cnGreenMines from "./cn-green-mines.json" with { type: "json" };
import cnLand from "./cn-land.json" with { type: "json" };
import cnMineSafety from "./cn-mine-safety.json" with { type: "json" };
import cnMiningRights from "./cn-mining-rights.json" with { type: "json" };
import cnReporting from "./cn-reporting.json" with { type: "json" };

export type LawTheme =
  | "investment_company"
  | "mineral_rights"
  | "land_construction"
  | "safety_environment"
  | "labour_community"
  | "tax_finance"
  | "trade_transport";

/** 一套规定里的一条：编号固定不变，名字给读者看。 */
export interface LawRule {
  id: string;
  /** 写在这套规定自己的组里时的叫法。 */
  item: string;
  /** 离开这一组单独出现时的叫法（一份文件的卡片、搜索结果）；不写就是 item 自己已经说清。 */
  full?: string;
  /** 名字里有外行看不懂的词时，用一句话说清。 */
  about?: string;
  /** 同一件事的别的说法，只用来搜。 */
  words?: string[];
}

export interface LawSet {
  id: string;
  /** 地区代码，见 industry/jurisdictions。 */
  place: string;
  name: string;
  name_en: string;
  summary: string;
  groups: { title: string; title_en: string; rules: LawRule[] }[];
  /** 速查卡上的三条。 */
  facts: string[];
}

export interface LawChange {
  /** 归到哪一条规定；归不进去的不写，另写 item。 */
  rule?: string;
  item?: string;
  /** new 以前没有这条；changed 改了；removed 取消；restated 重写一遍、内容没变。 */
  change: "new" | "changed" | "removed" | "restated";
  now: string | null;
  /** “原来”：同一条规定前面已有文件写过的，不用再写；没有、又找到旧条文的写在这里并写明出处；没找到旧条文就不写。 */
  before?: string;
  before_from?: { title: string; url: string; clause: string; quote: string };
  /** 这一条单独的起用日，和整份文件的生效日不同才写。 */
  from?: string;
  note?: string;
  clause: string;
  quote: string;
  /** 引文出自哪个附件；不写就是正文。 */
  in?: string;
}

export interface LawDuty {
  who: string;
  modality: "must" | "may" | "must_not" | "exempt";
  action: string;
  when?: string;
  /** 没做到会怎样；原文没写就不写。 */
  otherwise?: string;
  clause: string;
  quote: string;
  in?: string;
}

export interface LawDay {
  /** 某一天，或每年的“月-日”。 */
  day?: string;
  every?: string;
  kind: "comment" | "apply" | "comply" | "file" | "pay" | "invest" | "effective" | "expires";
  what: string;
  who?: string;
  /** 说的是哪一条规定：读者点这个日子，直接到那一条。 */
  rule?: string;
  clause: string;
  quote: string;
  in?: string;
}

export interface LawDocument {
  id: string;
  place: string;
  /** rule 普遍规定；draft 征求意见稿；project 只管一个项目。 */
  kind: "rule" | "draft" | "project";
  instrument: string;
  number: string | null;
  authority: string;
  title: string;
  /** 比文号好认的叫法，例如“矿业法典”；不写就用文号。 */
  short?: string;
  original_title: string | null;
  language: string;
  url: string;
  aliases?: string[];
  attachments?: { id: string; title: string; url: string | null }[];
  dates: { signed?: string; published: string; effective?: string | null; comment_until?: string; expires?: string };
  /** 写着从哪天起施行（和管几年）的那一句；核对时照它重算生效日、到期日。法律自己没写的不填，算法写进 derived。 */
  starts?: { clause: string; quote: string; in?: string };
  /** 哪天对过原文；sha256 是当时官方正文（去掉标签和空白）的指纹，用来发现官网换了内容。 */
  checked: { on: string; sha256: string };
  /** 哪天补进底账；首批（LAW_FIRST_BATCH）不写。追踪它的读者靠这个知道哪几份是新来的，写了就不再改。 */
  added?: string;
  importance: 1 | 2 | 3 | 4 | 5;
  themes: LawTheme[];
  /** 没有写到某条规定、但属于这套规定的，在这里点名。 */
  sets?: string[];
  headline: string;
  summary?: string;
  /** 为什么改：官方自己说的理由；in 指引文出自哪个附件（多是官方解读）。 */
  why?: { text: string; quote: string; in?: string };
  /** 征求意见稿：意见怎么提、发到哪里。 */
  comment_how?: { text: string; quote: string; in?: string };
  changes?: LawChange[];
  duties?: LawDuty[];
  ahead?: LawDay[];
  repeals?: { title: string; document?: string }[];
  project?: {
    name: string;
    place: string;
    company?: string;
    minerals?: string[];
    /** 申报的、能算进最低投资额的投资（美元）。 */
    amount_usd?: number;
    joined?: string;
    invest_by?: string;
  };
  /** 原文没写的，或我们没取到的。 */
  open?: string[];
  /** 推算出来的日期和数，写明怎么推的。 */
  derived?: Record<string, string>;
}

export interface LawFile {
  sets?: LawSet[];
  documents?: LawDocument[];
}

export interface LawCoverage {
  place: string;
  /** 官方来源逐天看到这一天；null 是只收了几份，没有逐天看。 */
  until: string | null;
  how: string;
}

/** JSON 的字段由 tests/laws-register.test.ts 逐条核对。 */
export const LAW_FILES = Object.freeze([
  arRigi,
  arMiningInvestment,
  arMiningRights,
  arGlaciers,
  arProvinces,
  arOthers,
  cnMiningRights,
  cnMineSafety,
  cnLand,
  cnGreenMines,
  cnReporting,
] as unknown as readonly LawFile[]);
export const LAW_SETS: readonly LawSet[] = Object.freeze(LAW_FILES.flatMap((file) => file.sets ?? []));
export const LAW_DOCUMENTS: readonly LawDocument[] = Object.freeze(LAW_FILES.flatMap((file) => file.documents ?? []));
/** 首批文件放进底账的日子。 */
export const LAW_FIRST_BATCH = "2026-12-23";
/** 每个地区查到哪一天、怎么查的。 */
export const LAW_COVERAGE = Object.freeze(coverage as readonly LawCoverage[]);
/**
 * 数据库里早就有、还没有解读，逐份看过标题和正文、确实和矿业有关的文书（2026-12-23 看完当时的 215 份）。
 * “全部文件”只列矿业文书：底账里的、初筛判为矿业的、已有完整解读的，和这里点名的；没列的地址照常能打开。
 */
export const LAW_KNOWN = Object.freeze(known as readonly { url: string; note: string }[]);

/** 底账对读者公开了没有：Owner 2026-12-23 定了随新页面公开，第二方拿原件对完六轮。改回 false，接口就只给数据库里的内容。 */
export const LAW_REGISTER_PUBLIC: boolean = true;
