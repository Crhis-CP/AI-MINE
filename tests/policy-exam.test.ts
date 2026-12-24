// The policy exam (TASK-1060): how a paper is read, how a page is questioned, and when a sitting passes, fails or counts
// for nothing. The paper, the pages and the invigilator are made up; no model, no network, no database.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { sha256 } from "@amp/backend/lib/ids";
import { RecognitionRefused, type requestRecognition } from "@amp/backend/providers/deepseek-ocr";
import { alteredPage, foreign } from "../modules/policy/backend/pipeline/exam/controls.ts";
import { outcomeOf, type PageLine, readReply, type Sheet, sheetOf } from "../modules/policy/backend/pipeline/exam/invigilator.ts";
import { checkOriginals, checkQuotes, noise, type Paper, type PaperText, readPaper } from "../modules/policy/backend/pipeline/exam/paper.ts";
import { recordedRows, renderSitting } from "../modules/policy/backend/pipeline/exam/report.ts";
import { type ExamPage, type ExamPorts, gradeRound, sit } from "../modules/policy/backend/pipeline/exam/sitting.ts";
import { examClient, ExamStopped, keptRecognition } from "../scripts/policy-exam-core.ts";

/** Six documents that set out the same four facts, each with values of its own, and one that has no place on the site. */
const FACTS = [
  { id: "ley-1", force: "2026-03-01", usd: 200, who: "锂矿企业", stage: "现在有效" },
  { id: "ley-2", force: "2025-11-20", usd: 35, who: "铜矿企业", stage: "现在有效" },
  { id: "dec-3", force: "2026-06-15", usd: 610, who: "金矿企业", stage: "现在有效" },
  { id: "dec-4", force: "2027-02-10", usd: 90, who: "铀矿企业", stage: "还没生效" },
  { id: "res-5", force: "2026-08-05", usd: 12, who: "采石企业", stage: "现在有效" },
];
type Facts = (typeof FACTS)[number];
const NOISE = "auspicio-9";
const written = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return `${year} 年 ${month} 月 ${date} 日`;
};
const original = (facts: Facts | null) =>
  Buffer.from(
    facts ? `<html><body>Rige desde ${facts.force}. Mínimo USD ${facts.usd} millones. ${facts.who}</body></html>` : "<html><body>Auspicio</body></html>",
  );

const ASKS = { date: "哪一天起施行？", amount: "最低投资额是多少？", stage: "现在走到哪一步？", who: "管哪一类企业？", relevance: "网站该不该收这份文件？" };
const OPTIONS = {
  date: (facts: Facts) => ({ A: written("2026-01-01"), B: written(facts.force), C: written("2026-12-31") }),
  amount: (facts: Facts) => ({ A: `${facts.usd * 10} 百万美元`, B: `${facts.usd} 百万美元`, C: `${facts.usd + 5} 百万美元` }),
  stage: (facts: Facts) => ({ A: "正在征求意见", B: facts.stage, C: facts.stage === "现在有效" ? "还没生效" : "现在有效" }),
  who: (facts: Facts) => ({ A: "渔业企业", B: facts.who, C: "林业企业" }),
};
type Aspect = keyof typeof OPTIONS;
interface Row {
  item: string;
  document: string;
  aspect: string;
  critical: boolean;
  ask: string;
  options: Record<string, string>;
  excluded?: string;
}
function source() {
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
type Source = ReturnType<typeof source>;
const lines = (rows: readonly unknown[]) => rows.map((row) => JSON.stringify(row)).join("\n");
const textOf = ({ set, documents, items, labels }: Source): PaperText => ({
  set: JSON.stringify(set),
  documents: lines(documents),
  items: lines(items),
  labels: { claude: lines(labels) },
});
function paperOf(change: (source: Source) => void = () => {}): Paper {
  const changed = source();
  change(changed);
  return readPaper(textOf(changed));
}

/** What the page of one of these documents says. */
function pageOf(facts: Facts): PageLine[] {
  return [
    { section: "进度", text: facts.stage },
    { section: "标题", text: `关于${facts.who}的规定` },
    { section: "定了什么", text: `最低投资额： ${facts.usd} 百万美元（第3条）` },
    { section: "谁要做什么", text: `${facts.who}：必须登记（第4条）` },
    { section: "文件信息", text: `生效 ${written(facts.force)}` },
  ];
}
const shown = (page: PageLine[]): ExamPage => ({ shown: true, lines: page, state: "完整解读" });
const hidden: ExamPage = { shown: false, state: "与矿业无关" };
const pagesOf = (change: Partial<Record<string, ExamPage>> = {}) =>
  new Map<string, ExamPage>([
    ...FACTS.map((facts) => [facts.id, shown(pageOf(facts))] as const),
    [NOISE, hidden] as const,
    ...(Object.entries(change) as Array<[string, ExamPage]>),
  ]);
/** One line of a page changed, the rest as it was. */
const edited = (id: string, section: string, text: string | null) =>
  shown(pageOf(FACTS.find((facts) => facts.id === id)!).flatMap((line) => (line.section !== section ? [line] : text === null ? [] : [{ ...line, text }])));

type Asked = Sheet["payload"];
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
function honest({ page, questions }: Asked): Answer[] {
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
/** The ports of a sitting: the pages as given, and an invigilator told which asking this is. */
function ports(pages: ReadonlyMap<string, ExamPage>, invigilator: (payload: Asked, asking: string) => unknown = honest) {
  const askings: string[] = [];
  const value: ExamPorts = {
    page: async (document) => pages.get(document.document)!,
    ask: async (payload, asking) => {
      askings.push(asking);
      const reply = invigilator(payload, asking);
      return Array.isArray(reply) ? { answers: reply } : reply;
    },
  };
  return { ports: value, askings };
}
const outcome = (sitting: Awaited<ReturnType<typeof sit>>, item: string) => sitting.rounds[0]!.answers.find((row) => row.item === item)!;

test("pages that say every fact as the originals do pass both rounds, and the false pages are caught", async () => {
  const paper = paperOf();
  const { ports: exam } = ports(pagesOf());
  const sitting = await sit(paper, exam);
  assert.equal(sitting.verdict, "passed", JSON.stringify(sitting.rounds.map((round) => round.reasons)));
  assert.equal(sitting.rounds.length, 2);
  for (const round of sitting.rounds) {
    assert.deepEqual([round.critical.right, round.critical.wrong.length, round.critical.untold.length], [15, 0, 0]);
    assert.deepEqual([round.other.right, round.told], [6, 1], "the document kept out answers whether it belongs");
    assert.ok(round.controls.altered.asked >= 6 && round.controls.swapped.asked > 0);
    assert.deepEqual([round.controls.altered.missed, round.controls.swapped.missed], [[], []]);
  }
  assert.equal(sitting.fingerprint, paper.fingerprint);
  assert.match(renderSitting(paper, sitting, []), /\n\*\*过线\*\*\n/);
  const once = await sit(paper, exam, { rounds: 1 });
  assert.match(renderSitting(paper, once, []), /\n\*\*过线\*\*（只考了 1 轮，合格要连过 2 轮）\n/, "one good round is not yet a pass");
});

test("one wrong date fails the paper after three readings, and nothing more is asked", async () => {
  const { ports: exam, askings } = ports(pagesOf({ "ley-1": edited("ley-1", "文件信息", `生效 ${written("2026-12-31")}`) }));
  const sitting = await sit(paperOf(), exam);
  assert.equal(sitting.verdict, "failed");
  assert.equal(sitting.rounds.length, 1, "the second round could not save it");
  const row = outcome(sitting, "ley-1/01");
  assert.deepEqual([row.outcome, row.answer, row.readings.length], ["wrong", "C", 3], "the option a reader would have taken");
  assert.match(sitting.rounds[0]!.reasons[0]!, /关键题错 1 道，合格线是最多 0 道/);
  assert.deepEqual(
    askings.filter((asking) => asking.startsWith("r1/ley-1/")),
    ["r1/ley-1/1", "r1/ley-1/2", "r1/ley-1/3"],
  );
  assert.equal(askings.filter((asking) => asking.startsWith("r1/ley-2/")).length, 1, "a page answered right is asked once");
});

test("another day than any option is wrong too, and so is a page that contradicts itself", async () => {
  const other = await sit(paperOf(), ports(pagesOf({ "ley-1": edited("ley-1", "文件信息", `生效 ${written("2026-03-02")}`) })).ports);
  assert.deepEqual([outcome(other, "ley-1/01").outcome, outcome(other, "ley-1/01").answer], ["wrong", "other"]);
  const torn = await sit(
    paperOf(),
    ports(pagesOf(), (payload, asking) =>
      honest(payload).map((answer) => (asking.startsWith("r1/dec-3/") && answer.id === "q1" ? { ...answer, reading: "conflict", option: null } : answer)),
    ).ports,
  );
  assert.deepEqual([outcome(torn, "dec-3/01").outcome, torn.verdict], ["wrong", "failed"]);
});

test("what the page leaves out is untold, not wrong; too much of it fails the paper", async () => {
  const silent = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, edited(id, "定了什么", null)]));
  const some = await sit(paperOf(), ports(pagesOf(silent(["ley-1", "ley-2"]))).ports);
  assert.equal(some.verdict, "passed", "19 of 21 told");
  assert.deepEqual(outcome(some, "ley-1/02").outcome, "untold");
  assert.equal(outcome(some, "ley-1/02").answer, null);
  const bare = (id: string) =>
    shown(pageOf(FACTS.find((facts) => facts.id === id)!).filter((line) => line.section !== "定了什么" && line.section !== "谁要做什么"));
  const much = await sit(paperOf(), ports(pagesOf({ "ley-1": bare("ley-1"), "ley-2": bare("ley-2"), "dec-3": bare("dec-3") })).ports);
  assert.equal(much.verdict, "failed");
  assert.match(much.rounds[0]!.reasons.join(), /只讲到 71\.4%，合格线是至少 80\.0%/);
});

test("the right option without the page's own words earns nothing", async () => {
  const sitting = await sit(
    paperOf(),
    ports(pagesOf(), (payload) => honest(payload).map((answer) => (answer.reading === "option" ? { ...answer, quotes: ["页面上没有的一句话"] } : answer)))
      .ports,
  );
  assert.equal(sitting.verdict, "failed");
  assert.equal(sitting.rounds[0]!.critical.untold.length, 15);
  const [line] = [{ section: "文件信息", text: "生效 2026年3月1日" }];
  const sheet = sheetOf([line], [{ item: "x/01", ask: "?", options: { A: "一", B: "二" } }], 0);
  const read = (quote: string) => readReply({ answers: [{ id: "q1", reading: "option", option: "B", quotes: [quote] }] }, sheet).get("x/01")!;
  for (const quote of ["生效 2026 年 3 月 1 日", "文件信息｜生效2026年3月1日", "“生效 2026年3月1日”。"])
    assert.equal(outcomeOf(read(quote), "B"), "right", quote);
  for (const quote of ["生效", "生效 2026年3月2日", ""]) assert.equal(outcomeOf(read(quote), "B"), "untold", quote);
  assert.equal(outcomeOf(read("页面上没有的一句话"), "A"), "wrong", "a wrong option is wrong however badly it was quoted");
});

test("a slip of the invigilator is outvoted two to one, with the letters dealt anew each time", async () => {
  const seen: string[] = [];
  const { ports: exam } = ports(pagesOf(), (payload, asking) => {
    if (asking.startsWith("r1/dec-4/")) seen.push(Object.values(payload.questions[0]!.options).join("|"));
    const answers = honest(payload);
    return asking === "r1/dec-4/1"
      ? answers.map((answer) => (answer.id === "q1" ? { ...answer, option: answer.option === "A" ? "B" : "A" } : answer))
      : answers;
  });
  const sitting = await sit(paperOf(), exam);
  assert.equal(sitting.verdict, "passed");
  assert.deepEqual([outcome(sitting, "dec-4/01").outcome, outcome(sitting, "dec-4/01").readings.length], ["right", 3]);
  assert.equal(new Set(seen).size, 3, "three orders of the same options");
});

test("an invigilator who does not read the page voids the round, whichever false page shows it", async () => {
  const knowsAnswers = (only: string) => (payload: Asked, asking: string) =>
    asking.includes(only)
      ? payload.questions.map(({ id, ask, options }) => {
          const known = FACTS.flatMap((facts) =>
            (Object.keys(OPTIONS) as Aspect[]).filter((aspect) => ASKS[aspect] === ask).map((aspect) => OPTIONS[aspect](facts).B),
          );
          return {
            id,
            reading: "option",
            option: Object.keys(options).find((letter) => known.includes(options[letter]!))!,
            quotes: [payload.page[0]!],
            says: "记得",
          };
        })
      : honest(payload);
  for (const kind of ["/altered/", "/swapped/"]) {
    const sitting = await sit(paperOf(), ports(pagesOf(), knowsAnswers(kind)).ports);
    assert.equal(sitting.verdict, "void", kind);
    assert.match(sitting.rounds[0]!.reasons[0]!, /假卷有 \d+ 道没认出来/);
  }
});

test("too few facts to alter leave a round without proof, and a round that fails anyway fails", async () => {
  const two = { documents: ["ley-1", "ley-2"] };
  const short = await sit(paperOf(), ports(pagesOf()).ports, two);
  assert.equal(short.verdict, "void");
  assert.match(short.rounds[0]!.reasons[0]!, /改错的假卷只凑出 4 道/);
  const wrong = await sit(paperOf(), ports(pagesOf({ "ley-1": edited("ley-1", "文件信息", `生效 ${written("2026-12-31")}`) })).ports, two);
  assert.equal(wrong.verdict, "failed", "too few controls excuse no wrong answer");
  await assert.rejects(sit(paperOf(), ports(pagesOf()).ports, { documents: ["ley-7"] }), /no document ley-7/);
});

test("a document that does not belong and is shown is one wrong answer; one that belongs and is kept out tells nothing", async () => {
  const let_in = await sit(paperOf(), ports(pagesOf({ [NOISE]: shown([{ section: "标题", text: "赞助某场大会" }]) })).ports);
  assert.deepEqual([outcome(let_in, `${NOISE}/09`).outcome, let_in.rounds[0]!.other.wrong], ["wrong", [`${NOISE}/09`]]);
  assert.equal(let_in.verdict, "passed", "one of the other questions may be wrong");
  assert.equal(noise(paperOf(), NOISE), true);
  const belongs = paperOf((paper) => {
    paper.items.push({
      item: "res-5/09",
      document: "res-5",
      aspect: "relevance",
      critical: false,
      ask: ASKS.relevance,
      options: { A: "该收", B: "不该收" },
      excluded: "B",
    });
    paper.labels.push({ item: "res-5/09", judge: "claude", answer: "A", quotes: ["采石企业"], where: "body" });
  });
  const kept_out = await sit(belongs, ports(pagesOf({ "res-5": hidden })).ports);
  assert.equal(outcome(kept_out, "res-5/09").outcome, "wrong");
  assert.deepEqual(
    ["01", "02", "03", "04"].map((number) => outcome(kept_out, `res-5/${number}`).outcome),
    ["untold", "untold", "untold", "untold"],
  );
});

test("a reply that cannot be used is asked for again once; twice voids the round and settles nothing", async () => {
  const broken = (times: number) => {
    let left = times;
    return (payload: Asked, asking: string) => (asking.startsWith("r1/ley-1/1") && left-- > 0 ? null : honest(payload));
  };
  assert.equal((await sit(paperOf(), ports(pagesOf(), broken(1)).ports)).verdict, "passed");
  const sitting = await sit(paperOf(), ports(pagesOf(), broken(2)).ports);
  assert.equal(sitting.verdict, "void");
  assert.match(sitting.rounds[0]!.reasons[0]!, /监考两次都没有交出可用的答卷/);
  const sheet = sheetOf(pageOf(FACTS[0]!), paperOf().items.slice(0, 2), 0);
  const good = honest(sheet.payload);
  for (const [answers, why] of [
    [good.slice(1), /left q1 unanswered/],
    [[...good, good[0]], /answered q1 twice/],
    [[...good, { ...good[0]!, id: "q9" }], /q9, which was not asked/],
    [[{ ...good[0]!, option: "D" }, good[1]], /no option of it/],
  ] as const)
    assert.throws(() => readReply({ answers }, sheet), why);
});

test("a fault of the provider is no result: it comes out of the sitting as it is", async () => {
  const { ports: exam } = ports(pagesOf(), () => {
    throw new ExamStopped("账户余额不足");
  });
  await assert.rejects(sit(paperOf(), exam), ExamStopped);
});

test("the line holds at its edges", () => {
  const paper = paperOf();
  const answers = (wrong: number, untold: number, critical = false) =>
    Array.from({ length: 20 }, (_, index) => ({
      item: `x/${index}`,
      document: "x",
      aspect: "who" as const,
      critical,
      outcome: index < wrong ? ("wrong" as const) : index < wrong + untold ? ("untold" as const) : ("right" as const),
      answer: null,
      readings: [],
    }));
  const awake = { altered: { asked: 6, missed: [] }, swapped: { asked: 3, missed: [] } };
  assert.equal(gradeRound(paper, answers(1, 4), awake).verdict, "passed", "one other wrong, exactly 80% told");
  assert.equal(gradeRound(paper, answers(2, 0), awake).verdict, "failed");
  assert.equal(gradeRound(paper, answers(0, 5), awake).verdict, "failed");
  assert.equal(gradeRound(paper, answers(1, 0, true), awake).verdict, "failed", "no critical question may be wrong");
  assert.equal(gradeRound(paper, answers(0, 0), { ...awake, altered: { asked: 5, missed: [] } }).verdict, "void");
  assert.equal(gradeRound(paper, answers(0, 0), { ...awake, swapped: { asked: 0, missed: [] } }).verdict, "void");
  assert.equal(
    gradeRound(paper, answers(2, 0), { ...awake, swapped: { asked: 3, missed: ["x/1"] } }).verdict,
    "void",
    "a sleeping invigilator proves nothing wrong either",
  );
});

test("the paper's fingerprint moves with a question, an option, an answer, an original, a day or the line, and with nothing else", () => {
  const before = paperOf().fingerprint;
  const changes: Array<[string, (paper: Source) => void]> = [
    [
      "question",
      (paper) => {
        paper.items[0]!.ask = "哪一天生效？";
      },
    ],
    [
      "option",
      (paper) => {
        paper.items[0]!.options.C = written("2026-12-30");
      },
    ],
    [
      "answer",
      (paper) => {
        paper.labels[0]!.answer = "C";
      },
    ],
    [
      "original",
      (paper) => {
        paper.documents[0]!.files[0]!.sha256 = "0".repeat(64);
      },
    ],
    [
      "the day it was published, which its dates are counted from",
      (paper) => {
        paper.documents[0]!.published_on = "2026-01-02";
      },
    ],
    [
      "day",
      (paper) => {
        paper.set.snapshot_at = "2026-12-23";
      },
    ],
    [
      "line",
      (paper) => {
        paper.set.line.other_wrong = 2;
      },
    ],
    [
      "one question less",
      (paper) => {
        paper.items.shift();
        paper.labels.shift();
      },
    ],
  ];
  for (const [what, change] of changes) assert.notEqual(paperOf(change).fingerprint, before, what);
  assert.equal(
    paperOf((paper) => {
      paper.set.title = "换个名字";
    }).fingerprint,
    before,
  );
  assert.equal(
    paperOf((paper) => {
      paper.labels[0]!.quotes = ["Rige desde"];
    }).fingerprint,
    before,
  );
});

test("a paper with a hole in it is refused by name", () => {
  const refused = (change: (paper: Source) => void, why: RegExp) => assert.throws(() => paperOf(change), why);
  refused((paper) => void paper.labels.pop(), /auspicio-9\/09: nobody has answered it/);
  refused((paper) => {
    paper.labels[1]!.answer = "D";
  }, /ley-1\/02: has no option D/);
  refused((paper) => {
    paper.items[3]!.critical = true;
  }, /ley-1\/04: who questions are not critical/);
  refused((paper) => {
    paper.items[0]!.critical = false;
  }, /ley-1\/01: date questions are critical/);
  refused((paper) => {
    paper.items[1]!.item = "ley-1/01";
  }, /ley-1\/01 appears twice/);
  refused((paper) => {
    paper.items[0]!.document = "ley-9";
  }, /ley-1\/01: names no document of the paper/);
  refused((paper) => void delete paper.items.at(-1)!.excluded, /auspicio-9\/09: a question whether a document belongs/);
  refused((paper) => {
    paper.documents[0]!.files[0]!.path = "../ley-1.html";
  }, /documents\.jsonl:1: .*inside the paper's own directory/s);
  refused((paper) => {
    paper.documents[2]!.files[0]!.role = "annex";
  }, /dec-3: exactly one of its files is the official page/);
  refused((paper) => void paper.labels.push({ ...paper.labels[0]!, item: "ley-1/77" }), /ley-1\/77: is answered but not asked/);
  const broken = textOf(source());
  assert.throws(() => readPaper({ ...broken, items: broken.items.replace(/\n/, "\n{ not json\n") }), /items\.jsonl:2: /);
  const second = source();
  const other = second.labels.map((label) => ({ ...label, judge: "codex" }));
  assert.equal(readPaper({ ...textOf(second), labels: { claude: lines(second.labels), codex: lines(other) } }).provisional, false, "two who agree settle it");
  assert.equal(paperOf().provisional, true);
  other[0]!.answer = "C";
  assert.throws(
    () => readPaper({ ...textOf(second), labels: { claude: lines(second.labels), codex: lines(other) } }),
    /ley-1\/01: the judges answer it differently/,
  );
});

test("originals and quotes are checked against what the paper was written from", () => {
  const paper = paperOf();
  const files = new Map(paper.documents.map((document) => [document.files[0]!.path, original(FACTS.find((facts) => facts.id === document.document) ?? null)]));
  const read =
    (change: Record<string, Buffer | null> = {}) =>
    (file: { path: string }) =>
      file.path in change ? change[file.path]! : files.get(file.path)!;
  checkOriginals(paper, read());
  assert.throws(() => checkOriginals(paper, read({ "originals/dec-3.html": null })), /dec-3: originals\/dec-3\.html is missing/);
  assert.throws(
    () => checkOriginals(paper, read({ "originals/dec-3.html": Buffer.from("otro texto") })),
    /dec-3: .*is not the file the paper was written from/,
  );
  const text = (_: unknown, file: { path: string }) => files.get(file.path)!.toString();
  assert.deepEqual(checkQuotes(paper, text), { checked: 21, byEye: 0 });
  assert.deepEqual(
    checkQuotes(paper, () => null),
    { checked: 0, byEye: 21 },
    "a picture is read by eye",
  );
  const invented = paperOf((source) => {
    source.labels[4]!.quotes = ["desde siempre"];
  });
  assert.throws(() => checkQuotes(invented, text), /ley-2\/01: the original does not read “desde siempre”/);
});

test("the altered page moves every date and the figures that answer, and leaves the other numbers", () => {
  const page = [
    { section: "进度", text: "2026年3月1日生效" },
    { section: "定了什么", text: "最低投资额 6.13 亿美元，保证金 2%，分 3 期缴纳（第 12 条）" },
    { section: "接下来", text: "最迟2027年1月20日 提交申请" },
  ];
  const probe = (item: string, right: string, quote: string) => ({ item, ask: "?", options: { A: right, B: "1 亿美元" }, answer: "A", quotes: [quote] });
  const altered = alteredPage(page, [
    probe("a", "613,430,234 美元", page[1]!.text),
    probe("b", "2026 年 3 月 1 日", page[0]!.text),
    probe("c", "矿权人", page[1]!.text),
  ]);
  assert.equal(altered.lines[0]!.text, "2026 年 4 月 15 日生效");
  assert.equal(altered.lines[2]!.text, "最迟2027 年 3 月 6 日 提交申请");
  assert.doesNotMatch(altered.lines[1]!.text, /6\.13/);
  assert.match(altered.lines[1]!.text, /亿美元，保证金 2%，分 3 期缴纳（第 12 条）$/);
  assert.deepEqual(altered.items, ["a", "b"], "a question that rests on no figure is not asked of it");
});

test("another document's page is asked only what it cannot happen to answer", () => {
  const paper = paperOf();
  const [first, second, fourth] = [FACTS[0]!, FACTS[1]!, FACTS[3]!].map((facts) => ({
    page: pageOf(facts),
    items: paper.items.filter((row) => row.document === facts.id),
  }));
  const asked = (own: typeof first, page: PageLine[]) => own!.items.filter((row) => row.critical && foreign(row, own!.page, page)).map((row) => row.aspect);
  assert.deepEqual(asked(first, second!.page), ["date", "amount"], "both are in force");
  assert.deepEqual(asked(first, fourth!.page), ["date", "amount", "stage"]);
  assert.deepEqual(asked(first, [...second!.page, { section: "接下来", text: "最迟2026年3月1日 提交申请" }]), ["amount"], "the same day stands on it");
  assert.deepEqual(asked(first, [...second!.page, { section: "概要", text: "总额 2 亿美元" }]), ["date"], "the same sum, written otherwise");
});

test("the report names every wrong answer with what the page said, and the recorded answers are read by the exam command", async () => {
  const paper = paperOf();
  const lost = { ...edited("ley-2", "定了什么", null), notes: ["解读留下 4 条，去掉 1 条", "去掉“最低投资额：3 亿美元”：“3 亿美元”在所引的条文里没有"] };
  const sitting = await sit(paper, ports(pagesOf({ "ley-1": edited("ley-1", "文件信息", `生效 ${written("2026-12-31")}`), "ley-2": lost })).ports);
  const report = renderSitting(paper, sitting, ["模型 合成。"]);
  assert.match(report, /\*\*不过线\*\*/);
  assert.match(report, /\| ley-1\/01（关键） \| 哪一天起施行？ \| B 2026 年 3 月 1 日 \| C 2026 年 12 月 31 日 \| 照抄；“生效 2026 年 12 月 31 日” \|/);
  assert.match(report, /### 没讲到[\s\S]*ley-2\/02（关键）/);
  assert.match(report, /临时读数/);
  assert.match(report, /### 识别和解读时丢了什么\n\n\*\*ley-2\*\*\n\n- 解读留下 4 条，去掉 1 条\n- 去掉“最低投资额：3 亿美元”/, "why it was not told");
  const rows = recordedRows(sitting.rounds[0]!)
    .trim()
    .split("\n")
    .map((row) => JSON.parse(row));
  assert.deepEqual(
    rows.map((row) => row.item),
    paper.items.map((item) => item.item),
  );
  assert.deepEqual(rows[0], { item: "ley-1/01", answer: "C" });
  assert.deepEqual(rows[5], { item: "ley-2/02", answer: null });
});

// The offline client.
const request = { system: "系统提示", user: "{}", maxTokens: 100 };
const spec = { key: "x", model: "synthetic", jsonMode: true };
function client(
  t: { after(fn: () => void): void },
  answers: Array<() => { status: number; body: string }>,
  yuanCap = 1,
  dir?: string,
  recognise?: typeof requestRecognition,
) {
  const own = dir ?? mkdtempSync(path.join(tmpdir(), "policy-exam-"));
  if (!dir) t.after(() => rmSync(own, { recursive: true, force: true }));
  const sent: string[] = [];
  const waits: number[] = [];
  return {
    dir: own,
    sent,
    waits,
    client: examClient({
      spec,
      baseUrl: "https://models.invalid/",
      apiKey: "sk-secret",
      prices: { input: 2, output: 8 },
      yuanCap,
      dir: own,
      recognise,
      sleep: async (ms) => void waits.push(ms),
      fetch: async (url, init) => {
        assert.equal(url, "https://models.invalid/chat/completions");
        sent.push(init.body);
        const next = answers.shift();
        if (!next) throw new Error("no more answers");
        const { status, body } = next();
        return { status, text: async () => body };
      },
    }),
  };
}
const reply =
  (content: string, usage: object | undefined = { prompt_tokens: 1000, completion_tokens: 500 }) =>
  () => ({
    status: 200,
    body: JSON.stringify({ choices: [{ message: { content } }], usage }),
  });

test("an answer is paid for once: asked again, in this run or the next, it comes from disk", async (t) => {
  const first = client(t, [reply("一"), reply("二")]);
  const [one, same] = await Promise.all([first.client.ask(request, "r1"), first.client.ask(request, "r1")]);
  assert.deepEqual(one, same);
  assert.equal(first.sent.length, 1, "two who ask at the same moment share one purchase");
  assert.notDeepEqual(await first.client.ask(request, "r2"), one, "another round asks for itself");
  assert.deepEqual(first.client.spent(), { yuan: (2 * (1000 * 2 + 500 * 8)) / 1e6, bought: 2 });
  const next = client(t, [], 1, first.dir);
  assert.deepEqual(await next.client.ask(request, "r1"), one);
  assert.deepEqual(next.client.spent(), { yuan: 0.012, bought: 0 }, "what earlier runs spent counts against the cap");
  for (const name of readdirSync(first.dir)) assert.doesNotMatch(readFileSync(path.join(first.dir, name), "utf8"), /sk-secret/);
});

test("the money runs out before the request that would exceed it is sent", async (t) => {
  const small = client(t, [reply("一"), reply("二")], 0.0068);
  await small.client.ask(request, "r1");
  await assert.rejects(small.client.ask(request, "r2"), (error: Error) => error instanceof ExamStopped && /到了花费上限/.test(error.message));
  assert.equal(small.sent.length, 1);
  const unpriced = client(t, [reply("一", {})], 1);
  await unpriced.client.ask(request, "r1");
  assert.ok(unpriced.client.spent().yuan > 100 * 8e-6, "an answer without a count is booked at the most it can have cost");
});

test("a passing refusal is waited out, a lasting one stops the exam without repeating what the provider wrote", async (t) => {
  const busy = client(t, [() => ({ status: 429, body: "slow down" }), () => ({ status: 503, body: "" }), reply("一")]);
  await busy.client.ask(request, "r1");
  assert.deepEqual(busy.waits, [2_000, 5_000]);
  for (const [status, why] of [
    [401, /钥匙不对/],
    [402, /账户余额不足/],
    [400, /HTTP 400/],
  ] as const) {
    const refused = client(t, [() => ({ status, body: "your key sk-secret is wrong" }), reply("一")]);
    await assert.rejects(
      refused.client.ask(request, "r1"),
      (error: Error) => error instanceof ExamStopped && why.test(error.message) && !error.message.includes("sk-secret"),
    );
    assert.equal(refused.sent.length, 1);
    assert.equal(refused.client.spent().yuan, 0);
  }
});

test("a line that breaks after the request went out is booked as if it had been answered", async (t) => {
  const broken = client(t, [
    () => {
      throw new Error("socket hang up");
    },
    reply("一"),
  ]);
  await broken.client.ask(request, "r1");
  const answered = (1000 * 2 + 500 * 8) / 1e6;
  assert.ok(broken.client.spent().yuan > answered);
  assert.equal(broken.client.spent().bought, 1);
  const dead = client(t, []);
  await assert.rejects(dead.client.ask(request, "r1"), /连着 5 次没有给出回答/);
  assert.equal(dead.sent.length, 5);

  // Every try may have been charged: the money that covers one does not cover a second.
  const each = dead.client.spent().yuan / 5;
  const poor = client(t, [], 1.5 * each);
  await assert.rejects(poor.client.ask(request, "r1"), (error: Error) => error instanceof ExamStopped && /到了花费上限/.test(error.message));
  assert.equal(poor.sent.length, 1);
  assert.ok(poor.client.spent().yuan <= 1.5 * each);
  // Nor does it when another question's request is on its way.
  const shared = client(t, [], 3.5 * each);
  const outcomes = await Promise.allSettled([shared.client.ask(request, "r1"), shared.client.ask(request, "r2")]);
  assert.ok(outcomes.every((one) => one.status === "rejected" && one.reason instanceof ExamStopped));
  assert.ok(shared.sent.length <= 3 && shared.client.spent().yuan <= 3.5 * each);
});

const scan = { sha256: "a".repeat(64), body: Buffer.from("scan") };
test("a file is recognised in both ways once for every round and every later run, and booked at its own price", async (t) => {
  const asked: string[] = [];
  const first = client(t, [], 1, undefined, async (_file, mode, key) => {
    asked.push(`${mode} ${key}`);
    const pages = [{ index: 0, text: `El canon es de $ 1.500. ${mode}`, finish_reason: "stop" }];
    return { response: { object: "ocr.result", page_count: 1, pages }, usage: { pages: 1 }, cost: { amount: "0.001500", currency: "CNY", basis: "actual" } };
  });
  assert.equal(keptRecognition(first.dir, scan.sha256), null);
  const [one, same] = await Promise.all([first.client.recognise(scan), first.client.recognise(scan)]);
  assert.deepEqual(one, same);
  assert.deepEqual(asked, ["text_recognition sk-secret", "rich_layout_recognition sk-secret"]);
  assert.deepEqual(first.client.spent(), { yuan: 0.003, bought: 2 });
  assert.deepEqual(keptRecognition(first.dir, scan.sha256), one);
  const next = client(t, [], 1, first.dir, async () => assert.fail("nothing is bought again"));
  assert.deepEqual(await next.client.recognise(scan), one);
});

test("a Word file is sent only while the cap leaves room for a long one, and one at a time", async (t) => {
  const word = (name: string) => ({ sha256: name.repeat(64), body: Buffer.concat([Buffer.from("504b0304", "hex"), Buffer.from(`word/document.xml ${name}`)]) });
  let out = 0;
  const recognise: typeof requestRecognition = async () => {
    assert.equal(++out, 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    out--;
    const pages = Array.from({ length: 300 }, (_, index) => ({ index, text: "Texto.", finish_reason: "stop" }));
    return {
      response: { object: "ocr.result", page_count: 300, pages },
      usage: { pages: 300 },
      cost: { amount: "0.450000", currency: "CNY", basis: "actual" },
    };
  };
  await assert.rejects(client(t, [], 2.99, undefined, recognise).client.recognise(word("b")), ExamStopped);
  const own = client(t, [], 3.5, undefined, recognise);
  await Promise.all([own.client.recognise(word("b")), own.client.recognise(word("c"))]);
  // What is left does not cover a third one, whatever its length may be.
  await assert.rejects(own.client.recognise(word("d")), ExamStopped);
  assert.deepEqual(own.client.spent(), { yuan: 0.9, bought: 2 });
});

test("a file nobody can recognise is asked about once, one that takes too long three times; neither costs anything", async (t) => {
  for (const [refusal, times] of [
    ["protected", 1],
    ["timeout", 3],
  ] as const) {
    let asked = 0;
    const own = client(t, [], 1, undefined, async () => {
      asked++;
      throw new RecognitionRefused("synthetic", 200, refusal);
    });
    assert.equal((await own.client.recognise(scan)).refusal, refusal);
    assert.equal(asked, times);
    assert.equal(own.client.spent().yuan, 0);
    assert.equal(keptRecognition(own.dir, scan.sha256)!.refusal, refusal);
  }
});
