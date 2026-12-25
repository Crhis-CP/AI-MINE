// The made-up paper of the policy exam's tests (TASK-1060, TASK-1061): six documents, what their pages say, and an
// invigilator who reads a page and nothing else.
import { sha256 } from "@amp/backend/lib/ids";
import type { PageLine, Sheet } from "../modules/policy/backend/pipeline/exam/invigilator.ts";
import { type Paper, type PaperText, readPaper } from "../modules/policy/backend/pipeline/exam/paper.ts";
import type { ExamPage } from "../modules/policy/backend/pipeline/exam/sitting.ts";

/** Six documents that set out the same four facts, each with values of its own, and one that has no place on the site. */
export const FACTS = [
  { id: "ley-1", force: "2026-03-01", usd: 200, who: "锂矿企业", stage: "现在有效" },
  { id: "ley-2", force: "2025-11-20", usd: 35, who: "铜矿企业", stage: "现在有效" },
  { id: "dec-3", force: "2026-06-15", usd: 610, who: "金矿企业", stage: "现在有效" },
  { id: "dec-4", force: "2027-02-10", usd: 90, who: "铀矿企业", stage: "还没生效" },
  { id: "res-5", force: "2026-08-05", usd: 12, who: "采石企业", stage: "现在有效" },
];
type Facts = (typeof FACTS)[number];
export const NOISE = "auspicio-9";
export const written = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return `${year} 年 ${month} 月 ${date} 日`;
};
export const original = (facts: Facts | null) =>
  Buffer.from(
    facts ? `<html><body>Rige desde ${facts.force}. Mínimo USD ${facts.usd} millones. ${facts.who}</body></html>` : "<html><body>Auspicio</body></html>",
  );

export const ASKS = {
  date: "哪一天起施行？",
  amount: "最低投资额是多少？",
  stage: "现在走到哪一步？",
  who: "管哪一类企业？",
  relevance: "网站该不该收这份文件？",
};
export const OPTIONS = {
  date: (facts: Facts) => ({ A: written("2026-01-01"), B: written(facts.force), C: written("2026-12-31") }),
  amount: (facts: Facts) => ({ A: `${facts.usd * 10} 百万美元`, B: `${facts.usd} 百万美元`, C: `${facts.usd + 5} 百万美元` }),
  stage: (facts: Facts) => ({ A: "正在征求意见", B: facts.stage, C: facts.stage === "现在有效" ? "还没生效" : "现在有效" }),
  who: (facts: Facts) => ({ A: "渔业企业", B: facts.who, C: "林业企业" }),
};
export type Aspect = keyof typeof OPTIONS;
interface Row {
  item: string;
  document: string;
  aspect: string;
  critical: boolean;
  ask: string;
  options: Record<string, string>;
  excluded?: string;
}
export function source() {
  const documents = [...FACTS.map((facts) => ({ id: facts.id, facts })), { id: NOISE, facts: null }].map(({ id, facts }) => ({
    document: id,
    title: id,
    number: null,
    authority: "机关",
    signed_on: null,
    published_on: "2025-10-01",
    url: `https://source.invalid/${id}`,
    files: [{ role: "body", path: `originals/${id}.html`, sha256: sha256(original(facts)), bytes: original(facts).byteLength }],
  }));
  const items: Row[] = FACTS.flatMap((facts) =>
    (Object.keys(OPTIONS) as Aspect[]).map((aspect, index) => ({
      item: `${facts.id}/0${index + 1}`,
      document: facts.id,
      aspect: aspect as string,
      critical: aspect !== "who",
      ask: ASKS[aspect],
      options: OPTIONS[aspect](facts) as Record<string, string>,
    })),
  );
  const relevance = (document: string): Row => ({
    item: `${document}/09`,
    document,
    aspect: "relevance",
    critical: false,
    ask: ASKS.relevance,
    options: { A: "该收", B: "不该收" },
    excluded: "B",
  });
  items.push(relevance(NOISE));
  const quotes: Record<string, (facts: Facts) => string> = {
    date: (facts) => `desde ${facts.force}`,
    amount: (facts) => `USD ${facts.usd} millones`,
    stage: (facts) => `Rige desde ${facts.force}`,
    who: (facts) => facts.who,
  };
  const labels = items.map((row) => {
    const facts = FACTS.find((known) => known.id === row.document);
    return { item: row.item, judge: "claude", answer: "B", quotes: [facts ? quotes[row.aspect]!(facts) : "Auspicio"], where: "body" };
  });
  const set = {
    set: "policy",
    batch: "synthetic",
    kind: "facts",
    title: "合成题卷",
    country: "AR",
    snapshot_at: "2026-12-22",
    line: { critical_wrong: 0, other_wrong: 1, told: 0.8, rounds: 2 },
  };
  return { set, documents, items, labels };
}
export type Source = ReturnType<typeof source>;
export const lines = (rows: readonly unknown[]) => rows.map((row) => JSON.stringify(row)).join("\n");
export const textOf = ({ set, documents, items, labels }: Source): PaperText => ({
  set: JSON.stringify(set),
  documents: lines(documents),
  items: lines(items),
  labels: { claude: lines(labels) },
});
export function paperOf(change: (source: Source) => void = () => {}): Paper {
  const changed = source();
  change(changed);
  return readPaper(textOf(changed));
}

/** What the page of one of these documents says. */
export function pageOf(facts: Facts): PageLine[] {
  return [
    { section: "进度", text: facts.stage },
    { section: "标题", text: `关于${facts.who}的规定` },
    { section: "定了什么", text: `最低投资额： ${facts.usd} 百万美元（第3条）` },
    { section: "谁要做什么", text: `${facts.who}：必须登记（第4条）` },
    { section: "文件信息", text: `生效 ${written(facts.force)}` },
  ];
}
export const shown = (page: PageLine[]): ExamPage => ({ shown: true, lines: page, state: "完整解读" });
export const hidden: ExamPage = { shown: false, state: "与矿业无关" };
export const pagesOf = (change: Partial<Record<string, ExamPage>> = {}) =>
  new Map<string, ExamPage>([
    ...FACTS.map((facts) => [facts.id, shown(pageOf(facts))] as const),
    [NOISE, hidden] as const,
    ...(Object.entries(change) as Array<[string, ExamPage]>),
  ]);
/** One line of a page changed, the rest as it was. */
export const edited = (id: string, section: string, text: string | null) =>
  shown(pageOf(FACTS.find((facts) => facts.id === id)!).flatMap((line) => (line.section !== section ? [line] : text === null ? [] : [{ ...line, text }])));

export type Asked = Sheet["payload"];
interface Answer {
  id: string;
  reading: string;
  option: string | null;
  quotes: string[];
  says: string;
}
/** Where on a page each question is answered, for a reader who looks. */
const TOPIC: Record<string, RegExp> = {
  [ASKS.date]: /^文件信息｜生效 /,
  [ASKS.amount]: /^定了什么｜最低投资额/,
  [ASKS.stage]: /^进度｜/,
  [ASKS.who]: /^谁要做什么｜/,
};
/** An invigilator who reads the page and nothing else. */
export function honest({ page, questions }: Asked): Answer[] {
  return questions.map(({ id, ask, options }) => {
    const line = page.find((candidate) => TOPIC[ask]?.test(candidate));
    if (!line) return { id, reading: "silent", option: null, quotes: [], says: "没有说到" };
    const words = line.slice(line.indexOf("｜") + 1);
    const option = Object.keys(options).find((letter) =>
      ask === ASKS.stage || ask === ASKS.who ? words.startsWith(options[letter]!) : words.includes(` ${options[letter]}`),
    );
    return option
      ? { id, reading: "option", option, quotes: [words], says: "照抄" }
      : { id, reading: "other", option: null, quotes: [words], says: "说了别的" };
  });
}
