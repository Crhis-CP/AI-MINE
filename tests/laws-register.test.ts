// 法规底账（industry/laws）：每个字段都认得；中文里的每个数、每个日子都能在自己的官方引文里找到；先后排得出来。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import { LAW_COVERAGE, LAW_DOCUMENTS, LAW_FILES, LAW_KNOWN, LAW_SETS, type LawDocument, type LawFile } from "@amp/industry/laws";
import { PolicyTheme } from "@amp/contracts/http/public";
import { chineseNumber, claimsIn, conditionsToCheck, daysInSource, numbersInSource, quoted, registerProblems, unsourced } from "../industry/laws/check.ts";
import { matchRegister } from "../modules/policy/backend/laws/merge.ts";

const places = new Set<string>(JURISDICTIONS.map((row) => row.id));
const text = z.string().trim().min(1);
const day = z.iso.date();
const url = z.url({ protocol: /^https?$/ });
const from = { clause: text, quote: text, in: text.optional() };
const Rule = z.strictObject({ id: text, item: text.max(20), full: text.max(24).optional(), about: text.optional(), words: z.array(text).min(1).optional() });
const LawSetFile = z.strictObject({
  id: text,
  place: text,
  name: text,
  name_en: text,
  summary: text,
  groups: z.array(z.strictObject({ title: text, title_en: text, rules: z.array(Rule).min(1) })).min(1),
  facts: z.array(text).min(1).max(4),
});
const LawDocumentFile = z.strictObject({
  id: text,
  place: text,
  kind: z.enum(["rule", "draft", "project"]),
  instrument: text,
  number: text.nullable(),
  authority: text,
  title: text,
  short: text.max(20).optional(),
  original_title: text.nullable(),
  language: z.enum(["es", "zh-CN"]),
  url,
  aliases: z.array(url).optional(),
  attachments: z.array(z.strictObject({ id: text, title: text, url: url.nullable() })).optional(),
  dates: z.strictObject({
    signed: day.optional(),
    published: day,
    effective: day.nullable().optional(),
    comment_until: day.optional(),
    expires: day.optional(),
  }),
  starts: z.strictObject({ clause: text, quote: text, in: text.optional() }).optional(),
  checked: z.strictObject({ on: day, sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  added: day.optional(),
  importance: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  themes: z.array(PolicyTheme).min(1),
  sets: z.array(text).optional(),
  headline: text,
  summary: text.optional(),
  why: z.strictObject({ text, quote: text, in: text.optional() }).optional(),
  comment_how: z.strictObject({ text, quote: text, in: text.optional() }).optional(),
  changes: z
    .array(
      z.strictObject({
        rule: text.optional(),
        item: text.optional(),
        change: z.enum(["new", "changed", "removed", "restated"]),
        now: text.nullable(),
        before: text.optional(),
        before_from: z.strictObject({ title: text, url, clause: text, quote: text }).optional(),
        from: day.optional(),
        note: text.optional(),
        ...from,
      }),
    )
    .optional(),
  duties: z
    .array(
      z.strictObject({
        who: text,
        modality: z.enum(["must", "may", "must_not", "exempt"]),
        action: text,
        when: text.optional(),
        otherwise: text.optional(),
        ...from,
      }),
    )
    .optional(),
  ahead: z
    .array(
      z
        .strictObject({
          day: day.optional(),
          every: z
            .string()
            .regex(/^\d{2}-\d{2}$/)
            .optional(),
          kind: z.enum(["comment", "apply", "comply", "file", "pay", "invest", "effective", "expires"]),
          what: text,
          who: text.optional(),
          rule: text.optional(),
          ...from,
        })
        .refine((row) => !row.day !== !row.every, "写某一天，或者每年的月-日"),
    )
    .optional(),
  repeals: z.array(z.strictObject({ title: text, document: text.optional() })).optional(),
  project: z
    .strictObject({
      name: text,
      place: text,
      company: text.optional(),
      minerals: z.array(text).optional(),
      amount_usd: z.number().positive().optional(),
      joined: day.optional(),
      invest_by: day.optional(),
    })
    .optional(),
  open: z.array(text).optional(),
  derived: z.record(text, text).optional(),
});

test("底账的每个文件都是认得的字段，附件引文指得到附件", () => {
  for (const file of LAW_FILES) z.strictObject({ sets: z.array(LawSetFile).optional(), documents: z.array(LawDocumentFile).optional() }).parse(file);
  for (const document of LAW_DOCUMENTS) {
    const attachments = new Set((document.attachments ?? []).map((attachment) => attachment.id));
    for (const row of [
      ...(document.changes ?? []),
      ...(document.duties ?? []),
      ...(document.ahead ?? []),
      ...(document.why ? [document.why] : []),
      ...(document.comment_how ? [document.comment_how] : []),
      ...(document.starts ? [document.starts] : []),
    ])
      if (row.in) assert.ok(attachments.has(row.in), `${document.id} 没有附件 ${row.in}`);
    assert.ok(!document.project || places.has(document.project.place), document.id);
  }
  z.array(z.strictObject({ url, note: text })).parse(LAW_KNOWN);
  z.array(z.strictObject({ place: text, until: day.nullable(), how: text })).parse(LAW_COVERAGE);
  // 有规定或文件的每个地方，都说清查到哪天。
  const covered = new Set(LAW_COVERAGE.map((row) => row.place));
  for (const { place } of [...LAW_SETS, ...LAW_DOCUMENTS]) assert.ok(covered.has(place), `${place} 没写查到哪天`);
});

test("底账里的数、日子、先后都对得上", () => {
  assert.deepEqual(registerProblems(LAW_FILES, places), []);
  // 同一个官方网址只能是一份文件。
  const urls = LAW_DOCUMENTS.flatMap((document) => [document.url, ...(document.aliases ?? [])]);
  assert.deepEqual(
    urls.filter((value, i) => urls.indexOf(value) !== i),
    [],
  );
});

test("改错一个数、一个日子、漏了出处，都说得出是哪份文件的哪一条", () => {
  const wrong = (id: string, edit: (document: LawDocument) => void) => {
    const files = structuredClone(LAW_FILES) as LawFile[];
    edit(files.flatMap((file) => file.documents ?? []).find((document) => document.id === id)!);
    return registerProblems(files, places);
  };
  const target = LAW_DOCUMENTS.find((document) => document.id === "ar-decreto-105-2026")!;
  assert.deepEqual(
    wrong(target.id, (document) => {
      const change = document.changes!.find((row) => row.rule === "rigi-apply-by")!;
      change.now = change.now!.replace("2027年", "2029年");
    }),
    [`${target.id}：变了什么 1（rigi-apply-by） 里这些数在引文里找不到：2029年7月8日`],
  );
  assert.match(wrong(target.id, (document) => (document.headline = "申请期延到2028年7月8日"))[0]!, /一句话结论里这些数在引文里找不到：2028年7月8日/);
  assert.ok(wrong(target.id, (document) => (document.changes![0]!.quote = " ")).some((line) => line.includes("没有引文")));
  // 页面已经写了“必须”，做什么那一句不再写一遍；算出来的数，读者要在页面上找得到。
  assert.deepEqual(
    wrong("cn-zrg-2026-7", (document) => (document.duties![0]!.action = "应当登记")),
    ["cn-zrg-2026-7：“应当登记”开头又写了一遍必须、可以、不得：页面已经照 modality 写在前面"],
  );
  assert.deepEqual(
    wrong("ar-ley-27701", (document) => (document.derived = { ...document.derived, "59": "1,900 ÷ 320 ≈ 5.9" })),
    ["ar-ley-27701：derived 里的“59”，中文里没有这个写法"],
  );
  assert.deepEqual(
    wrong("ar-decreto-749-2024", (document) => (document.derived = { ...document.derived, "2": "bienales" })),
    ["ar-decreto-749-2024：derived 里的“2”，中文里说的不止一样（后面接着亿、期、年）：连单位一起写，例如“2 年”"],
  );
  // 有没有效、定稿没有，页面每天照日期写；底账里写死一句，过一阵就和页首对不上。
  for (const [stale, text] of [
    ["没有定稿", "意见已经截止，还没有定稿。"],
    ["还在用", "2009年公布，现在还在用。"],
    ["去年", "分法和去年一样。"],
  ] as const) {
    const told = wrong("cn-ajzj-20", (document) => (document.summary = text));
    assert.ok(
      told.some((line) => line.includes(`摘要里的“${stale}”过一阵就不对了`)),
      told.join("；"),
    );
  }
  // 以后补进来的要写哪天补的，追踪的读者才看得到它是新来的；首批的不写。
  for (const edit of [(document: LawDocument) => (document.dates = { published: "2027-01-05" }), (document: LawDocument) => (document.added = "2026-12-01")])
    assert.ok(wrong(target.id, edit).some((line) => line.includes("added 写补进底账的那天")));
  // 同一天两份文件都写同一条，排不出先后。
  const clash = wrong(target.id, (document) => {
    const other = LAW_DOCUMENTS.find(
      (candidate) => candidate.id !== target.id && candidate.changes?.some((change) => change.rule === document.changes![0]!.rule),
    )!;
    document.changes![0]!.from = other.dates.effective ?? other.dates.published;
  });
  assert.ok(
    clash.some((line) => line.includes("分不出先后")),
    clash.join("\n"),
  );
  // 前面有人写过的不能说成“以前没有”；引文和更早的一字不差，就不是“改了”。
  const by = (document: LawDocument) => document.changes!.find((row) => row.rule === "rigi-apply-by")!;
  const first = LAW_DOCUMENTS.find((document) => document.id === "ar-ley-27742")!;
  assert.deepEqual(
    wrong(target.id, (document) => (by(document).change = "new")),
    [`rigi-apply-by：${target.id} 写成“以前没有”，可是 ${first.id} 写过这条`],
  );
  assert.ok(wrong(target.id, (document) => (by(document).quote = by(first).quote)).some((line) => line.includes("引文却和更早的一字不差")));
  // 接不上旧条文的，页面会写“原来怎样没查到”；为什么没有，要在“要留意的”里说。
  assert.deepEqual(
    wrong("cn-gwy-241", (document) => (document.open = ["这里用的是转载。"])),
    ["cn-gwy-241：cn-term-mining、cn-pay-area-mine 改了，却接不上旧条文；没取到的在“要留意的”里说明"],
  );
  // 生效日、到期日照官方那一句重算：日期写错、算错、推算的没写算法、抄漏了那一句，都报。
  for (const [id, edit, told] of [
    [
      "cn-zrg-2026-7",
      (document: LawDocument) => (document.dates.effective = "2026-12-16"),
      "生效日写的是 2026-12-16，和原文“本通知自2026年12月15日起施行，有效期5年。”对不上",
    ],
    ["cn-zrg-2026-7", (document: LawDocument) => (document.dates.expires = "2031-12-15"), "到期日写的是 2031-12-15，照原文算是 2031-12-14"],
    ["cn-zrg-2024-1", (document: LawDocument) => delete document.dates.expires, "到期日写的是 没有，照原文算是 2029-04-14"],
    ["ar-me-2000-2026", (document: LawDocument) => (document.dates.effective = "2026-11-19"), "生效日写的是 2026-11-19，和原文"],
    ["ar-me-2131-2026", (document: LawDocument) => delete document.derived, "生效日 2026-12-04 是推算的，算法要写进 derived"],
    ["ar-decreto-105-2026", (document: LawDocument) => delete document.starts, "生效日没有出处"],
  ] as const) {
    const found = wrong(id, edit);
    assert.ok(
      found.some((line) => line.startsWith(`${id}：${told}`)),
      `${told}：${found.join("；")}`,
    );
  }
});

test("认得中文、西语里各种写法的数和日子", () => {
  assert.deepEqual(["三百二十", "二〇二六", "十", "一千零五", "三万", "abc"].map(chineseNumber), [320, 2026, 10, 1005, 30_000, null]);
  const numbers = numbersInSource("USD 2.100.000.000, treinta y cinco por ciento (35%), 1,5 y 百分之二十，3亿元，１０日");
  for (const n of [2_100_000_000, 35, 1.5, 20, 300_000_000, 10]) assert.ok(numbers.has(n), String(n));
  assert.deepEqual(daysInSource("el 8 de julio de 2027"), [
    { y: 2027, m: 7, d: 8 },
    { y: 2027, m: 7, d: null },
  ]);
  assert.deepEqual(daysInSource("自二〇二六年六月十五日起施行"), [{ y: 2026, m: 6, d: 15 }]);
  assert.deepEqual(
    claimsIn("第12条、自然资规〔2026〕7号，2027年7月8日前投 2 亿美元").map((claim) => claim.raw),
    ["2027年7月8日", "2 亿"],
  );
  assert.deepEqual(unsourced("最多三年", { quotes: "三年", days: [], derived: {} }), ["三年（量要写成阿拉伯数字）"]);
  assert.deepEqual(unsourced("最快 2 年摊完，至少投 2 亿", { quotes: "", days: [], derived: { "2 年": "第183条" } }), ["2 亿"], "写了单位的只管那一处");
  assert.ok(quoted("ARTÍCULO 1°.-  Prorrógase, por UN (1) año, el plazo", "Prorrógase, por UN (1) año … el plazo"));
  assert.ok(!quoted("Prorrógase por UN (1) año", "Prorrógase por DOS (2) años"));
});

test("引文停在半句、中文漏了条件的，提醒看一眼", () => {
  const law = "矿业权转让的，应当办理转移登记。未经登记，不发生效力，法律另有规定的除外。采矿权的期限最长为三十年。";
  assert.deepEqual(conditionsToCheck(law, { quote: "未经登记，不发生效力", text: "办完转移登记就生效" }), ["没引：法律另有规定的除外。"]);
  const whole = "未经登记，不发生效力，法律另有规定的除外";
  assert.deepEqual(conditionsToCheck(law, { quote: whole, text: "办完转移登记就生效" }), ["引了，中文没提：除外"]);
  assert.deepEqual(conditionsToCheck(law, { quote: whole, text: "办完转移登记就生效，法律另有规定的除外" }), []);
  assert.deepEqual(conditionsToCheck(law, { quote: "采矿权的期限最长为三十年", text: "最长 30 年" }), [], "别的句子里的条件不算");
  const decree =
    "Artículo 5. El plazo será de DOS (2) años, siempre que el proyecto siga activo. No obstante, podrá prorrogarse una vez. Artículo 6. Salvo dispensa, rige la ley.";
  assert.deepEqual(conditionsToCheck(decree, { quote: "El plazo será de DOS (2) años", text: "管 2 年" }), [
    "没引：siempre que el proyecto siga activo.",
    "没引：No obstante,",
  ]);
});

test("数据库里早有的旧文书名单，都不和底账重复", () => {
  const listed = LAW_KNOWN.map(({ url: address }, i) => ({
    id: `pol_${i}`,
    url: address,
    place: { code: "AR", label: "阿根廷", label_en: "Argentina", parent: null },
    label: address,
    number: null,
    published: null,
  }));
  assert.deepEqual([...matchRegister(LAW_DOCUMENTS, listed).policies.keys()], []);
});

test("自动解读和考试读的转换，引用链到不了底账", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const seen = new Set<string>();
  const walk = (path: string) => {
    if (seen.has(path)) return;
    seen.add(path);
    const source = read(path);
    assert.ok(!/from "@amp\/industry\/laws"/.test(source), `${path} 引用了底账`);
    for (const [, next] of source.matchAll(/from "(\.\/[\w-]+\.ts)"/g)) walk(`../modules/policy/backend/laws/${next!.slice(2)}`);
  };
  walk("../modules/policy/backend/laws/from-policy.ts");
  assert.ok(seen.size > 2);
});
