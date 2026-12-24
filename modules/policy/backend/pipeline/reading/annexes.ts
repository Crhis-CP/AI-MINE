/**
 * What a document says of its annexes, and which of them the archive does not have (TASK-1062). Pure. An amending text
 * names annexes of other documents in every second line, so a mention is placed by the words around it: the document's
 * own, another document's, or neither. A mention that says neither is no annex yet, but it is not passed over: the
 * reader is told of it, because most sources do not list their annexes and the text is all there is to go by.
 *
 * What was fetched is told apart by what the files say themselves: the words that link them, the heading they begin
 * with, the file number on their pages. Nothing stands in for an annex silently that may be something else.
 */
import { ANNEX_GOES_ON, ZH_LIKELY_GOES_ON } from "../../core/provisions.ts";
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
const ZH_POINTS = /(?:见|按照?|依照|参照|如|使用|填写|本(?:通知|公告|办法|规定|细则|文件|规程|方案|决定|标准|意见)的?)\s*$/u;
const ZH_LISTED = /^\s*[所中](?:列|示|附)/u;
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

function chinese(blocks: readonly AnnexBlock[]): SpokenAnnexes {
  const lines = blocks.map((block) => block.text.normalize("NFKC").trim().replace(ZH_BULLET, "")),
    titles = new Map<string, string>(),
    inBody: string[] = [],
    unplaced = new Map<string, string>(),
    own = (key: string, title: string) => titles.set(key, title || (titles.get(key) ?? "")),
    isEntry = (text: string | undefined) => text !== undefined && text.search(ZH_ENTRY) === 0;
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
        before = text.slice(0, mention.index),
        behind = text.slice(mention.index + whole.length),
        sentence = before.search(/[^。;]*$/u),
        points = ZH_POINTS.test(before) || ZH_LISTED.test(behind) || (!!list && /\(\s*$/u.test(before));
      if (ZH_OTHER.test(before)) another = sentence;
      else if ((list || points) && (points || !(ZH_STRUCK.test(before) || ZH_AMENDED.test(behind))))
        // Behind an annex of another document a bare number may go on with those of the same document.
        for (const key of list ? (list.match(new RegExp(ZH_NUMERAL, "gu")) ?? []).map(keyOf) : [""])
          if (kind === "件" && (points || another !== sentence)) own(key, "");
          else unplaced.set(kindKey(kind, key), `附${kind}${key}`);
    }
    // "名单附后": what is meant is there when a later heading names it.
    for (const [words, what] of text.matchAll(ZH_BEHIND))
      if (!what || !lines.slice(i + 1).some((later) => later.length <= 60 && later.includes(what.slice(-2)))) unplaced.set(words, words);
  }
  const keys = [...titles.keys()],
    all = upTo(keys.some(Boolean) ? keys.filter(Boolean) : keys);
  return {
    own: all.map((key) => {
      const title = (titles.get(key) ?? "").trim(),
        told = titled(title).replaceAll("(", "（").replaceAll(")", "）");
      return { key, name: [key || !told ? `附件${key}` : "", told].filter(Boolean).join(" "), ...(title ? { title } : {}) };
    }),
    inBody,
    unplaced: [...unplaced].flatMap(([key, name]) => (all.includes(key) ? [] : [{ key, name }])),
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

function spanish(blocks: readonly AnnexBlock[]): SpokenAnnexes {
  const own = new Map<string, string>(),
    titles = new Map<string, string>(),
    /** The numeral each file number was given with. */
    numerals = new Map<string, string>(),
    inBody: string[] = [],
    others = new Set<string>(),
    loose = new Map<string, string>();
  for (const [i, { text: whole }] of blocks.entries()) {
    const text = whole.trim();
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
      if (!mention.index && text === text.toUpperCase() && standsUnder(blocks, i, true, isEsHeading, ES_CLOSING)) inBody.push(name);
      else if (whoseIs(text.slice(mention.index + name.length)) !== "another's") loose.set(name, name);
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
        whose = whoseIs(rest),
        // A file number says that the annex goes with this text; a recital may give that of any paper of the case.
        mine = whose ? whose === "own" : ES_HERE.test(rest) || ES_MADE.test(before) || (coded && !/^que\b/iu.test(text)),
        another = whose ? whose === "another's" : ES_THEIRS.test(before) && !/\b(?:presente|est[ae])\b[^.;]{0,60}$/iu.test(before),
        title = named.length === 1 ? ES_TITLE.exec(before)?.[1] : undefined;
      if (title) titles.set(named[0]!.key, title);
      for (const { key, name } of named)
        if (another) others.add(key);
        else if (mine) own.set(key, own.get(key) ?? name);
        else loose.set(key, name);
    }
  }
  if (own.size > 1) own.delete("");
  const files = new Map([...numerals].map(([file, key]) => [key, file]));
  return {
    own: upTo([...own.keys()]).map((key) => {
      const file = files.get(key) ?? (ES_CODE.test(key) ? key : undefined),
        title = titles.get(key);
      return { key, name: own.get(key) ?? `Anexo ${key}`, ...(title ? { title } : {}), ...(file ? { file } : {}) };
    }),
    inBody,
    unplaced: [...loose].flatMap(([key, name]) => (own.has(key) || others.has(key) || (!key && (own.size || others.size)) ? [] : [{ key, name }])),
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

const quoted = (annexes: readonly { name: string }[]) =>
  annexes
    .slice(0, 3)
    .map(({ name }) => `“${name}”`)
    .join("") + (annexes.length > 3 ? `等 ${annexes.length} 份附件` : "");
/**
 * What a reader is told of annexes the document has and the archive does not. `body` is the document's own text, `also`
 * what was read in its pictures: a table the body calls 附表1 may stand in one of them or in an annex.
 */
export function missingAnnexes(body: readonly AnnexBlock[], language: string, files: readonly LinkedFile[], also: readonly string[] = []): string[] {
  const spoken = spokenAnnexes(body, language),
    wanted = spoken.own.filter(({ key }) => !spoken.inBody.includes(key)),
    guides = guidesAmong(files, spoken.own),
    taken = files.filter((file) => file.taken).map((file) => ({ file, held: heldBy(file, guides.has(file), body, language) })),
    has = (annex: Annex, held: ReadonlySet<string>) => held.has(annex.key) || (!!annex.file && held.has(annex.file)),
    there = new Set(wanted.filter((annex) => taken.some(({ held }) => has(annex, held)))),
    lines: string[] = [];
  // A file without a number goes by its title; of two that fit, the longer: 《办法》 and 《办法》的说明.
  const nameless = taken.filter(({ held }) => ![...held].some((key) => wanted.some((annex) => has(annex, new Set([key])))));
  const others = nameless.filter(({ file }) => {
    const [best] = wanted.map((annex) => ({ annex, fit: namedLike(annex.title, file, guides.has(file)) })).sort((a, b) => b.fit - a.fit);
    if (!best?.fit) return true;
    there.add(best.annex);
    return false;
  });
  // What is left may be any of the annexes, but not the document over again.
  const spare = others.filter(({ file }) => !guides.has(file) && !callsItself(NORM, file) && !repeats(file.text ?? [], body)).length,
    // A link to a file nobody fetched leads to an annex the text speaks of, or to a file of its own.
    linked = files.filter((file) => !file.taken).map((file) => ({ file, key: annexKey(file.words), name: titled(file.words) })),
    gone: Annex[] = [];
  let left = wanted.filter((annex) => !there.has(annex));
  for (const annex of wanted) {
    const at = linked.findIndex(({ file, key }) => (key !== null && has(annex, new Set([key]))) || namedLike(annex.title, file, guides.has(file)) > 0);
    if (at < 0) continue;
    // An annex whose own link led to nothing is not there, whatever else was fetched.
    if (!linked[at]!.file.blind && left.includes(annex)) gone.push(annex);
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
    if (able.length <= open || !(says || blind || !spare || isNameless(words))) continue;
    linked.splice(linked.indexOf(link), 1);
    if (says && !blind && able.length === 1) {
      gone.push(able[0]!);
      left = left.filter((annex) => annex !== able[0]);
      continue;
    }
    open++;
    doubtful ||= !blind;
  }
  if (!spare) gone.push(...left.splice(0));
  if (gone.length) lines.push(`正文提到的${quoted(wanted.filter((annex) => gone.includes(annex)))}没有取到，没有读。`);
  // Where other files say which annex they are, one that does not is as likely something else.
  if (left.length && (there.size || gone.length || doubtful)) lines.push(`正文提到的${quoted(left)}没有找到对应的文件，可能没有读全。`);
  else if (left.length > spare) lines.push(`正文提到 ${wanted.length} 份附件，本站只取到 ${spare} 份，其余没有读。`);
  const rest = Math.max(0, spare - left.length),
    lost = linked.filter(({ file }) => !file.blind);
  if (linked.length - lost.length > rest) lost.push(...linked.filter(({ file }) => file.blind));
  if (lost.length) lines.push(`正文里链接的${quoted(lost)}没有取回，没有读。`);
  const read = [...also, ...files.flatMap((file) => (file.text ?? []).map((block) => block.text))].map(plain),
    loose = spoken.unplaced.filter(
      (annex) => !spoken.inBody.includes(annex.key) && !taken.some(({ held }) => has(annex, held)) && !read.some((text) => text.startsWith(plain(annex.name))),
    );
  if (loose.length > rest) lines.push(`正文还提到${quoted(loose)}，没有找到对应的内容，可能没有读全。`);
  return lines;
}
