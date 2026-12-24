// 后来的文件倒过来认（TASK-1073）：谁废止了它、谁改了它、草案的正式文本是哪一份。文件都是编的，写法照公报的来，
// 读的是程序真正从原文读出来的文号和引文。认不准的写“还没核实”，不当成事实，也不再说它有效。
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyInstrument } from "../modules/policy/backend/core/instrument-gate.ts";
import { type Later, relate, withLater } from "../modules/policy/backend/laws/later.ts";
import { ruleNames } from "../modules/policy/backend/laws/names.ts";
import { type LawAct, type LawEntry, lawPlace } from "../modules/policy/backend/laws/shape.ts";
import { readFacts, readQuotes } from "../modules/policy/backend/publication/read-facts.ts";

const SM = "阿根廷经济部矿业秘书处",
  SE = "阿根廷经济部能源秘书处";
type Made = {
  authority?: string;
  number?: string | null;
  title?: string;
  original_title?: string;
  instrument?: string;
  place?: string;
  published?: string | null;
  effective?: string | null;
  status?: LawEntry["listed"]["status"];
  basis?: LawEntry["listed"]["basis"];
  draft?: boolean;
  days?: string[];
  acts?: LawAct[];
};
function made(id: string, { place = "AR", published = "2020-06-01", effective = null, draft = false, days = [], acts = [], ...listed }: Made): LawEntry {
  const title = listed.title ?? listed.number ?? id;
  return {
    listed: {
      id,
      place: lawPlace(place),
      authority: SM,
      instrument: null,
      number: null,
      original_title: null,
      status: "in_force",
      basis: "basic",
      ...listed,
      title,
    },
    times: { kind: draft ? "draft" : "rule", published, effective, comment_until: null, expires: null, ended: null },
    days: days.map((date) => ({ date, kind: "file", one_project: false })),
    since: published,
    acts,
  } as unknown as LawEntry;
}
/** 程序从一份原文里读出的：改了谁、废止了谁，和那句引文。 */
function actsIn(text: string, title: string, country: "AR" | "CN"): LawAct[] {
  const gate = classifyInstrument({ title, number: null, issuer: null, text, language: country === "CN" ? "zh-CN" : "es", jurisdiction: country });
  const facts = readFacts(
    { jurisdiction: country, publicationDate: null, officialUrl: "https://gov.invalid/1", originalTitle: title },
    { text, confirmed: text },
    gate,
  );
  return readQuotes(gate, facts, title).flatMap(({ about, citation, clause, quote }) =>
    citation && (about === "updates" || about === "repeals") ? [{ relation: about, citation, clause, quote: quote.slice(0, 200), target: null }] : [],
  );
}
const resolves = (...articles: string[]) =>
  actsIn(
    `Ciudad de Buenos Aires, 01/12/2026\nCONSIDERANDO: Que corresponde.\nEL SECRETARIO DE MINERÍA RESUELVE:\n${articles.map((said, i) => `ARTÍCULO ${i + 1}°.- ${said}.`).join("\n")}`,
    "Resolución 77/2026",
    "AR",
  );
const orders = (...articles: string[]) =>
  actsIn(`关于矿山管理的通知\n${articles.map((said, i) => `${"一二三四五"[i]}、${said}`).join("\n")}`, "关于矿山管理的通知", "CN");
const known = (entries: LawEntry[], checked: Record<string, string> = {}) =>
  relate(
    entries,
    (id) => checked[id] ?? null,
    (id) => id,
  );
/** 对 old 做了什么：sure 认准了、maybe 还没核实、no 说的不是它。 */
const doneTo = (later: Later | undefined) => (later?.ended ? (later.ended.on ? "sure" : "maybe") : later?.amended.length ? "amended" : "no");

test("各机关的决议各排各的号：引文旁边写的是哪个机关，才算哪个机关的那一份；看不出来的只说还没核实", () => {
  const whose = (said: string, number = "Resolución 5/2020") =>
    [SM, SE].map((authority) =>
      doneTo(
        known([
          made("new", { number: "Resolución 77/2026", published: "2026-12-01", effective: "2026-12-02", acts: resolves(said) }),
          made("old", { authority, number }),
        ]).later.get("old"),
      ),
    );
  for (const [said, mining, energy, number] of [
    // 没写机关的，是它自己发过的。
    ["Derógase la Resolución N° 5/2020", "sure", "no"],
    ["Derógase la Resolución N° 5/2020 y sus modificatorias", "sure", "no"],
    ["Derógase la Resolución N° 5/2020 (B.O. 12/02/2020)", "sure", "no"],
    ["Deróganse las Resoluciones Nros. 4/2020 y 5/2020", "sure", "no"],
    ["Derógase la Resolución N° 5/2020 (RESOL-2020-5-APN-SM#MDP) de la SECRETARÍA DE MINERÍA", "sure", "no"],
    ["Derógase la Resolución N° 5/2020 de la SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Derógase la Resolución N° 5 de fecha 15 de enero de 2020 de la entonces SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Derógase la Resolución N° 5 del 15 de enero de 2020 del registro de la ex-SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Derógase la Resolución de la SECRETARÍA DE ENERGÍA N° 5/2020", "no", "sure"],
    ["Deróganse las Resoluciones Nros. 5/2020 y 6/2021 de la SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Deróganse las Resoluciones Nros. 4/2020, 5/2020 y 6/2021, todas de la SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Deróganse la Resolución N° 5/2020 y la Resolución N° 6/2021, ambas de la SECRETARÍA DE ENERGÍA", "no", "sure"],
    [
      "Déjanse sin efecto las resoluciones 5 del 24 de octubre de 2020 de la entonces Secretaría de Minería del ex Ministerio de Producción y Trabajo (RESOL-2020-5-APN-SM#MPYT) y 15 del 27 de abril de 2020 de la Secretaría de Energía",
      "sure",
      "no",
    ],
    // 名字接着写下去，就是另一个机关。
    ["Derógase la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA E HIDROCARBUROS", "no", "no"],
    ["Derógase la Resolución N° 5/2020, dictada por el MINISTERIO DE ECONOMÍA", "no", "no"],
    // 只有缩写、电子文号、表里没有的机关，或者只有后面那一份写了机关。
    ["Derógase la Resolución SE N° 5/2020", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 (S.E.)", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 (SECRETARÍA DE ENERGÍA)", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 (RESOL-2020-5-APN-SE#MDP)", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 del MINISTERIO DE SALUD", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 de la AFIP", "maybe", "maybe"],
    ["Deróganse la Resolución N° 5/2020 y la Resolución N° 6/2021 de la SECRETARÍA DE ENERGÍA", "maybe", "maybe"],
    // 别的年份、别的种类，是别的文件。
    ["Derógase la Resolución N° 5/2020", "no", "no", "Resolución 5/2021"],
    ["Derógase la Resolución N° 5/2020", "no", "no", "Disposición 5/2020"],
  ] as const)
    assert.deepEqual(whose(said, number), [mining, energy], `${said} | ${number ?? ""}`);
});

test("全国的和省里的各排各的号：同号的总统令、省政府令，同号的法律，分得开", () => {
  const cites = (by: Made, said: string, old: Made) =>
    doneTo(
      known([
        made("new", { number: "Decreto 90/2026", published: "2026-12-01", effective: "2026-12-02", ...by, acts: resolves(said) }),
        made("old", old),
      ]).later.get("old"),
    );
  const NATION = { authority: "阿根廷总统府" },
    // 库里的省公报，地方只记到国家。
    SANTA_CRUZ = { authority: "圣克鲁斯省政府公报局" },
    SALTA = { authority: "Secretaría de Comercio de la Provincia de Salta" };
  const decree = "Derógase el Decreto N° 749/2024";
  assert.equal(cites(NATION, decree, { ...NATION, number: "Decreto 749/2024" }), "sure");
  assert.equal(cites(SANTA_CRUZ, decree, { ...NATION, number: "Decreto 749/2024" }), "no");
  assert.equal(cites(SANTA_CRUZ, decree, { authority: "圣克鲁斯省政府", number: "Decreto 749/2024" }), "sure");
  assert.equal(cites(SANTA_CRUZ, decree, { authority: "萨尔塔省政府", place: "AR-A", number: "Decreto 749/2024" }), "no");
  assert.equal(cites(SALTA, decree, { authority: "萨尔塔省政府", place: "AR-A", number: "Decreto 749/2024" }), "sure");
  // 省公报没写是哪个厅发的决议，说不清；总统令没写年份的，也说不清。
  assert.equal(cites(SANTA_CRUZ, "Derógase la Resolución N° 5/2020", { ...SANTA_CRUZ, number: "Resolución 5/2020" }), "no");
  assert.equal(cites(NATION, "Derógase el Decreto N° 749", { ...NATION, number: "Decreto 749/2024" }), "maybe");
  // 两万号以上的法律只有全国的才排得到；小号的，各省都有。
  const law = { authority: "阿根廷国会", instrument: "法律", number: "24.196", original_title: "Ley de Inversiones Mineras" };
  assert.equal(cites(SANTA_CRUZ, "Sustitúyese el artículo 5° de la Ley N° 24.196 por el siguiente: “…”", law), "amended");
  assert.equal(cites(SANTA_CRUZ, "Derógase la Ley N° 8.229", { authority: "萨尔塔省议会", place: "AR-A", number: "Ley 8229" }), "no");
  assert.equal(cites(SALTA, "Derógase la Ley N° 8.229", { authority: "萨尔塔省议会", place: "AR-A", number: "Ley 8229" }), "sure");
});

test("中文文件按文号和名字认：文号不同的不是；光凭名字，同名的有几份就说不准", () => {
  const by = (said: string, authority = "自然资源部") =>
    made("new", { authority, place: "CN", number: "自然资规〔2026〕9号", published: "2026-12-01", effective: "2026-12-10", acts: orders(said) });
  const old = (id: string, more: Made = {}) =>
    made(id, { authority: "自然资源部", place: "CN", title: "示例矿山勘查登记管理办法", number: "自然资规〔2020〕3号", ...more });
  const cites = (said: string, ...entries: LawEntry[]) => doneTo(known([by(said), ...entries]).later.get("old"));
  assert.equal(cites("《示例矿山勘查登记管理办法》（自然资规〔2020〕3号）同时废止。", old("old")), "sure");
  assert.equal(cites("《示例矿山勘查登记管理办法》（自然资规〔2020〕4号）同时废止。", old("old")), "no");
  assert.equal(cites("《示例矿山勘查登记管理办法》同时废止。", old("old")), "sure");
  assert.equal(cites("《示例矿山勘查登记管理办法》同时废止。", old("old"), old("twin", { number: "自然资规〔2015〕8号" })), "maybe");
  // 写了文号的说得准，同名的另一份不受影响。
  const two = known([by("《示例矿山勘查登记管理办法》（自然资规〔2020〕3号）同时废止。"), old("old"), old("twin", { number: "自然资规〔2015〕8号" })]);
  assert.deepEqual([doneTo(two.later.get("old")), doneTo(two.later.get("twin"))], ["sure", "no"]);
  // 省里同名的办法，部里的文件说的不是它。
  assert.equal(cites("《示例矿山勘查登记管理办法》同时废止。", old("old", { authority: "云南省自然资源厅", number: null })), "no");
  // 比它晚公布的，不会是它废止的那一份。
  assert.equal(cites("《示例矿山勘查登记管理办法》同时废止。", old("old", { published: "2026-12-20" })), "no");
});

test("整份废止：到了那天才算；哪天起、是不是全部说不清的写没核实；只废止几条的不算；草案说了不算", () => {
  const today = "2026-12-24";
  const after = (more: Made, said = "Derógase la Resolución N° 5/2020", { checked, ...was }: Pick<Made, "status"> & { checked?: string } = {}) => {
    const old = made("old", { number: "Resolución 5/2020", days: ["2026-12-30", "2027-03-31"], basis: checked ? "register" : "basic", ...was });
    const { later } = known(
      [made("new", { number: "Resolución 77/2026", published: "2026-12-01", ...more, acts: more.draft ? [] : resolves(said) }), old],
      checked ? { old: checked } : {},
    );
    const since = later.get("old");
    const { listed, times, days } = since ? withLater(old, since, today) : old;
    return [listed.status, times.ended, days.map((day) => day.date), since?.amended ?? []];
  };
  const own = ["2026-12-30", "2027-03-31"];
  assert.deepEqual(after({ effective: "2026-12-10" }), ["repealed", "2026-12-10", [], []]);
  assert.deepEqual(after({ effective: "2027-01-01" }), ["in_force", "2027-01-01", ["2026-12-30"], []], "还没到那天，前面的日子照旧");
  assert.deepEqual(after({ status: "unknown" }), ["unknown", null, own, []], "哪天起算不知道");
  assert.deepEqual(after({ status: "in_force" }), ["repealed", "2026-12-01", [], []]);
  assert.deepEqual(after({ effective: "2026-12-10" }, "Derógase la Resolución N° 5/2020, con excepción de su artículo 3°"), ["unknown", null, own, []]);
  assert.deepEqual(after({ effective: "2026-12-10" }, "Deróganse los artículos 3° y 4° de la Resolución N° 5/2020"), [
    "in_force",
    null,
    own,
    [{ by: "new", clause: "第3条、第4条" }],
  ]);
  assert.deepEqual(after({ draft: true }), ["in_force", null, own, []]);
  // 自己已经写明废止、到期的，不改回“没核实”。
  assert.deepEqual(after({ effective: "2026-12-10" }, undefined, { status: "repealed" }), ["repealed", "2026-12-10", [], []]);
  assert.deepEqual(after({ status: "unknown" }, undefined, { status: "expired" }), ["expired", null, own, []]);
  // 底账里的逐条对过原文；新来的文件还没有人对过，到了日子先写没核实。
  assert.deepEqual(after({ effective: "2026-12-10" }, undefined, { checked: "2026-11-30" }), ["unknown", null, own, []]);
  assert.deepEqual(after({ effective: "2027-01-01" }, undefined, { checked: "2026-11-30" }), ["in_force", "2027-01-01", ["2026-12-30"], []]);
  // 核对那天以前就公布了的，核对时已经看过。
  assert.deepEqual(after({ effective: "2026-12-10" }, undefined, { checked: "2026-12-05" }), ["in_force", null, own, []]);
});

test("改了几条：先写三处，多的写“等”，不编一共几处；几份都改过的，新的在前", () => {
  const { later, near, fresh } = known(
    [
      made("first", {
        number: "Resolución 70/2025",
        published: "2025-05-01",
        acts: resolves("Sustitúyese el artículo 2° de la Resolución N° 5/2020 por el siguiente: “…”"),
      }),
      made("second", {
        number: "Resolución 77/2026",
        published: "2026-12-01",
        acts: resolves(
          "Sustitúyense los artículos 1°, 2°, 3°, 4° y 5° de la Resolución N° 5/2020 por los siguientes: “…”",
          "Derógase el artículo 9° de la Resolución N° 5/2020",
        ),
      }),
      made("old", { number: "Resolución 5/2020" }),
    ],
    { old: "2026-01-15" },
  );
  // 底账那份 2026 年 1 月才逐条对过，2025 年的改动当时就看过了。
  assert.deepEqual(later.get("old")?.amended, [{ by: "second", clause: "第1条、第2条、第3条等" }]);
  assert.deepEqual([[...near.get("old")!], [...fresh.get("old")!]], [["first", "second"], ["second"]]);
  const all = known([
    made("first", {
      number: "Resolución 70/2025",
      published: "2025-05-01",
      acts: resolves("Sustitúyese el artículo 2° de la Resolución N° 5/2020 por el siguiente: “…”"),
    }),
    made("second", {
      number: "Resolución 77/2026",
      published: "2026-12-01",
      acts: resolves("Sustitúyese el artículo 3° de la Resolución N° 5/2020 por el siguiente: “…”"),
    }),
    made("old", { number: "Resolución 5/2020" }),
  ]);
  assert.deepEqual(
    all.later.get("old")?.amended.map(({ by }) => by),
    ["second", "first"],
  );
});

test("草案和正式文件靠名字对上：阶段字样、国名不算名字；落实它的通知、太短的名字、别的省的，都不是", () => {
  const DRAFT = "关于公开征求《示例矿山安全管理办法（征求意见稿）》意见的通知";
  assert.deepEqual(ruleNames(DRAFT, true), ["示例矿山安全管理办法"]);
  assert.deepEqual(ruleNames("关于对《中华人民共和国示例矿产资源法实施条例（草案）》和《编制说明》征求意见的函", true), ["示例矿产资源法实施条例"]);
  assert.deepEqual(ruleNames("关于印发《示例矿山安全管理办法（试行）》的通知", false), ["示例矿山安全管理办法"]);
  assert.deepEqual(ruleNames("关于做好《示例矿山安全管理办法》实施工作的通知", false).includes("示例矿山安全管理办法"), false);
  assert.deepEqual(ruleNames("关于公开征求《实施细则（征求意见稿）》意见的通知", true), []);

  const CN: Made = { place: "CN", authority: "示例矿山安全监察局" };
  const draft = made("draft", { ...CN, title: DRAFT, draft: true, published: "2026-08-03", status: "consultation_closed", days: ["2027-01-01"] });
  const issued = (id: string, published: string, more: Made = {}) => made(id, { ...CN, title: "关于印发《示例矿山安全管理办法》的通知", published, ...more });
  const { later, near } = known([draft, issued("final", "2026-12-10"), issued("again", "2026-12-20"), issued("before", "2019-05-06")]);
  assert.deepEqual([later.get("draft"), [...near.get("draft")!].sort()], [{ ended: null, amended: [], final: "final" }, ["again", "before", "final"]]);
  const done = withLater(draft, later.get("draft")!, "2026-12-24");
  assert.deepEqual([done.listed.status, done.days, done.listed.next], ["final_published", [], null]);
  assert.equal(known([draft, issued("before", "2019-05-06")]).later.get("draft"), undefined, "它要改的那一份，不是它的正式文本");
  assert.equal(known([draft, issued("local", "2026-12-10", { authority: "云南省应急管理厅" })]).later.get("draft"), undefined);
  assert.equal(known([made("draft", { ...CN, title: DRAFT, draft: true, published: null }), issued("final", "2026-12-10")]).later.get("draft"), undefined);
});
