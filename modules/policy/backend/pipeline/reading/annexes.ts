/**
 * What a document says of its annexes, and which of them the archive does not have (TASK-1062). Pure. An amending text
 * names annexes of other documents in every second line, so a mention is placed by the words around it: the document's
 * own, another document's, or neither. A mention that says neither is no annex yet, but it is not passed over: the
 * reader is told of it, because most sources do not list their annexes and the text is all there is to go by.
 *
 * What was fetched is told apart by what the files say themselves: the words that link them, the heading they begin
 * with, the file number on their pages. Nothing stands in for an annex silently that may be something else.
 */
import { readingOf, within } from "../../core/ar-sentences.ts";
import { ANNEX_GOES_ON, ZH_LIKELY_GOES_ON } from "../../core/provisions.ts";
import { quotationEnd } from "../../core/zh-sentences.ts";
import { standsIn } from "./likeness.ts";

export type Annex = {
  /** Its number or letter in one form to compare by, with the kind before it when it is no 附件 (`表1`); empty without one. */
  key: string;
  /** As a reader finds it in the text. */
  name: string;
  /** What a list calls it. */
  title?: string;
  /** The number of its file, "IF-2026-1", which stands on every page of it. */
  file?: string;
  /**
   * What the text decides stands in it and nowhere else: "Apruébase el reglamento que como Anexo I", "税率按照所附《税目税率表》
   * 执行", "停止执行一批文件，目录见附件". Not so where the text lays something down and the annex says how to go about it.
   */
  enacted?: true;
};
export type SpokenAnnexes = {
  own: Annex[];
  /** Keys of those whose text stands in the body itself, under a heading of their own. */
  inBody: string[];
  unplaced: Annex[];
};
export type AnnexBlock = { text: string; html?: string };
/** A file the document's page links: fetched, with what was read in it, or not. `blind`: the link has no address, so it may be the one a fetched file was found by. */
export type LinkedFile = { words: string; taken: boolean; blind?: boolean; text?: readonly AnnexBlock[] };

const HAN_DIGITS = "一二三四五六七八九";
/** 3, 三, 十二, III, b, Único: the same annex by whatever numeral the text and the link use. */
function keyOf(numeral: string): string {
  const text = numeral.normalize("NFKC").trim().toUpperCase();
  if (/^\d+$/u.test(text)) return String(Number(text));
  if (/^[一二三四五六七八九十]+$/u.test(text)) {
    const [tens, ones] = text.includes("十") ? text.split("十") : ["", text];
    return String((text.includes("十") ? (tens ? HAN_DIGITS.indexOf(tens) + 1 : 1) * 10 : 0) + (ones ? HAN_DIGITS.indexOf(ones) + 1 : 0));
  }
  if (/^[IVX]+$/u.test(text)) {
    const values = [...text].map((letter) => ({ I: 1, V: 5, X: 10 })[letter as "I"]);
    return String(values.reduce((sum, value, i) => sum + (value < (values[i + 1] ?? 0) ? -value : value), 0));
  }
  return text.normalize("NFD").replace(/\p{M}/gu, "");
}
/** Where a text speaks of the third annex there are a first and a second one. */
function upTo(keys: readonly string[]): string[] {
  const last = Math.max(0, ...keys.filter((key) => /^\d+$/u.test(key)).map(Number));
  return [...new Set([...Array.from({ length: Math.min(last, 60) }, (_, i) => String(i + 1)), ...keys])];
}
/** A title as it is told: without the ending of a file name, and not longer than a line. */
function titled(words: string): string {
  const name = words.trim().replace(/\.[a-z]{2,4}$/iu, "");
  return name.length > 40 ? `${name.slice(0, 40)}…` : name;
}
/** Letters and digits only: a title is the same with and without its brackets, and in capitals without its accents. */
const plain = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
/** “停止执行部分文件目录” heads its table as “停止执行部分规范性文件目录”: all letters of the one stand in the other, with few more. */
function nearlySame(one: string, other: string): boolean {
  const [short, long] = one.length < other.length ? [one, other] : [other, one];
  if (short.length < 6 || long.length - short.length > 6) return short === long;
  let at = 0;
  for (const letter of long) if (letter === short[at]) at++;
  return at === short.length;
}
const isTable = (block: AnnexBlock | undefined) => /^\s*<table/iu.test(block?.html ?? "");

/** How the end of a page looks in one language. */
type Closing = {
  /** What follows is about something else: links to other pages. */
  ends: RegExp;
  /** A line that says nothing of an annex: a date, the office that signs, whom to call. */
  idle: RegExp;
  /** Letters it takes to be the text of an annex. */
  least: number;
};
/**
 * Whether the text of an annex stands under its heading. A page that keeps its annexes as files often ends with their
 * bare headings, and then only a title, a date, an office or a note follows.
 */
function standsUnder(blocks: readonly AnnexBlock[], at: number, named: boolean, isHeading: (text: string) => boolean, closing: Closing): boolean {
  let title = !named,
    letters = 0;
  for (let i = at + 1; i < blocks.length; i++) {
    const text = blocks[i]!.text.normalize("NFKC").trim();
    if (isHeading(text) || closing.ends.test(text)) return false;
    if (isTable(blocks[i])) return true;
    if (!text || closing.idle.test(text)) continue;
    if (!title || text.length > 60 || /[。;.]$/u.test(text)) letters += text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    title = false;
    if (letters >= closing.least) return true;
  }
  return false;
}

const ZH_NUMERAL = "(?:\\d{1,2}(?!\\d|\\s*[份个套页张])|[一二三四五六七八九十]{1,3}(?![览并同起般些定份个套式])|[IVX]{1,4}(?![A-Za-z])|[A-Z](?![A-Za-z]))";
/** "附件1、2和附件3"; a comma begins something else: "附件1，3月1日前报送". */
const ZH_LIST = `${ZH_NUMERAL}(?:\\s*[、和及与或至到~—–-]+\\s*(?:附\\s*[件表录图]\\s*)?${ZH_NUMERAL}(?!\\s*[年月日项天次家元万亿%]))*`;
const ZH_MENTION = new RegExp(`附\\s*([件表录图])\\s*(${ZH_LIST})?`, "gu");
/** "《某某办法》附件2", "（某发〔2024〕1号）附件2", "2025年印发的收费办法的附件一", "原附件3": the annex of the document just named. */
const ZH_OTHER =
  /(?:[》号]\s*\)?\s*(?:文件?|公告|通知|令)?(?:的|中的?|所附的?)?|(?:原|该|其|上述|前述|上位)(?:通知|公告|办法|规定|细则|文件|规程)?的?|(?:印发|发布|公布)的[^,。;]{1,30}的)\s*$/u;
/** "删去附件3", "附件3中的“5万元”修改为…", "附件4删去": no document changes its own annex, so it is one of the document it amends. */
const ZH_STRUCK = /(?:删去|删除)\s*$/u;
const ZH_AMENDED = /^(?!\s*[中的]?\s*(?:[所中]列|事项))(?:“[^”]*”|[^,。;“”所]){0,30}?(?:修改为|修订为|改为|替换为|调整为|删去|删除|修改如下|作如下修改)/u;
/** These words say that an annex of this document is meant; without a number and without them 申请表及附件 are the applicant's papers. */
const ZH_POINTS = /(?:见|按照?|依照|参照|如|使用|填写|[低少小高大]于|超[过出]|本(?:通知|公告|办法|规定|细则|文件|规程|方案|决定|标准|意见)的?)\s*$/u;
const ZH_LISTED = /^\s*(?:[所中](?:列|示|附)|中?(?:规定|明确|载明|列明|确定)的)/u;
/** What a clause leaves to an annex and nobody can do without: the rate, the limit, the quota, what it is about. */
const ZH_DUE = "占用费|使用费|收费|手续费|补偿费|资源税|关税|税款|税费|保证金|价款|出让收益|罚款|补贴|补助",
  ZH_LEFT = new RegExp(
    [
      "税率|税额|[费金益]率|费额|(?:具体|执行|征收|收[费取]|缴[纳费]|计[征收]|补偿|处罚|占用费|使用费|税费|价格)标准|基准价|限[额值]|额度|最低[^,。;]{0,6}(?:投入|规模|开采)|配额",
      "总量[^,。;]{0,12}指标|指标[^,。;]{0,6}(?:分配|下达)",
      "附\\s*[件表][^,。;]{0,16}(?:标准|比例|系数)[^,。;]{0,6}(?:缴|征|收取|计[算征收]|执行)",
      `(?:${ZH_DUE})[^,。;]{0,10}(?:按照?|依照|参照|执行|适用)[^,。;]{0,8}附\\s*[件表]`,
      "(?:低于|少于|小于|超过|高于|大于|超出)[^,。;]{0,12}附\\s*[件表]",
      "(?:达到|满足|符合)[^,。;]{0,6}附\\s*[件表][^,。;]{0,12}(?:水平|限值|限额|指标|数值|标准)",
      "附\\s*件\\s*[\\d一二三四五六七八九十]*\\s*中?所列的?[^,。;]{0,6}(?:物项|产品|商品|货物|矿[种产]|税号)",
      "(?:出口|进口|管制)[^,。;]{0,30}附\\s*件\\s*[\\d一二三四五六七八九十]*\\s*中?所列的?[^,。;]{0,6}(?:设备|材料|技术)",
    ].join("|"),
    "u",
  ),
  /** And what is changed, wherever in the sentence: “对《……》作如下修改，具体见附件”. */
  ZH_CHANGED = new RegExp(
    [
      "(?:修改|修订|调整|变更|更正)(?:后)?的?(?:具体|主要)?(?:内容|条款|条文)[^,。;]{0,6}附\\s*件",
      "》[^。;《》]{0,20}(?:修改|修订|调整|更正)[^。;《》]{0,12}(?:见|按照?|依照)\\s*附\\s*件",
    ].join("|"),
    "u",
  ),
  /** “具体见附件1”, “目录见附件”: a clause that says nothing itself; what is decided on is in the annex, and what is decided stands before it. */
  ZH_ONLY_POINTS =
    /^\s*(?:(?:具体|详细|有关|相关)?(?:内容|情况|范围|名单|目录|清单|事项|条款|条文|矿种|矿区|品种|商品|产品|物项|区域|标准|数额|金额|比例|税目|税率|方案)?)\s*(?:请?详?见|附?于)\s*附\s*[件表]/u,
  ZH_DECIDES =
    /调整|取消|废止|失效|停止|停产|暂停|禁止|不得|限制|管制|许可|核定|下达|分配|淘汰|关闭|列入|纳入|公布|认定|划定|免[征收除]|减[征按免]|征收|缴纳|收取/u,
  /** The annex by its title: “矿业权占用费标准”, “废止的规范性文件目录”, “出口管制物项清单”. */
  ZH_DECIDED = new RegExp(
    [
      `(?:${ZH_DUE}|处罚)[^,。;]{0,8}(?:标准|比例|系数|基准|限额)|税率|税额|基准价|限[额值]|配额`,
      "(?:废止|失效|停止执行|取消|淘汰|禁止|限制|管制|关闭)[^,。;]{0,16}(?:目录|清单|名单|名录|表)|(?:目录|清单|名单)[^,。;]{0,4}\\((?:废止|失效)",
    ].join("|"),
    "u",
  );
/** What is said about a text, by the end of its title. */
const ZH_EXPLAINS = /(?:说明|解读|图解|问答)[)》]*$/u;
/** Papers to fill in or to hand in, whatever they are about: "按收费标准填写附件2". */
const ZH_PAPERS =
  /格式|[式样]样|样[式表本]|表样|模板|范本|填[写报]|申[请报][表书]|登记表|反馈表|汇总表|统计表|推荐[表书函]|承诺书|委托书|回执|(?:材料|资料|要件)(?:清单|目录)/u;
/** Whether the rule itself is in the annex that `text` names at `at`: “占用费按年缴纳，具体标准见附件1”. */
function leftInZh(text: string, at: number): boolean {
  const sentence = Math.max(text.lastIndexOf("。", at - 1), text.lastIndexOf(";", at - 1), at - 400) + 1,
    said = text.slice(sentence, at + 200).split(/[。;]/u, 1)[0]!;
  if (ZH_PAPERS.test(said)) return false;
  const clauses = said.split(","),
    own = said.slice(0, at - sentence).split(",").length - 1,
    points = ZH_ONLY_POINTS.test(clauses[own] ?? "");
  // “具体税率，见附件1”: nothing but the pointer stands behind the comma.
  return (
    ZH_CHANGED.test(said) ||
    ZH_LEFT.test(clauses.slice(Math.max(0, points ? own - 1 : own), own + 1).join(",")) ||
    (points && ZH_DECIDES.test(clauses.slice(0, own).join(",")))
  );
}
/** "所附《某某税目税率表》": an annex by its name alone. */
const ZH_NAMED = /(?:所附|后附|随附|附后)的?\s*《([^》]{2,60})》/gu;
const ZH_BEHIND = /([\p{Script=Han}]{0,4})(?:附后|附于[文本]?后)/gu;
const ZH_ENTRY = new RegExp(`(?:^|\\s)(?:附\\s*件\\s*)?(${ZH_NUMERAL})\\s*[.、:]\\s*(?!\\d)`, "gu");
const ZH_LIST_HEAD = /^附\s*件?\s*:\s*/u;
const ZH_BULLET = /^[·•▪■◆●*–—-]+\s*/u;
/** "附件1", and its name behind a mark, a space or nothing: "附件1：某某办法", "附件1 中央财政…". A sentence goes on otherwise: "附件1中的标准". */
const ZH_HEADING = new RegExp(
  `^附\\s*([件表录图])\\s*(?:(${ZH_NUMERAL})|(?!${ZH_NUMERAL}))(?:\\s*(?:[:.]|、(?!\\s*(?:附|\\d{1,2}(?!\\d))))\\s*|\\s+(?!${ANNEX_GOES_ON})|(?!${ZH_LIKELY_GOES_ON}))((?!\\s)[^。;,]*)$`,
  "u",
);
const isZhHeading = (text: string) => text.length <= 60 && ZH_HEADING.test(text);
const ZH_CLOSING: Closing = {
  ends: /^(?:相关(?:链接|阅读|稿件|文件|解读|附件|信息|报道)|[上下]一[篇条]|扫一扫)/u,
  idle: /^\(?(?:[\d〇○零一二三四五六七八九十]{2,4}年[\d一二三四五六七八九十]{1,3}月[\d一二三四五六七八九十]{1,3}日|此件|公开(?:形式|方式|类型|属性)|信息公开|联系(?:人|电话|方式)|抄送|主题词|打印|分享|关闭|来源|责任编辑|附件下载|点击下载)|印发\)?$|\.(?:docx?|xlsx?|pdf|wps|et|ofd|zip|rar)$|^.{2,30}(?:厅|局|部|委|会|署|队|处|院|中心|政府|办公室|领导小组)$/iu,
  least: 15,
};
const kindKey = (kind: string, key: string) => (kind === "件" ? key : kind + key);

/** Where new wording of another document is printed, in each of the lines: “第八条修改为：“占用费按附件1缴纳。”” */
function printedInZh(lines: readonly string[]): (line: number, at: number) => boolean {
  const text = lines.join("\n"),
    starts: number[] = [],
    printed: [number, number][] = [];
  for (let line = 0, at = 0; line < lines.length; at += lines[line++]!.length + 1) starts.push(at);
  for (const { index } of text.matchAll(/:\s*“/gu)) {
    const from = text.indexOf("“", index);
    if (from > (printed.at(-1)?.[1] ?? -1)) printed.push([from, quotationEnd(text, from)]);
  }
  return (line, at) => printed.length > 0 && within(printed, starts[line]! + at);
}

function chinese(blocks: readonly AnnexBlock[]): SpokenAnnexes {
  const lines = blocks.map((block) => block.text.normalize("NFKC").trim().replace(ZH_BULLET, "")),
    printedAt = printedInZh(lines),
    titles = new Map<string, string>(),
    inBody: string[] = [],
    unplaced = new Map<string, string>(),
    enacted = new Set<string>(),
    own = (key: string, title: string) => titles.set(key, title || (titles.get(key) ?? "")),
    isEntry = (text: string | undefined) => text !== undefined && text.search(ZH_ENTRY) === 0,
    /** The table stands right below its name, or the text of the annex below its title: neither is left to a file. */
    printed = (at: number, title: string) =>
      isTable(blocks.slice(at + 1).find((block) => block.text.trim() || isTable(block))) ||
      lines.some((line, i) => i > at && line.length <= 80 && nearlySame(plain(line), plain(title)) && standsUnder(blocks, i, true, isZhHeading, ZH_CLOSING)),
    /** The rules are printed in the text itself: what its annexes add is told as missing, and nothing waits for it. */
    ruled = lines.filter((line) => /^第[一二三四五六七八九十百]+条/u.test(line)).length > 1;
  const named: { title: string; at: number; left: boolean }[] = [];
  let entries = false;
  for (const [i, text] of lines.entries()) {
    const heading = isZhHeading(text) ? ZH_HEADING.exec(text) : null,
      next = lines[i + 1];
    // The list at the end: "附件：1. …", and the entries that follow it in the same block or in the next ones.
    const head = ZH_LIST_HEAD.exec(text)?.[0] ?? (heading && !heading[2] && !heading[3] && isEntry(next) ? text : null);
    if (head !== null || (entries && isEntry(text))) {
      const list = text.slice(head?.length ?? 0),
        marks = [...list.matchAll(ZH_ENTRY)];
      // "附：" and under it "1. 关于…的内容：" with what it introduces: no name of a file, the annex itself stands here.
      if (head !== null && /:\s*$/u.test(list || next || "")) {
        inBody.push("");
        continue;
      }
      entries = true;
      for (const [at, mark] of marks.entries()) own(keyOf(mark[1]!), list.slice(mark.index + mark[0].length, marks[at + 1]?.index).trim());
      if (!marks.length && printed(i, list)) {
        entries = false;
        inBody.push("");
      }
      if (!marks.length) own("", list);
      continue;
    }
    entries = false;
    // A heading of its own: alone on its line or with its title. With nothing under it the annex is a file.
    if (heading) {
      const [, kind, numeral, title] = heading as unknown as [string, string, string | undefined, string],
        key = kindKey(kind, numeral ? keyOf(numeral) : ""),
        isTitle = !!next && next.length <= 60 && !isZhHeading(next) && !ZH_CLOSING.idle.test(next) && !ZH_CLOSING.ends.test(next);
      if (standsUnder(blocks, i, !!title, isZhHeading, ZH_CLOSING)) inBody.push(key);
      else if (kind === "件") own(key, title || (isTitle ? next : ""));
      else unplaced.set(key, `附${key}`);
      continue;
    }
    /** Where the sentence begins that names an annex of another document. */
    let another = -1;
    for (const mention of text.matchAll(ZH_MENTION)) {
      const [whole, kind, list] = mention as unknown as [string, string, string | undefined],
        before = text.slice(Math.max(0, mention.index - 100), mention.index),
        behind = text.slice(mention.index + whole.length, mention.index + whole.length + 400),
        sentence = Math.max(text.lastIndexOf("。", mention.index - 1), text.lastIndexOf(";", mention.index - 1)) + 1,
        points = ZH_POINTS.test(before) || ZH_LISTED.test(behind) || (!!list && /\(\s*$/u.test(before));
      if (ZH_OTHER.test(before) || printedAt(i, mention.index)) another = sentence;
      else if ((list || points) && (points || !(ZH_STRUCK.test(before) || ZH_AMENDED.test(behind))))
        // Behind an annex of another document a bare number may go on with those of the same document.
        for (const key of list ? (list.match(new RegExp(ZH_NUMERAL, "gu")) ?? []).map(keyOf) : [""]) {
          const its = points || another !== sentence;
          if (kind === "件" && its) own(key, "");
          else unplaced.set(kindKey(kind, key), `附${kind}${key}`);
          if (its && leftInZh(text, mention.index)) enacted.add(kindKey(kind, key));
        }
    }
    for (const { 1: title, index } of text.matchAll(ZH_NAMED)) named.push({ title: title!, at: i, left: leftInZh(text, index) });
    // "名单附后": what is meant is there when a later heading names it.
    for (const { 0: words, 1: what, index } of text.matchAll(ZH_BEHIND)) {
      if (what && lines.slice(i + 1).some((later) => later.length <= 60 && later.includes(what.slice(-2)))) continue;
      unplaced.set(words, words);
      if (ZH_DECIDES.test(text.slice(Math.max(text.lastIndexOf("。", index), 0), index)) && !ZH_PAPERS.test(words)) enacted.add(words);
    }
  }
  // "所附《税目税率表》" is the one the list at the end calls "某某税目税率表", or one that no list names.
  for (const { title, at, left } of named) {
    const known = [...titles].find(([, listed]) => plain(listed).includes(plain(title)))?.[0];
    if (known === undefined && (titles.size || inBody.includes("") || printed(at, title))) continue;
    if (known === undefined) own("", title);
    if (left) enacted.add(known ?? "");
  }
  // “附件” alone is the one that is printed below as 附件1.
  const keys = [...titles.keys()].filter((key) => key || titles.get(key) || !inBody.length),
    all = upTo(keys.some(Boolean) ? keys.filter(Boolean) : keys);
  return {
    own: all.map((key) => {
      const title = (titles.get(key) ?? "").trim(),
        told = titled(title).replaceAll("(", "（").replaceAll(")", "）");
      return {
        key,
        name: [key || !told ? `附件${key}` : "", told].filter(Boolean).join(" "),
        ...(title ? { title } : {}),
        ...(enacted.has(key) || (!ruled && ZH_DECIDED.test(title) && !ZH_PAPERS.test(title) && !ZH_EXPLAINS.test(titled(title))) ? { enacted: true } : {}),
      };
    }),
    inBody,
    unplaced: [...unplaced].flatMap(([key, name]) => (all.includes(key) ? [] : [{ key, name, ...(enacted.has(key) ? { enacted: true as const } : {}) }])),
  };
}

const ES_NUMERAL =
  "(?:[IVX]{1,6}|[ivx]{1,6}|\\d{1,2}|[ÚU]nico|[ÚU]NICO|(?![YEO](?!\\p{L})|A\\s+(?:LA?|EL|LOS|LAS|EST[EA]|ES[EA])(?!\\p{L}))[A-Z](?!\\.\\p{L}))(?![\\p{L}\\p{N}/°º-])";
const ES_CODE = /\b([A-Z]{2,6}-\d{4}-\d+)/u;
/** One numeral of "Anexos I (IF-2026-1-APN) y II (IF-2026-2-APN)" or "Anexos I a IV", with the number of its file. */
const ES_ENTRY = new RegExp(`^[\\s,]*(?:[yea]\\s|al\\s|-)?\\s*(?:N[°º.]+\\s*)?["“]?(${ES_NUMERAL})["”]?\\s*(?:\\(([^()]{0,160})\\))?`, "u");
const ES_CODES = /^[\s,]*(?:y\s)?\s*\(?\s*([A-Z]{2,6}-\d{4}-\d+)[^()\s,;]*\s*\)?/u;
/**
 * Words that only tie an annex to what is named next: "aprobado por el artículo 1° de", "que forma parte integrante de la".
 * Behind any other word the next document named is about something else: "en reemplazo del aprobado por la Resolución N° 5".
 */
const ES_TIE = [
  "que|se|han?|hab[íi]an?|fue(?:ron|ra|re)?|es|son|están?|sido|ya|antes|anteriormente",
  "aprob\\p{L}+|aprueban?|forman?\\s+parte(?:\\s+integrante)?|integra(?:n|/n|ba|ban)?|integrantes?|incorpor\\p{L}+|agreg\\p{L}+|adjunt\\p{L}+|acompañ\\p{L}+",
  "obrantes?|contenid\\p{L}+|establecid\\p{L}+|previst\\p{L}+|dispuest\\p{L}+|sustituid\\p{L}+|reemplazad\\p{L}+|modificad\\p{L}+|correspondientes?",
  "del?|al?|por|en|mediante|art[íi]culos?\\s+\\d+\\s*[°º]?(?:\\s+(?:bis|ter))?|y(?=\\s+(?:forman?|integran?|se|que|aprob\\p{L}+)\\s)",
].join("|");
const ES_DOCUMENT = "(?:decreto|resoluci[óo]n|ley|disposici[óo]n|decisi[óo]n|acuerdo(?!\\s+(?:con|al?)\\s)|convenio|c[óo]digo|reglamento|acta|circular)";
const ES_WHOSE = new RegExp(
  `^[\\s,]*(?:(?:${ES_TIE})(?:\\s+(?:el|l[ao]s?))?[\\s,]+)+(?:(presente|est[aeo]s?)|(?:es[aeo]s?|dich[oa]s?|aquel(?:l[ao]s?)?|citad[oa]s?|mencionad[oa]s?|referid[oa]s?|precitad[oa]s?|aludid[oa]s?|mism[oa]s?)|${ES_DOCUMENT}(?!\\p{L})(?:[^.;]|N(?:ro|[°ºo])?\\.){0,60}?\\d)(?!\\p{L})`,
  "iu",
);
function whoseIs(behind: string): "own" | "another's" | null {
  const named = ES_WHOSE.exec(behind);
  return named && (named[1] ? "own" : "another's");
}
/** "el Anexo I que se aprueba": in the present, so by this document. */
const ES_HERE = /^[\s,]*(?:que\s+)?(?:se\s+)(?:aprueb|agreg|adjunt|acompañ|incorpor)an?(?!\p{L})/iu;
/** "que como Anexo I", "Apruébase el Anexo I": what a text approves is its own. */
const ES_MADE = /(?:\bcomo\s+(?:el\s+|los\s+)?|\b(?:apru[ée]b[ae](?:n?se)|aprobar)\b[^.;]{0,100})$/iu;
/** "Sustitúyese el Anexo I de la Resolución N° 5 por el Anexo": what the text puts in the place of another is its own rule. */
const ES_REPLACES =
  /(?:[Ss]ustit[úu]y[ae]n?se|SUSTIT[ÚU]Y[AE]N?SE|[Ss]ustituir|[Rr]eempl[áa]z[ae]n?se|REEMPL[ÁA]Z[AE]N?SE|[Rr]eemplazar)\b(?:(?!ART[ÍI]CULO\s+\d)[^;]){0,500}\s(?:por|POR)\s+(?:el|l[ao]s?|EL|L[AO]S?)\s+(?:nuev[oa]s?\s+)?$/u;
/** "el Anexo I que se aprueba y forma parte de la presente". */
const ES_APPROVED = /^[\s,]*que\s+(?:por\s+(?:el|la)\s+presente\s+)?se\s+aprueban?(?!\p{L})/iu;
const ES_PAPER = `["“]?(?:nuev[oa]s?\\s+)?(?:${[
  "formularios?|modelos?|formatos?|instructivos?|plantillas?|fichas?|cuestionarios?|declaraci[óo]n(?:es)?\\s+juradas?|car[áa]tulas?|constancias?|croquis|organigramas?",
  "documentaci[óo]n|documentos|informaci[óo]n|datos|antecedentes|requisitos\\s+(?:documentales|formales)",
  "(?:listados?|listas?|n[óo]minas?|detalles?|contenidos?)\\s+(?:de\\s+(?:la\\s+|los\\s+)?)?(?:documentaci[óo]n|documentos|documental|informaci[óo]n|datos|antecedentes|formularios)",
  // A table of rates goes by the same word.
  "planillas?(?!\\s+(?:anexas?|de\\s+(?:l[ao]s\\s+)?(?:valor|importe|monto|arancel|tasa|al[íi]cuota|multa|canon|precio|escala)))",
].join("|")})(?!\\p{L})`;
/** "Apruébase el modelo de contrato que como Anexo": a form to fill in, not the rules. */
const ES_FORM = new RegExp(`(?:se|[aei]r)\\s+(?:el|l[ao]s?)\\s+${ES_PAPER}[^.;]*$`, "iu");
/** "conforme al modelo de formulario que obra como Anexo I", where nothing is approved. */
const ES_TO_FILL = new RegExp(
  `^(?!.*(?:apru[ée]b|aprob)).*(?<!\\p{L})(?:el|l[ao]s?|al|del|una?)\\s+${ES_PAPER}(?:(?!\\s(?:el|l[ao]s?|al|del)\\s)[^.;])*$`,
  "iu",
);
const ES_ON = "(?:[^.;]|\\.(?=\\S))",
  ES_STATED =
    "(?<!\\p{L})(?:detalla|consigna|indica|establec|previst|descri|conten|enumera|fija|expuest|especifica|determina|obra|figura|consta)\\p{L}*\\s+(?:en|por)\\s+(?:el|los)\\s+",
  /** How a revenue is shared out among the municipalities is no such thing. */
  ES_SHARES = "\\s+de\\s+(?:distribuci|coparticipaci|participaci)",
  ES_AMOUNTS = `valor(?:es)?|montos?|importes?|arancel(?:es)?|tasas?|tarifas?|precios?|al[íi]cuotas?|regal[íi]as?|canon|c[áa]nones|l[íi]mites|topes|cupos?|cuotas?|umbral(?:es)?|escalas?|multas?|sanci[óo]n(?:es)?|infracci[óo]n(?:es)?|penalidades|posici[óo]n(?:es)?\\s+arancelarias?|porcentajes?(?!${ES_SHARES})`;
const ES_LAID_DOWN =
    "requisitos?|condiciones|obligaciones|pautas|par[áa]metros|procedimientos?|plazos|categor[íi]as|criterios|lineamientos|especificaciones|modificaciones",
  /** What a text changes of another by its own annex: "Modifícase la Resolución N° 5 en los términos del Anexo", "conforme se detalla en el Anexo". */
  ES_CHANGED = `(?<!\\p{L})(?:modif[íi](?:c|qu)|sustit[úu]y|reempl[áa][zc]|incorp[óo]r|actual[íi][zc]|adec[úu])\\p{L}*se[\\s,]${ES_ON}{0,300}?(?:(?<!\\p{L})(?:${ES_LAID_DOWN})(?!\\p{L})${ES_ON}{0,300}?${ES_STATED}|(?<!\\p{L})(?:en\\s+los\\s+t[ée]rminos|conforme|seg[úu]n|de\\s+(?:acuerdo|conformidad)(?:\\s+con)?)\\s+(?:(?:a|de|con)?\\s*(?:lo|los|las)?\\s*(?:se\\s+)?(?:${ES_STATED})|(?:al?|del?|a\\s+los|de\\s+los|el|los)\\s+))$`,
  ES_CHANGED_BY = new RegExp(ES_CHANGED, "iu"),
  /**
   * An annex that a text leaves something to say to is its own: what it lays down for those it binds, "Establécense los
   * requisitos …, detallados en el Anexo"; how much, by whatever verb, "abonarán el canon de acuerdo con los valores
   * consignados en el Anexo"; and what it changes of another.
   */
  ES_LEFT = new RegExp(
    [
      `(?<!\\p{L})(?:establ[ée][cz]|f[íi]j|determ[íi]n|disp[óo]n|def[íi]n|adopt)\\p{L}*se\\s${ES_ON}{0,60}?(?<!\\p{L})(?:${ES_LAID_DOWN})(?!\\p{L})${ES_ON}{0,300}?${ES_STATED}$`,
      `(?<!\\p{L})(?:${ES_AMOUNTS})(?!\\p{L})${ES_ON}{0,300}?${ES_STATED}$`,
      ES_CHANGED,
    ].join("|"),
    "iu",
  ),
  /** What a text itself decides on something: “Prohíbese la exportación de los minerales detallados en el”, “Quedan alcanzados los proyectos del”. */
  ES_DECIDES =
    /(?<!\p{L})(?:(?:proh[íi]b|susp[ée]nd|except[úu]|excl[úu]y|autor[íi][zc]|decl[áa]r|incl[úu]y|establ[ée][cz]|f[íi]j|determ[íi]n|disp[óo]n|def[íi]n|cr[ée][ae]|ot[óo]rg|adjud[íi][cq]|der[óo]g|abr[óo]g|lim[íi]t|restr[íi]ng|res[ée]rv|clasif[íi][cq]|as[íi]gn|imp[óo]n|gr[áa]v|ex[íi]m|red[úu][cz]|increm[ée]nt|el[ée]v|prorr[óo]g)\p{L}*se|qued[ae]n?\s+(?:\p{L}+\s+)?(?:alcanzad|comprendid|exceptuad|excluid|sujet|prohibid|suspendid|derogad|eximid|gravad)[oa]s?)[\s,]+(?!que(?!\p{L}))/giu,
  ES_ASIDE = /^[^,]{3,160},\s+(?=(?:el|l[ao]s?|un[oa]?s?)\s)/iu,
  ES_AN_ARTICLE = /(?<!\p{L})(?:el|l[ao]s?|al|del|un[oa]?s?|sus?|cuy[oa]s?|cada|dich[oa]s?|con|de)\s+(?=\p{L})/giu,
  ES_IS_PAPER = new RegExp(`^${ES_PAPER}`, "iu"),
  ES_IS_AMOUNT = new RegExp(`^(?:nuev[oa]s?\\s+|respectiv[oa]s?\\s+|mism[oa]s?\\s+)?(?:${ES_AMOUNTS})(?!\\p{L})`, "iu"),
  ES_IS_SHARE = new RegExp(`^porcentajes?${ES_SHARES}`, "iu"),
  /** “las regalías se liquidarán conforme la metodología del Anexo I” */
  ES_IS_COUNT = /^(?:metodolog[íi]as?|f[óo]rmulas?|coeficientes?|bases?\s+de\s+c[áa]lculo|procedimientos?\s+de\s+(?:c[áa]lculo|liquidaci[óo]n))(?!\p{L})/iu,
  /** “Los proyectos alcanzados son los que se listan en el Anexo I” */
  ES_IS_SCOPE = /^[^.;,]{0,80}?(?:alcanzad|comprendid|exceptuad|excluid|sujet|prohibid|suspendid|habilitad|autorizad|exent|gravad|derogad)[oa]s?(?!\p{L})/iu,
  /** The words that only tie an annex to what stands before them: “que se detallan en el”, “serán los del”, “conforme al”. */
  ES_ONLY_TIES =
    /^(?:que|se|son|sean?|ser[áa]n?|es|est[áa]n?|como|conforme|seg[úu]n|de|acuerdo|conformidad|arreglo|con|a|al|en|el|l[ao]s?|del|por|mediante|presente|lo|surg\p{L}+|result\p{L}+|const[ae]n?|figur\p{L}+|obran?|detallad\p{L}+|detallan?|consign\p{L}+|indic\p{L}+|establec\p{L}+|previst\p{L}+|descri\p{L}+|conten\p{L}+|enumer\p{L}+|fijad\p{L}+|expuest\p{L}+|especificad\p{L}+|determinad\p{L}+|incluid\p{L}+|comprendid\p{L}+|mencionad\p{L}+|individualizad\p{L}+|listad[oa]s|listan?|aprobad\p{L}+|dispuest\p{L}+)$/iu,
  ES_BY = /^(?:conforme|seg[úu]n|acuerdo|conformidad|arreglo)$/iu,
  ES_IS = /^(?:son|sean?|ser[áa]n?|es)$/iu,
  /** “presentarán el informe de pago del canon según el Anexo II”: the annex says how to go about it. */
  ES_HANDS_IN =
    /(?<!\p{L})(?:present|inform|declar|comunic|acompañ|complet|llen|remit|adjunt|suscrib|acredit)(?:ar|ará|arán|en?|an?|irá|irán|ir|en|e)(?!\p{L})[^.;]*$/iu,
  /** “Fíjanse los valores del Anexo I en los siguientes: …”: they stand here. */
  ES_GIVEN_HERE = /^[^.;]{0,160}?(?:(?<!\p{L})siguientes?(?!\p{L})|:\s*(?:$|[“"]))/iu;
/** Whether what the text decides is in the annex that stands behind `before`: how much, on what, for whom. */
function leftInEs(before: string, behind: string): boolean {
  const from = Math.max(before.lastIndexOf(";"), [...before.matchAll(/\.(?=[\s–—-])/gu)].at(-1)?.index ?? -1) + 1,
    sentence = before.slice(from);
  if (ES_GIVEN_HERE.test(behind)) return false;
  const command = [...sentence.matchAll(ES_DECIDES)].at(-1);
  // “Declárense homologados el acuerdo y anexos”: these are no place where something is said.
  if (!ES_ONLY_TIES.test(/(\p{L}+)\s*$/u.exec(sentence)?.[1] ?? "")) return false;
  if (command) {
    const object = sentence
      .slice(command.index + command[0].length)
      .replace(ES_ASIDE, "")
      .replace(/^(?:el|l[ao]s?|un[oa]?s?)\s+/iu, "");
    return !ES_IS_PAPER.test(object) && !ES_IS_SHARE.test(object);
  }
  let words = sentence.trimEnd(),
    by = false,
    is = false;
  for (let last = /[\s,(]+(\p{L}+)$/u.exec(words); last && ES_ONLY_TIES.test(last[1]!); last = /[\s,(]+(\p{L}+)$/u.exec(words)) {
    by ||= ES_BY.test(last[1]!);
    is ||= ES_IS.test(last[1]!);
    words = words.slice(0, last.index);
  }
  const nouns = [...` ${words}`.matchAll(ES_AN_ARTICLE)].map((one) => ` ${words}`.slice(one.index + one[0].length)),
    nearest = nouns.at(-1) ?? words;
  if (ES_IS_PAPER.test(nearest) || (by && ES_HANDS_IN.test(sentence))) return false;
  if (is && ES_IS_SCOPE.test(nouns[0] ?? nearest)) return true;
  // “Las alícuotas de los derechos aplicables a los minerales serán las del Anexo”: what is said to be there comes first.
  return (by || ES_IS_COUNT.test(nearest) ? nouns : is ? [nouns[0] ?? nearest, nearest] : [nearest]).some((noun) => ES_IS_AMOUNT.test(noun));
}
/** "Apruébase el Reglamento que, identificado como IF-2026-1-APN, forma parte de la presente": an annex without the word. */
const ES_BY_CODE =
  /(?<!\p{L})(?:apru[ée]b[ae]n?se|aprobar)(?!\p{L})(?:[^.;]|\.(?=\S)){0,400}?(?<!\p{L})(?:identificad|registrad|individualizad|obrant|que\s+obr)\p{L}*\s+(?:como|en|bajo)\s+(?:el\s+|la\s+)?(?:(?:documento|archivo|informe|n[úu]mero|orden)\s+)?(?:N[°º.]+\s*)?([A-Z]{2,6}-\d{4}-\d+)[^\s,;)]*(?=[^.;]{0,120}?(?<!\p{L})(?:forman?\s+parte|integran?))/giu;
/** "Apruébase la Guía de Procedimientos que como Anexo I": what the annex is called. */
const ES_TITLE = /\b(?:apru[ée]b[ae]n?se|aprobar)\s+(?:el|l[ao]s?)\s+["“]?((?:[^,.;()"“”]|\.(?=\d)){4,120}?)["”]?\s*,?\s+(?:que\s+)?como\s+(?:el\s+)?$/iu;
const ES_THEIRS = /\b(?:cuy[oa]s?|sus?)\s+$/iu;
const ES_HEADING = new RegExp(
  `^(?:ANEXO|Anexo)(?:\\s+(${ES_NUMERAL}))?\\s*(?:$|[.:–—-]|(?=\\p{L})(?!(?:DEL?|AL?|QUE|Y|E|APROB\\p{L}+|INTEGRA\\p{L}*)\\s))`,
  "u",
);
const isEsHeading = (text: string) => {
  const heading = ES_HEADING.exec(text);
  return !!heading && (heading[0].length === text.length || (text.length <= 120 && text === text.toUpperCase()));
};
const ES_CLOSING: Closing = {
  ends: /^\(?(?:notas?\s+infoleg|antecedentes\s+normativos)/iu,
  idle: /^\(?(?:nota\b|publicad[oa]\b|fecha\s+de\s+publicaci|e\.\s*\d|reg[íi]strese|comun[íi]quese|ver\s+anexo|descargar|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|[A-Z]{2,6}-\d{4}-\d+)/iu,
  least: 40,
};

/** What the text says at a place is a recital's, or stands in the new wording of another act that it prints. */
function othersWordsInEs(blocks: readonly AnnexBlock[]): (block: number, at: number) => "recital" | "printed" | null {
  const text = blocks.map((block) => block.text).join("\n"),
    { quotations, sentences, from } = readingOf(text),
    printed = [
      ...[...quotations.closed, ...quotations.open].filter(([open]) => /:\s*$/u.test(text.slice(Math.max(0, open - 6), open))),
      ...sentences.flatMap(({ at, of }, i): [number, number][] => (of === "changed" ? [[at - 1, sentences[i + 1]?.at ?? text.length]] : [])),
    ],
    starts: number[] = [];
  for (let block = 0, at = 0; block < blocks.length; at += blocks[block++]!.text.length + 1) starts.push(at);
  return (block, at) => {
    const there = starts[block]! + at;
    return there < from ? "recital" : within(printed, there) ? "printed" : null;
  };
}

function spanish(blocks: readonly AnnexBlock[]): SpokenAnnexes {
  const own = new Map<string, string>(),
    othersWords = othersWordsInEs(blocks),
    titles = new Map<string, string>(),
    /** The numeral each file number was given with. */
    numerals = new Map<string, string>(),
    inBody: string[] = [],
    others = new Set<string>(),
    enacted = new Set<string>(),
    loose = new Map<string, string>();
  for (const [i, { text: whole }] of blocks.entries()) {
    const text = whole.trim(),
      indent = whole.length - whole.trimStart().length;
    if (isEsHeading(text)) {
      const numeral = ES_HEADING.exec(text)![1],
        key = numeral ? keyOf(numeral) : "";
      if (standsUnder(blocks, i, !/^\S+(?:\s+\S+)?$/u.test(text), isEsHeading, ES_CLOSING)) inBody.push(key);
      else own.set(key, own.get(key) ?? ["Anexo", numeral].filter(Boolean).join(" "));
      continue;
    }
    // A tax law calls its tables so, and gives them no number.
    for (const mention of text.matchAll(/\bplanillas?\s+anexas?\b/giu)) {
      const name = mention[0].toLowerCase();
      const behind = text.slice(mention.index + name.length);
      if (!mention.index && text === text.toUpperCase() && standsUnder(blocks, i, true, isEsHeading, ES_CLOSING)) inBody.push(name);
      else if (whoseIs(behind) !== "another's") {
        loose.set(name, name);
        // “Actualízanse los aranceles …, según planilla anexa”
        if (!othersWords(i, indent + mention.index) && leftInEs(text.slice(Math.max(0, mention.index - 500), mention.index), behind)) enacted.add(name);
      }
    }
    for (const mention of text.matchAll(/\banexos?(?:\/s)?\b/giu)) {
      let rest = text.slice(mention.index + mention[0].length),
        coded = false;
      const named: Annex[] = [];
      for (;;) {
        const entry = ES_ENTRY.exec(rest),
          code = entry ? null : ES_CODES.exec(rest);
        const file = code?.[1] ?? ES_CODE.exec(entry?.[2] ?? "")?.[1];
        if (entry) named.push({ key: keyOf(entry[1]!), name: `Anexo ${entry[1]!.replace(/^[ivx]+$/u, (numeral) => numeral.toUpperCase())}` });
        else if (code) named.push({ key: numerals.get(code[1]!) ?? code[1]!, name: `Anexo (${code[1]!})` });
        else break;
        if (file && entry) numerals.set(file, keyOf(entry[1]!));
        coded ||= !!file;
        rest = rest.slice((entry ?? code)![0].length);
      }
      if (!named.length) named.push({ key: "", name: "Anexo" });
      const before = text.slice(Math.max(0, mention.index - 160), mention.index),
        sentence = text.slice(Math.max(0, mention.index - 500), mention.index),
        theirs = othersWords(i, indent + mention.index),
        whose = theirs === "printed" ? "another's" : whoseIs(rest),
        left = theirs !== "recital" && ES_LEFT.test(sentence),
        // A file number says that the annex goes with this text; a recital may give that of any paper of the case.
        mine = whose ? whose === "own" : ES_HERE.test(rest) || ES_MADE.test(before) || left || (coded && !/^que\b/iu.test(text)),
        another = whose ? whose === "another's" : ES_THEIRS.test(before) && !/\b(?:presente|est[ae])\b[^.;]{0,60}$/iu.test(before),
        // A recital speaks of the papers of the case.
        itself =
          theirs === null &&
          !/^(?:que|visto|considerando)(?!\p{L})/iu.test(text) &&
          !ES_FORM.test(before) &&
          !ES_TO_FILL.test(before) &&
          (ES_MADE.test(before) ||
            ES_APPROVED.test(rest) ||
            leftInEs(sentence, rest) ||
            ES_CHANGED_BY.test(sentence) ||
            ES_REPLACES.test(text.slice(Math.max(0, mention.index - 700), mention.index))),
        title = named.length === 1 ? ES_TITLE.exec(before)?.[1] : undefined;
      if (title) titles.set(named[0]!.key, title);
      for (const { key, name } of named)
        if (another) others.add(key);
        else if (mine) {
          own.set(key, own.get(key) ?? name);
          if (itself) enacted.add(key);
        } else {
          loose.set(key, name);
          if (itself) enacted.add(key);
        }
    }
    for (const approved of text.matchAll(ES_BY_CODE)) {
      const code = approved[1]!;
      if (/(?<!\p{L})anexos?(?!\p{L})/iu.test(approved[0]) || own.has(code) || numerals.has(code)) continue;
      own.set(code, `Anexo (${code})`);
      if (!othersWords(i, indent + approved.index) && !ES_FORM.test(approved[0])) enacted.add(code);
    }
  }
  // “el Anexo” beside others that have a number is one of them, and nobody can say which.
  if (own.size > 1 && own.delete("") && enacted.has("")) for (const key of own.keys()) enacted.add(key);
  const files = new Map([...numerals].map(([file, key]) => [key, file]));
  return {
    own: upTo([...own.keys()]).map((key) => {
      const file = files.get(key) ?? (ES_CODE.test(key) ? key : undefined),
        title = titles.get(key);
      return {
        key,
        name: own.get(key) ?? `Anexo ${key}`,
        ...(title ? { title } : {}),
        ...(file ? { file } : {}),
        ...(enacted.has(key) ? { enacted: true } : {}),
      };
    }),
    inBody,
    unplaced: [...loose].flatMap(([key, name]) =>
      own.has(key) || others.has(key) || (!key && (own.size || others.size)) ? [] : [{ key, name, ...(enacted.has(key) ? { enacted: true as const } : {}) }],
    ),
  };
}

export function spokenAnnexes(blocks: readonly AnnexBlock[], language: string): SpokenAnnexes {
  if (/^zh/iu.test(language)) return chinese(blocks);
  if (/^es/iu.test(language)) return spanish(blocks);
  const numbers = blocks.flatMap((block) => [...block.text.matchAll(/\b(?:Attachment|Enclosure)s?\s+(\d{1,2})\b/gu)].map((match) => String(Number(match[1]))));
  return { own: upTo(numbers).map((key) => ({ key, name: `Attachment ${key}` })), inBody: [], unplaced: [] };
}

/** The number a link, a file name or a heading gives an annex: "2. 申请表", "附件2申请表.docx", "Anexo - 1"; null without one. */
export function annexKey(words: string): string | null {
  const text = words.normalize("NFKC").trim(),
    zh = new RegExp(`附\\s*([件表录图])\\s*(${ZH_NUMERAL})`, "u").exec(text);
  if (zh) return kindKey(zh[1]!, keyOf(zh[2]!));
  const es = new RegExp(`(?:anexo|Anexo|ANEXO)\\s*(?:-\\s*|N[°º.]+\\s*)?(${ES_NUMERAL})`, "u").exec(text);
  if (es) return keyOf(es[1]!);
  const listed = /^(\d{1,2})\s*[.、:]\s*(?!\d)/u.exec(text);
  return ES_CODE.exec(text)?.[1] ?? (listed ? keyOf(listed[1]!) : null);
}
/** Whether a link says itself that it leads to an annex. */
export const linksAnnex = (words: string) => /^\s*(?:(?:ver|descargar)\s+)?(?:anexos?|adjuntos?)\b|^\s*附\s*[件表录图]/iu.test(words);
/** Whether a link does not say what it leads to: "点击下载", "Descargar PDF", "7187829.pdf". */
const isNameless = (words: string) =>
  /^(?:点击|请|此处|这里|查看|下载|打开|浏览|文件|全文|原文|pdf|docx?|xlsx?|wps|ver|descargar|abrir|bajar|aqu[íi]|archivo|documento|texto|completo|download|view|open|file|here|[A-Z]{0,2}\d[\w-]*|[^\p{L}\p{N}]+)+$/iu.test(
    words.normalize("NFKC").trim(),
  );

/** Whether a file is the document over again: the PDF of a notice beside its page is no annex of it. */
const repeats = (file: readonly AnnexBlock[], body: readonly AnnexBlock[]) =>
  standsIn(
    body.map((block) => block.text),
    file.map((block) => block.text).join("\n"),
  );
/** "解读", "政策问答（二）", "答记者问": what explains a text, not a text. */
const EXPLAINING = "解读|图解|问答|答记者问|常见问题|政策说明|读懂|宣传(?:手?册|单|折?页|海报|材料|片|提纲)|宣讲|释义",
  EXPLANATION = `(?:政策|文件|专家)?\\s*\\(?(?:${EXPLAINING})(?:材料|文章|稿|说明)?\\)?\\s*(?:之?\\(?[一二三四五六七八九十\\d]{1,2}\\)?)?$`;
/** What is said about an annex. Any other words before its number are the annex, "Nuevo texto del Anexo I" or "Hacer clic para acceder al Anexo I". */
const ES_ABOUT =
  "material(?:es)?|presentaci[óo]n|taller|charla|curso|jornada|capacitaci[óo]n|manual|informe|an[áa]lisis|estudio|v[íi]deos?|tutorial|[dt]r?[íi]ptico|folleto|cartilla|infograf[íi]a|gu[íi]a|instructivo|instrucciones|resumen|resumid[oa]|s[íi]ntesis|explicaci[óo]n|explicativ[oa]|aclaraci[óo]n(?:es)?|aclaratori[oa]s?|comentarios?|preguntas|consultas|dudas|respuestas|faqs?|notas?|gacetilla|comunicado|noticias?|difusi[óo]n|antecedentes|fundamentos|ayuda";
/**
 * What a file calls itself that explains a document or an annex, whose name it bears: "某某办法的解读说明", "专家解读：某某办法",
 * "关于《某某办法》的说明", "Resumen", "Explicación del Anexo I". What stands in 《》 is the name of the other one.
 */
const GUIDE = new RegExp(
  [
    // The first line of a file can be a sentence that has these words, and no title.
    `^(?=[^。;]{2,80}$)(?:《[^》]{2,80}》|[^《])*?(?:${EXPLAINING})`,
    "(?:起草|编制|制定|修订|(?:有关|相关)?(?:情况|问题)的?|》\\s*的?|的)说明$|(?:要点|简介|新闻通稿|新旧(?:条文)?对照表)$",
    `^(?:关于|对|就)\\s*附\\s*[件表录图]\\s*${ZH_NUMERAL}`,
    "^(?:faqs?|preguntas\\s+frecuentes|gu[íi]a|infograf[íi]a|gacetilla|comunicado|instructivo|presentaci[óo]n|resumen|s[íi]ntesis|explicaci[óo]n|aclaraci[óo]n(?:es)?|comentarios?|folleto|cartilla|notas?\\s+(?:aclaratorias?|explicativas?|de\\s+prensa))(?!\\p{L})",
    `^(?=[^.;]{4,100}$)[^\\d:]*?(?:(?<!\\p{L})(?:${ES_ABOUT})(?!\\p{L})[^\\d:]*?\\s(?:del?|al?|para)|\\ssobre)\\s+(?:el\\s+|los\\s+)?anexos?(?!\\p{L})`,
  ].join("|"),
  "iu",
);
/** The second line of a heading, "某某办法" and below it "解读". */
const GUIDE_BELOW = new RegExp(`^${EXPLANATION}`, "u");
/** "附件1解读", "附件1的说明" and "Anexo I (resumen)" explain the annex; "附件2 图解审批流程" is one. */
const EXPLAINS = new RegExp(
  [
    `^附\\s*[件表录图]\\s*${ZH_NUMERAL}\\s*(?:《[^》]{2,80}》)?\\s*的?${EXPLANATION}`,
    `^附\\s*[件表录图]\\s*${ZH_NUMERAL}(?:《[^》]{2,80}》)?(?:的[^。;]{0,20}|(?:有关|相关)(?:情况|问题)的?)?(?:说明|解释|介绍)$`,
    `^anexos?\\s+(?:n[°º.]+\\s*)?${ES_NUMERAL}\\s*[-–—:(,.]?\\s*(?:resumen|resumid[oa]|s[íi]ntesis|explicaci[óo]n|explicad[oa]|comentad[oa]|preguntas(?:\\s+(?:frecuentes|y\\s+respuestas))?|faqs?|infograf[íi]a|v[íi]deo|folleto|cartilla|(?:gu[íi]a|notas?|material(?:es)?)\\s+explicativ[oa]s?)\\s*\\)?$`,
  ].join("|"),
  "iu",
);
/** "附件1编制说明" is an annex with this title as a rule, and explains it beside a file that calls itself 附件1 too. */
const BESIDE = new RegExp(`^附\\s*[件表录图]\\s*${ZH_NUMERAL}[^.、:：]*(?:说明|指南|指引|问题|问答|课件|提纲|手册)$`, "u");
/** A norm with a number of its own. */
const NORM = /^(?:resoluci[óo]n|decreto|ley|disposici[óo]n|decisi[óo]n)\b[^\d,;.]{0,40}(?:n(?:ro|[°º])?[°º.]*\s*)?\d/iu;
const nameIn = (words: string) =>
  words
    .normalize("NFKC")
    .trim()
    .replace(/\.[a-z]{2,4}$/iu, "");
const callsItself = (kind: RegExp, file: LinkedFile) =>
  !linksAnnex(file.words) && [file.words, file.text?.[0]?.text ?? ""].some((words) => kind.test(nameIn(words)));
/** What a link calls a file, without the number: "附件3：申请表.docx". */
const calledBy = (file: LinkedFile) =>
  plain(file.words.replace(/\.[a-z]{2,4}$/iu, "").replace(/^\s*(?:附\s*件)?\s*[\d一二三四五六七八九十]{0,3}\s*[.、:：]?\s*/u, ""));
/** The files that explain the document or an annex. One the text lists under this very title, "附件：3. 说明", is an annex. */
function guidesAmong(files: readonly LinkedFile[], annexes: readonly Annex[]): ReadonlySet<LinkedFile> {
  const number = (file: LinkedFile) => annexKey(nameIn(file.words)),
    besides = (file: LinkedFile) => BESIDE.test(nameIn(file.words));
  return new Set(
    files.filter((file) => {
      if (annexes.some(({ title }) => title && plain(title) === calledBy(file))) return false;
      if (EXPLAINS.test(nameIn(file.words)) || callsItself(GUIDE, file)) return true;
      if (!linksAnnex(file.words) && GUIDE_BELOW.test(nameIn(file.text?.[1]?.text ?? ""))) return true;
      return besides(file) && files.some((other) => !besides(other) && number(other) === number(file));
    }),
  );
}

/**
 * The annexes a fetched file holds, by what it says itself: the words that link it; or the heading it begins with and
 * those that count on from there, as one file may hold them all; or the file number on its pages. An annex has annexes
 * of its own, so a heading further on says nothing where the file does not begin with one. The link to a guide says
 * which annex it explains, not that it is one.
 */
function heldBy(file: LinkedFile, guide: boolean, body: readonly AnnexBlock[], language: string): Set<string> {
  const held = new Set<string>(),
    text = file.text ?? [],
    byWords = guide ? null : annexKey(file.words),
    isHeading = ({ text: words }: AnnexBlock) => isHeadingIn(language, words) && !EXPLAINS.test(nameIn(words)),
    first = text.slice(0, guide ? 1 : 2).findIndex(isHeading),
    keys = text.filter(isHeading).map((block) => annexKey(block.text) ?? "");
  if (byWords !== null) held.add(byWords);
  if (first >= 0 && (byWords === null || byWords === keys[0])) {
    held.add(keys[0]!);
    for (let i = 1; i < keys.length && Number(keys[i]) === Number(keys[i - 1]) + 1; i++) held.add(keys[i]!);
  } else if (byWords === null && !guide && repeats(text, body)) for (const key of spokenAnnexes(text, language).inBody) held.add(key);
  for (const block of text) {
    const number = /^([A-Z]{2,6}-\d{4}-\d+)\S*(?:\s+P[áa]gina\b.*)?$/u.exec(block.text.trim());
    if (number) held.add(number[1]!);
  }
  return held;
}
const isHeadingIn = (language: string, text: string) =>
  /^zh/iu.test(language) ? isZhHeading(text.normalize("NFKC").trim()) : /^es/iu.test(language) && isEsHeading(text.trim());
/** How much of an annex's title a file goes by, in letters: its link says it, or its text begins with it. The very title is more than a longer one that begins so. */
function namedLike(title: string | undefined, file: LinkedFile, guide: boolean): number {
  const name = plain(title?.replace(/\.[a-z]{2,4}$/iu, "") ?? "");
  if (name.length < 2 || (guide && !GUIDE.test(nameIn(title!)))) return 0;
  const words = calledBy(file),
    lines = (file.text ?? []).slice(0, 4).map((block) => plain(block.text.replace(/^\s*附\s*件\s*[\d一二三四五六七八九十]{0,3}\s*[.、:：]?/u, ""))),
    start = lines.join("");
  if (words === name || lines.includes(name)) return name.length + 0.5;
  if (name.length < 5) return 0;
  if (words.startsWith(name) || start.startsWith(name)) return name.length;
  return words.length >= 5 && name.startsWith(words) ? words.length : 0;
}

export const quoted = (annexes: readonly { name: string }[]) =>
  annexes
    .slice(0, 3)
    .map(({ name }) => `“${name}”`)
    .join("") + (annexes.length > 3 ? `等 ${annexes.length} 份附件` : "");
export type PlacedAnnexes = {
  /** The document's annexes whose text does not stand in the body itself. */
  wanted: readonly Annex[];
  /** Which of them each file is, by what the file or its link says. */
  is: ReadonlyMap<LinkedFile, Annex>;
  /** None of the files is one of these. */
  gone: Annex[];
  /** Each of these may be one of the `spare` files, which do not say what they are; where `unsure`, as likely none is. */
  left: Annex[];
  spare: LinkedFile[];
  unsure: boolean;
  /** Links that led to nothing and are none of the annexes. */
  linked: { file: LinkedFile; name: string }[];
  /** Whether a fetched file says that it holds this one. */
  held: (annex: Annex) => boolean;
};
/** Which file is which annex. One that was not fetched, `taken: false`, only tells whose link led to nothing. */
export function placeAnnexes(spoken: SpokenAnnexes, body: readonly AnnexBlock[], language: string, files: readonly LinkedFile[]): PlacedAnnexes {
  const wanted = spoken.own.filter(({ key }) => !spoken.inBody.includes(key)),
    guides = guidesAmong(files, spoken.own),
    taken = files.filter((file) => file.taken).map((file) => ({ file, held: heldBy(file, guides.has(file), body, language) })),
    has = (annex: Annex, held: ReadonlySet<string>) => held.has(annex.key) || (!!annex.file && held.has(annex.file)),
    is = new Map<LinkedFile, Annex>(),
    there = new Set<Annex>();
  for (const annex of wanted)
    for (const { file, held } of taken) {
      if (!has(annex, held)) continue;
      there.add(annex);
      if (!is.has(file)) is.set(file, annex);
    }
  // A file without a number goes by its title; of two that fit, the longer: 《办法》 and 《办法》的说明.
  const nameless = taken.filter(({ held }) => ![...held].some((key) => wanted.some((annex) => has(annex, new Set([key])))));
  const others = nameless.filter(({ file }) => {
    const [best] = wanted.map((annex) => ({ annex, fit: namedLike(annex.title, file, guides.has(file)) })).sort((a, b) => b.fit - a.fit);
    if (!best?.fit) return true;
    there.add(best.annex);
    is.set(file, best.annex);
    return false;
  });
  // What is left may be any of the annexes, but not the document over again.
  const spare = others.filter(({ file }) => !guides.has(file) && !callsItself(NORM, file) && !repeats(file.text ?? [], body)).map(({ file }) => file),
    // A link to a file nobody fetched leads to an annex the text speaks of, or to a file of its own.
    linked = files.filter((file) => !file.taken).map((file) => ({ file, key: annexKey(file.words), name: titled(file.words) })),
    gone: Annex[] = [];
  let left = wanted.filter((annex) => !there.has(annex));
  for (const annex of wanted) {
    const at = linked.findIndex(({ file, key }) => (key !== null && has(annex, new Set([key]))) || namedLike(annex.title, file, guides.has(file)) > 0);
    if (at < 0) continue;
    // An annex whose own link led to nothing is not there, whatever else was fetched.
    if (!linked[at]!.file.blind && left.includes(annex)) gone.push(annex);
    is.set(linked[at]!.file, annex);
    linked.splice(at, 1);
  }
  left = left.filter((annex) => !gone.includes(annex));
  // A link that led to nothing and calls itself an annex is one of those left, whatever else was fetched; one that does
  // not say what it leads to may be one. A link with a name of its own is no annex the text speaks of while a file is
  // there that can be it. Behind a link without an address may be the very file that was fetched.
  let open = 0,
    doubtful = false;
  for (const link of linked.slice()) {
    const able = left.filter((annex) => link.key === null || !annex.key),
      { words, blind } = link.file,
      says = linksAnnex(words) || link.key !== null;
    if (able.length <= open || !(says || blind || !spare.length || isNameless(words))) continue;
    linked.splice(linked.indexOf(link), 1);
    if (says && !blind && able.length === 1) {
      gone.push(able[0]!);
      is.set(link.file, able[0]!);
      left = left.filter((annex) => annex !== able[0]);
      continue;
    }
    open++;
    doubtful ||= !blind;
  }
  if (!spare.length) gone.push(...left.splice(0));
  return {
    wanted,
    is,
    gone: wanted.filter((annex) => gone.includes(annex)),
    left,
    spare,
    // Where other files say which annex they are, one that does not is as likely something else.
    unsure: !!left.length && (there.size > 0 || gone.length > 0 || doubtful),
    linked,
    held: (annex) => taken.some(({ held }) => has(annex, held)),
  };
}

/** What the text calls 附表1, or an annex without saying whose, and what stands neither in it nor in a file nor in a picture. */
export function notFound(spoken: SpokenAnnexes, held: PlacedAnnexes["held"], files: readonly LinkedFile[], also: readonly string[]): Annex[] {
  const read = [...also, ...files.flatMap((file) => (file.text ?? []).map((block) => block.text))].map(plain);
  return spoken.unplaced.filter((annex) => !spoken.inBody.includes(annex.key) && !held(annex) && !read.some((text) => text.startsWith(plain(annex.name))));
}
/**
 * What a reader is told of annexes the document has and the archive does not. `body` is the document's own text, `also`
 * what was read in its pictures: a table the body calls 附表1 may stand in one of them or in an annex.
 */
export function missingAnnexes(body: readonly AnnexBlock[], language: string, files: readonly LinkedFile[], also: readonly string[] = []): string[] {
  const spoken = spokenAnnexes(body, language),
    { wanted, gone, left, spare, unsure, linked, held } = placeAnnexes(spoken, body, language, files),
    lines: string[] = [];
  if (gone.length) lines.push(`正文提到的${quoted(gone)}没有取到，没有读。`);
  if (unsure) lines.push(`正文提到的${quoted(left)}没有找到对应的文件，可能没有读全。`);
  else if (left.length > spare.length) lines.push(`正文提到 ${wanted.length} 份附件，本站只取到 ${spare.length} 份，其余没有读。`);
  const rest = Math.max(0, spare.length - left.length),
    lost = linked.filter(({ file }) => !file.blind);
  if (linked.length - lost.length > rest) lost.push(...linked.filter(({ file }) => file.blind));
  if (lost.length) lines.push(`正文里链接的${quoted(lost)}没有取回，没有读。`);
  const loose = notFound(spoken, held, files, also);
  if (loose.length > rest) lines.push(`正文还提到${quoted(loose)}，没有找到对应的内容，可能没有读全。`);
  return lines;
}
