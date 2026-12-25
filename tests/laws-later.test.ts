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
  signed?: string | null;
  published?: string | null;
  since?: string;
  effective?: string | null;
  status?: LawEntry["listed"]["status"];
  basis?: LawEntry["listed"]["basis"];
  draft?: boolean;
  ended?: string | null;
  days?: string[];
  acts?: LawAct[];
};
function made(
  id: string,
  { place = "AR", signed = null, published = "2020-06-01", since, effective = null, draft = false, ended = null, days = [], acts = [], ...listed }: Made,
): LawEntry {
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
    times: { kind: draft ? "draft" : "rule", signed, published, effective, comment_until: null, expires: null, ended },
    days: days.map((date) => ({ date, kind: "file", one_project: false })),
    since: since ?? published,
    acts,
    twin: null,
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
/** 同样几份，收进来的先后怎么换，认出来的都一样。 */
function inAnyOrder(entries: LawEntry[], checked?: Record<string, string>) {
  const [first, ...others] = [...entries.map((_, at) => [...entries.slice(at), ...entries.slice(0, at)]), entries.toReversed()].map((some) => {
    const { later, near, fresh } = known(some, checked);
    return { later, near, fresh };
  });
  for (const other of others) assert.deepEqual(other, first);
  return first!;
}
/** 对 old 做了什么：sure 认准了、maybe 还没核实、no 说的不是它。 */
const doneTo = (later: Later | undefined) => (later?.ended ? (later.ended.on ? "sure" : "maybe") : later?.amended.length ? "amended" : "no");

test("各机关的决议各排各的号：引文旁边写的是哪个机关，才算哪个机关的那一份；看不出来的只说还没核实", () => {
  const whose = (acts: LawAct[], number = "Resolución 5/2020") =>
    [SM, SE].map((authority) =>
      doneTo(
        known([
          made("new", { number: "Resolución 77/2026", published: "2026-12-01", effective: "2026-12-02", acts }),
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
    ["Derógase la Resolución N° 5/2020 (Publicada en el Boletín Oficial el 12/02/2020)", "sure", "no"],
    ["Derógase la Resolución N° 5/2020 (Prórroga)", "sure", "no"],
    ["Sustitúyese el artículo 3° de la Resolución N° 5/2020 por el siguiente: “La SECRETARÍA DE ENERGÍA dictará las normas”", "amended", "no"],
    ["Sustitúyese el artículo 3° del Reglamento de la Comisión Evaluadora aprobado por la Resolución N° 5/2020 por el siguiente: “…”", "amended", "no"],
    [
      "Sustitúyense los incisos a), b), c) y d) del artículo 2°, los incisos a), b) y c) del artículo 3°, los artículos 4°, 5°, 6°, 7° y 8° y el Anexo II de la Resolución N° 5/2020 por los siguientes: “…”",
      "amended",
      "no",
    ],
    ["Derógase la Resolución N° 5/2020 de la SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Derógase la Resolución N° 5/2020 “Programa de Apoyo” de la SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Derógase la Resolución N° 5/2020, emanada de la SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Derógase la Resolución N° 5/2020, suscripta por la SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Derógase la Resolución N° 5/2020 (B.O. 12/02/2020) de la SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Derógase la Resolución N° 5 de fecha 15 de enero de 2020 de la entonces SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Derógase la Resolución N° 5 del 15 de enero de 2020 del registro de la ex-SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Derógase la Resolución de la SECRETARÍA DE ENERGÍA N° 5/2020", "no", "sure"],
    ["Deróganse las Resoluciones de la SECRETARÍA DE ENERGÍA Nros. 3/2020, 4/2020 y 5/2020", "no", "sure"],
    ["Deróganse las Resoluciones Nros. 5/2020 y 6/2021 de la SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Deróganse las Resoluciones Nros. 5/2019 de la SECRETARÍA DE MINERÍA y 5/2020 de la SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Deróganse las Resoluciones Nros. 4/2020, 5/2020 y 6/2021, todas de la SECRETARÍA DE ENERGÍA", "no", "sure"],
    ["Deróganse la Resolución N° 5/2020 y la Resolución N° 6/2021, ambas de la SECRETARÍA DE ENERGÍA", "no", "sure"],
    [
      "Deróganse las Resoluciones Nros. 4/2020 (RESOL-2020-4-APN-SE#MDP) y 5/2020 (RESOL-2020-5-APN-SE#MDP), ambas de fecha 3 de marzo de 2020 de la SECRETARÍA DE ENERGÍA",
      "no",
      "sure",
    ],
    [
      "Déjanse sin efecto las resoluciones 5 del 24 de octubre de 2020 de la entonces Secretaría de Minería del ex Ministerio de Producción y Trabajo (RESOL-2020-5-APN-SM#MPYT) y 15 del 27 de abril de 2020 de la Secretaría de Energía",
      "sure",
      "no",
    ],
    // 名字接着写下去，就是另一个机关。
    ["Derógase la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA E HIDROCARBUROS", "no", "no"],
    ["Derógase la Resolución N° 5/2020, dictada por el MINISTERIO DE ECONOMÍA", "no", "no"],
    // 只有缩写、电子文号、表里没有的机关。
    ["Derógase la Resolución SE N° 5/2020", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 (S.E.)", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 (SECRETARÍA DE ENERGÍA)", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 (RESOL-2020-5-APN-SE#MDP)", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 del MINISTERIO DE SALUD", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 de la AFIP", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 de la GENDARMERÍA NACIONAL", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 de la Sindicatura General de la Nación", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 del Secretario de Energía", "maybe", "maybe"],
    ["Deróganse las Resoluciones SE Nros. 4/2020 y 5/2020", "maybe", "maybe"],
    // 话里提到了别的机关，看不出是不是说这一份的。
    ["Deróganse la Resolución N° 5/2020 y la Resolución N° 6/2021 de la SECRETARÍA DE ENERGÍA", "maybe", "maybe"],
    ["Deróganse la Resolución N° 4/2020 de la SECRETARÍA DE ENERGÍA y la Resolución N° 5/2020", "maybe", "maybe"],
    ["Deróganse las siguientes normas de la SECRETARÍA DE ENERGÍA: Resolución N° 4/2020; Resolución N° 5/2020", "maybe", "maybe"],
    ["Deróganse, en el ámbito de la SECRETARÍA DE ENERGÍA, las Resoluciones Nros. 4/2020 y 5/2020", "maybe", "maybe"],
    ["Derógase la Resolución N° 5/2020 y sus modificatorias, dictadas por la SECRETARÍA DE ENERGÍA", "maybe", "maybe"],
    ["Sustitúyese el artículo 3° del Reglamento de la SECRETARÍA DE ENERGÍA aprobado por la Resolución N° 5/2020 por el siguiente: “…”", "no", "no"],
    // “ambas”只管最近的两份，“todas”只管同一种的。
    ["Deróganse la Resolución N° 5/2020 y las Disposiciones Nros. 6/2020 y 7/2020, ambas de la SUBSECRETARÍA DE POLÍTICA MINERA", "maybe", "maybe"],
    ["Deróganse la Resolución N° 5/2020 y las Disposiciones Nros. 6/2020, 7/2020 y 8/2020, todas de la SECRETARÍA DE ENERGÍA", "maybe", "maybe"],
    ["Deróganse la Resolución N° 5/2020 y las Resoluciones Nros. 6/2020, 7/2020 y 8/2020, todas de la SECRETARÍA DE ENERGÍA", "maybe", "maybe"],
    // 同一个号写了两处，不是同一个机关的。
    ["Deróganse la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA y la Resolución N° 5/2020 de la SECRETARÍA DE ENERGÍA", "maybe", "maybe"],
    ["Deróganse las Resoluciones Nros. 5/2020 de la SECRETARÍA DE MINERÍA y 5/2020 de la SECRETARÍA DE ENERGÍA", "maybe", "maybe"],
    ["Deróganse la Resolución N° 5/2020 y la Resolución N° 5/2020 de la SECRETARÍA DE ENERGÍA", "maybe", "maybe"],
    // 后面写的程序没读懂，引文停在了号那里。
    ["Deróganse la Resolución N° 5/2020 y la Resolución N° 6/2021, ambas dictadas por la SECRETARÍA DE ENERGÍA", "maybe", "maybe"],
    ["Deróganse las siguientes normas: a) Resolución N° 5/2020; b) Resolución N° 6/2020, ambas dictadas por la SECRETARÍA DE ENERGÍA", "maybe", "maybe"],
    ["Deróganse las siguientes normas: a) Resolución N° 5/2020; b) Resoluciones de la SECRETARÍA DE ENERGÍA Nros. 6/2020 y 7/2020", "maybe", "maybe"],
    ["DERÓGANSE LA RESOLUCIÓN N° 5/2020 Y LA RESOLUCIÓN N° 6/2021 DE LA SECRETARÍA DE ENERGÍA", "maybe", "maybe"],
    ["SUSTITÚYESE EL ARTÍCULO 3° DE LA RESOLUCIÓN N° 5/2020 DE LA SECRETARÍA DE ENERGÍA POR EL SIGUIENTE: “…”", "no", "no"],
    // 引文太长，截掉的那一段里可能写着。
    [
      "Deróganse las siguientes normas de la ex ADMINISTRACIÓN FEDERAL DE INGRESOS PÚBLICOS: a) Resolución N° 3 de fecha 3 de marzo de 2020; b) Resolución N° 4 de fecha 3 de marzo de 2020; c) Resolución N° 5 de fecha 3 de marzo de 2020",
      "maybe",
      "maybe",
    ],
    [
      `Deróganse las Resoluciones Nros. ${[5, 6, 7, 8, 9, 10].map((n) => `${n} de fecha 3 de marzo de 2020`).join(", ")} y 11 de fecha 3 de marzo de 2020 de la SECRETARÍA DE ENERGÍA`,
      "maybe",
      "maybe",
    ],
    [
      "Deróganse las Resoluciones de la SECRETARÍA DE ENERGÍA del MINISTERIO DE ECONOMÍA Nros. 4 del 3 de marzo de 2020 (RESOL-2020-4-APN-SX#MX) y 5 del 3 de marzo de 2020 (RESOL-2020-5-APN-SX#MX) de la entonces Secretaría de Minería del ex Ministerio de Producción y Trabajo",
      "maybe",
      "maybe",
    ],
    [
      "Deróganse las siguientes normas: a) Resoluciones de la ex ADMINISTRACIÓN FEDERAL DE INGRESOS PÚBLICOS Nros. 3 de fecha 3 de marzo de 2020, 4 de fecha 3 de marzo de 2020 y 5 de fecha 3 de marzo de 2020; b) Resoluciones Nros. 8/2020, 9/2020 y 10/2020, todas de la SECRETARÍA DE ENERGÍA",
      "maybe",
      "maybe",
    ],
    // 别的年份、别的种类，是别的文件。
    ["Derógase la Resolución N° 5/2020", "no", "no", "Resolución 5/2021"],
    ["Derógase la Resolución N° 5/2020", "no", "no", "Disposición 5/2020"],
  ] as const)
    assert.deepEqual(whose(resolves(said), number), [mining, energy], `${said} | ${number ?? ""}`);
  // 同一份文件里，一条写了是谁的，另一条只写文号，说的是同一份；写着“本机关”的不是。
  const whole = "Derógase la Resolución N° 5/2020",
    part = "Derógase el artículo 4° de la Resolución N° 5/2020",
    named = "Sustitúyese el artículo 2° de la Resolución N° 5/2020 de la SECRETARÍA DE ENERGÍA por el siguiente: “…”",
    own = "Sustitúyese el artículo 2° de la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA por el siguiente: “…”";
  for (const [articles, mining, energy] of [
    [[named, part], "no", "amended"],
    [[part, named], "no", "amended"],
    [[named, whole], "no", "sure"],
    [[own, whole], "sure", "no"],
    [[named, "Derógase la citada Resolución N° 5/2020"], "no", "sure"],
    [["Derógase la citada Resolución N° 5/2020"], "maybe", "maybe"],
  ] as const)
    assert.deepEqual(whose(resolves(...articles)), [mining, energy], articles.join(" // "));
  const ours = resolves(part).map((act) => ({ ...act, quote: `${act.quote} de esta SECRETARÍA` }));
  assert.deepEqual(whose([...resolves(named), ...ours]), ["amended", "amended"]);
  // 新文件自己的页面上，说不准的那几份也不给链接。
  const acts = resolves("Deróganse las siguientes normas: a) Resolución N° 5/2020; b) Resolución N° 6/2020, ambas dictadas por la SECRETARÍA DE ENERGÍA");
  const { cited } = known([made("new", { number: "Resolución 77/2026", published: "2026-12-01", acts }), made("old", { number: "Resolución 5/2020" })]);
  assert.deepEqual([acts.length, ...acts.map((act) => cited("new", act))], [2, undefined, undefined]);
});

test("机关写在一句话的哪个位置都一样：真是它的不漏掉，不是它的不安上去", () => {
  const written = [(n: number) => `${n}/2020`, (n: number) => `${n} de fecha 3 de marzo de 2020`, (n: number) => `${n}/2020 (B.O. 12/03/2020)`],
    coded = (n: number) => `${n} (RESOL-2020-${n}-APN-SX#MX)`;
  const sentences = (whose: string, a: string, b: string) => [
    `Deróganse las Resoluciones Nros. ${a} y ${b} de la ${whose}`,
    `Deróganse las Resoluciones Nros. ${a} y ${b}, ambas de fecha 3 de marzo de 2020 de la ${whose}`,
    `Deróganse las Resoluciones de la ${whose} Nros. ${a} y ${b}`,
    `Deróganse la Resolución N° ${a} y la Resolución N° ${b}, ambas de la ${whose}`,
    `Deróganse las siguientes normas de la ${whose}: a) Resolución N° ${a}; b) Resolución N° ${b}`,
    `Deróganse, en el ámbito de la ${whose}, la Resolución N° ${a} y la Resolución N° ${b}`,
  ];
  for (const [whose, authority] of [
    ["SECRETARÍA DE ENERGÍA del MINISTERIO DE ECONOMÍA", SE],
    ["ex SECRETARÍA DE MINERÍA", SM],
    ["SECRETARÍA DE AMBIENTE Y DESARROLLO SUSTENTABLE", null],
  ] as const)
    for (const said of [...written, coded].flatMap((number) => sentences(whose, number(5), number(6)))) {
      const pages = [5, 6].flatMap((n) => [SM, SE].map((one) => made(`${one}${n}`, { authority: one, number: `Resolución ${n}/2020` })));
      const { later } = known([
        made("new", { number: "Resolución 77/2026", published: "2026-12-01", effective: "2026-12-02", acts: resolves(said) }),
        ...pages,
      ]);
      for (const { listed } of pages) assert.notEqual(doneTo(later.get(listed.id)), listed.authority === authority ? "no" : "sure", `${said} | ${listed.id}`);
    }
});

test("机关名没有中文、整串还是西语的：管着它的部不算发布机关；几个机关一起发的，没写机关的号说不准是谁的", () => {
  const cites = (authority: string, said: string, old: string) =>
    doneTo(
      known([
        made("new", { authority, number: "Resolución 77/2026", published: "2026-12-01", effective: "2026-12-02", acts: resolves(said) }),
        made("old", { authority: old, number: "Resolución 5/2020" }),
      ]).later.get("old"),
    );
  const ME = "阿根廷经济部",
    OWN = "Derógase la Resolución N° 5/2020";
  // 公报的抬头先印上级，中间什么也不写。
  for (const under of [
    "MINISTERIO DE ECONOMÍA SECRETARÍA DE COMERCIO",
    "MINISTERIO DE ECONOMÍA SECRETARÍA DE MINERÍA DIRECCIÓN NACIONAL DE EJEMPLO MINERO",
    "SECRETARÍA DE COMERCIO DEL MINISTERIO DE ECONOMÍA",
    "Secretaría de Comercio (Ministerio de Economía)",
  ]) {
    assert.deepEqual([cites(under, OWN, ME), cites(under, OWN, SM), cites(ME, OWN, under)], ["no", "no", "no"], under);
    assert.equal(cites(under, `${OWN} del MINISTERIO DE ECONOMÍA`, ME), "sure", under);
    assert.equal(cites(under, OWN, under), "sure", `${under}：它自己发过的`);
  }
  for (const one of [SM, SE]) {
    assert.equal(cites("阿根廷能源秘书处、矿业秘书处", OWN, one), "maybe");
    assert.equal(cites("SECRETARÍA DE MINERÍA Y SECRETARÍA DE ENERGÍA", OWN, one), "maybe");
    assert.equal(cites("阿根廷能源秘书处、矿业秘书处", `${OWN} de la SECRETARÍA DE MINERÍA`, one), one === SM ? "sure" : "no");
  }
});

test("联合决议要几个机关都对得上才算准；税务局的“一般决议”和普通决议各排各的号", () => {
  const cites = (said: string, old: Made, by: Made = { authority: SM, number: "Resolución 77/2026" }) =>
    doneTo(known([made("new", { published: "2026-12-01", effective: "2026-12-02", ...by, acts: resolves(said) }), made("old", old)]).later.get("old"));
  const joint: Made = { authority: "阿根廷能源秘书处、矿业秘书处", number: "Resolución Conjunta 5/2020" };
  for (const [said, done] of [
    ["Derógase la Resolución Conjunta N° 5/2020 de la SECRETARÍA DE ENERGÍA y la SECRETARÍA DE MINERÍA", "sure"],
    ["Derógase la Resolución Conjunta N° 5/2020 de la SECRETARÍA DE MINERÍA y de la SECRETARÍA DE ENERGÍA, ambas del MINISTERIO DE ECONOMÍA", "sure"],
    ["Derógase la Resolución Conjunta N° 5/2020 de la ex SECRETARÍA DE MINERÍA y de la entonces SECRETARÍA DE ENERGÍA", "sure"],
    // 只对上一个，或者没写是谁的：不当成事实，也不说它有效。
    ["Derógase la Resolución Conjunta N° 5/2020 de la SECRETARÍA DE ENERGÍA", "maybe"],
    ["Derógase la Resolución Conjunta N° 5/2020", "maybe"],
    [
      "Deróganse la Resolución Conjunta N° 5/2020 de la SECRETARÍA DE ENERGÍA y la SECRETARÍA DE HACIENDA, y la Resolución N° 6/2021 de la SECRETARÍA DE MINERÍA",
      "maybe",
    ],
    ["Derógase la Resolución Conjunta N° 5/2020 de la SECRETARÍA DE HACIENDA y la SECRETARÍA DE TRANSPORTE", "no"],
    ["Derógase la Resolución N° 5/2020 de la SECRETARÍA DE ENERGÍA", "no"],
  ] as const)
    assert.equal(cites(said, joint), done, said);
  assert.equal(cites("Derógase la Resolución Conjunta N° 5/2020", joint, { ...joint, number: "Resolución Conjunta 9/2026" }), "sure", "同样两个机关自己发过的");
  // 有一个机关没有中文名，整串还是西语：认得出的那个对上了，也不能当它还有效。
  for (const authority of ["SECRETARÍA DE MINERÍA Y MINISTERIO DE SALUD", "MINISTERIO DE SALUD Y SECRETARÍA DE MINERÍA"])
    for (const [said, done] of [
      ["Derógase la Resolución Conjunta N° 5/2020 de la SECRETARÍA DE MINERÍA y del MINISTERIO DE SALUD", "maybe"],
      ["Derógase la Resolución Conjunta N° 5/2020 del MINISTERIO DE SALUD y de la SECRETARÍA DE MINERÍA", "maybe"],
      ["Derógase la Resolución Conjunta N° 5/2020", "maybe"],
      ["Derógase la Resolución Conjunta N° 5/2020 de la SECRETARÍA DE ENERGÍA y la SECRETARÍA DE FINANZAS", "no"],
    ] as const)
      assert.equal(cites(said, { ...joint, authority }), done, `${authority} | ${said}`);

  const ARCA: Made = { authority: "阿根廷税务和海关局（ARCA）", number: "Resolución General 5900/2026" };
  const general = (said: string, number: string) => cites(said, { ...ARCA, number }, ARCA);
  assert.equal(general("Derógase la Resolución General N° 5/2020", "Resolución General 5/2020"), "sure");
  assert.equal(general("Derógase la Resolución N° 5/2020", "Resolución General 5/2020"), "maybe");
  assert.equal(general("Derógase la Resolución General N° 5/2020", "Resolución 5/2020"), "maybe");
});

test("同一份文件两处各收了一遍：不会自己废止自己，被它改过的那份只列它一次", () => {
  // 新办法废止同名的旧办法，没写旧办法的文号。
  const METHOD: Made = { place: "CN", authority: "示例矿山安全监察局", title: "关于印发《示例矿山安全管理办法》的通知" };
  const acts = orders("原示例局2010年公布的《示例矿山安全管理办法》同时废止。");
  const issued = (id: string, more: Made = {}) =>
    made(id, { ...METHOD, number: "矿安〔2026〕9号", published: "2026-06-01", effective: "2026-06-10", acts, ...more });
  // 另一个网站晚几天才登，标题写法不一样，没写文号。
  const again = issued("again", { title: "示例矿山安全管理办法", number: null, published: "2026-06-04" });
  const former = (id: string, more: Made = {}) => made(id, { ...METHOD, published: "2010-05-01", ...more });
  assert.equal(inAnyOrder([issued("new"), again]).later.size, 0);
  const { later, near } = inAnyOrder([issued("new"), again, former("old"), former("mirror", { title: "示例矿山安全管理办法", published: "2010-05-20" })]);
  assert.deepEqual([...later.keys()].sort(), ["mirror", "old"]);
  for (const id of ["old", "mirror"]) assert.deepEqual(later.get(id)!.ended, { by: "new", on: "2026-06-10" }, "旧办法收了两遍，还是一份，说得准");
  assert.deepEqual([[...near.get("old")!], [...near.get("again")!]], [["new"], ["old"]]);
  // 文号一样的，隔多久才登都是同一份；没有年份的部令，名字也要一样。
  for (const [number, printed] of [
    ["矿安〔2026〕9号", "矿安[2026]9号"],
    ["应急管理部令第22号", "中华人民共和国应急管理部令第22号"],
  ] as const) {
    const late = [issued("new", { number }), issued("late", { number: printed, published: "2026-10-15" })];
    assert.equal(inAnyOrder(late).later.size, 0, number);
    assert.deepEqual(inAnyOrder([...late, former("old")]).later.get("old")!.ended, { by: "new", on: "2026-06-10" }, number);
  }
  // 同名、没写文号，一年里公布的，分不清是更早的一份还是它自己又收了一遍；文号不同的，就是另一份。
  const earlier = (more: Made) => doneTo(inAnyOrder([issued("new"), former("old", more)]).later.get("old"));
  assert.equal(earlier({ published: null }), "maybe");
  assert.equal(earlier({ published: "2026-04-20" }), "maybe");
  assert.equal(earlier({ published: "2026-04-20", number: "矿安〔2026〕8号" }), "sure");
  assert.equal(earlier({ published: "2025-04-20" }), "sure");

  const amending = (id: string, more: Made = {}) =>
    made(id, {
      number: "Decreto 90/2026",
      authority: "阿根廷总统府",
      published: "2026-12-01",
      acts: resolves("Sustitúyese el artículo 3° del Decreto N° 749/2024 por el siguiente: “…”"),
      ...more,
    });
  const decree = made("decree", { number: "Decreto 749/2024", authority: "阿根廷总统府", published: "2024-08-23" });
  const twice = inAnyOrder([amending("one"), amending("two", { authority: "阿根廷国家公报局", published: "2026-12-03" }), decree], {
    decree: "2026-11-01",
  });
  assert.deepEqual(twice.later.get("decree")!.amended, [{ by: "one", clause: "第3条" }]);
  assert.deepEqual([...twice.fresh.get("decree")!], ["one"]);
  // 两份不同的决议，公报上的标题都只写着机关名，同一天登的，不是一份。
  const heading: Made = { title: "MINISTERIO DE ECONOMÍA", published: "2026-12-01" };
  const both = inAnyOrder([amending("one", { ...heading, number: null }), amending("two", { ...heading, number: null }), decree]);
  assert.deepEqual(
    both.later.get("decree")!.amended.map(({ by }) => by),
    ["one", "two"],
  );

  // 底账核对时官网那份已经在了；后来别处又转载一遍，不再标“正在核对”。
  const register = former("register"),
    checked = { register: "2026-08-01" };
  const official = issued("official", { since: "2026-06-02" }),
    reprint = issued("reprint", { number: null, published: "2026-06-20", since: "2026-09-01" });
  assert.deepEqual([...inAnyOrder([register, reprint], checked).fresh], [["register", new Set(["reprint"])]]);
  assert.deepEqual([...inAnyOrder([register, official, reprint], checked).fresh], []);
  // 新办法底账里也收了；文号一样的，核对以后别处又收一遍，也不算新来的。
  const [kept, again_] = [issued("kept", { acts: [] }), issued("again", { published: "2026-10-15", since: "2026-10-16" })];
  assert.deepEqual([...inAnyOrder([register, kept, again_], { ...checked, kept: "2026-08-01" }).fresh], []);
  assert.deepEqual([...inAnyOrder([register, again_], checked).fresh], [["register", new Set(["again"])]]);
  // 转载的那份没印文号，也一样。
  const bare = issued("bare", { number: null, published: "2026-06-20", since: "2026-09-01" });
  assert.deepEqual([...inAnyOrder([register, kept, bare], { ...checked, kept: "2026-08-01" }).fresh], []);
});

test("核对以后新来的，同名也未必是底账收过的那份：重新印发、又一份废止公告都算新来的，别处转载的不算", () => {
  const CN: Made = { place: "CN", authority: "自然资源部" };
  const freshOn = (title: string, said: string, target: "one" | "old") => {
    const one = made("one", { ...CN, title, number: "自然资源部公告2026年第8号", published: "2026-11-20" }),
      old = made("old", { ...CN, title: "示例矿山检查办法", number: "自然资规〔2020〕3号" }),
      // 库里的这一份没印文号。
      later = made("later", { ...CN, title, published: "2026-12-10", effective: "2026-12-15", acts: orders(said) });
    const { fresh, later: found } = inAnyOrder([one, old, later], { one: "2026-12-01", old: "2026-12-01" });
    return [...(fresh.get(target) ?? [])].length === 1 && found.get(target)?.ended?.by === "later";
  };
  const CHECKS = "《示例矿山检查办法》（自然资规〔2020〕3号）同时废止。";
  assert.equal(freshOn("关于印发《示例矿山安全管理办法》的通知", "《示例矿山安全管理办法》（自然资源部公告2026年第8号）同时废止。", "one"), true);
  assert.equal(freshOn("关于废止部分规范性文件的公告", CHECKS, "old"), true);
  assert.equal(freshOn("自然资源部公告", CHECKS, "old"), true);
  for (const title of ["关于印发《示例矿山安全管理办法》的通知", "关于进一步完善示例矿山收费工作的通知"])
    assert.equal(freshOn(title, CHECKS, "old"), false, title);
});

test("长得像的不是同一份：废止、修改算在真正写了它的那一份头上，收进来的先后不影响", () => {
  const METHOD = "关于印发《示例矿山安全管理办法》的通知",
    PLAIN = "关于废止部分规范性文件的公告";
  const repeals = orders("《示例矿山检查办法》（矿安〔2020〕3号）同时废止。"),
    derogates = resolves("Derógase la Resolución N° 12/2019 de la SECRETARÍA DE MINERÍA");
  const inChina = (more: Made): Made => ({ place: "CN", authority: "示例矿山安全监察局", ...more });
  const ARCA = "阿根廷税务和海关局（ARCA）";
  for (const [why, like, real] of [
    [
      "两个部门同名的公告",
      inChina({ title: `自然资源部${PLAIN}`, authority: "自然资源部" }),
      inChina({ title: `示例矿山安全监察局${PLAIN}`, number: "示例矿山安全监察局公告2026年第9号" }),
    ],
    ["都没写文号", inChina({ title: PLAIN, authority: "自然资源部" }), inChina({ title: PLAIN })],
    ["办法和它的实施细则", inChina({ title: METHOD, number: "矿安〔2026〕8号" }), inChina({ title: "关于印发《示例矿山安全管理办法》实施细则的通知" })],
    ["办法和它的配套表格", inChina({ title: METHOD, number: "矿安〔2026〕8号" }), inChina({ title: "关于印发《示例矿山安全管理办法》配套表格的通知" })],
    ["又印发了一份同名的", inChina({ title: METHOD, number: "矿安〔2026〕8号" }), inChina({ title: METHOD, number: "矿安〔2026〕10号" })],
    [
      "省公报没写是哪个厅的",
      { authority: "圣克鲁斯省政府", number: "Disposición 84/2026" },
      { authority: "圣克鲁斯省矿业秘书处", number: "Disposición 84/2026" },
    ],
    [
      "只有一个机关一样的联合决议",
      { authority: "阿根廷能源秘书处、金融秘书处", number: "Resolución Conjunta 1/2026" },
      { authority: "阿根廷能源秘书处、矿业秘书处", number: "Resolución Conjunta 1/2026" },
    ],
    ["一般决议和普通决议", { authority: ARCA, number: "Resolución General 5/2026" }, { authority: ARCA, number: "Resolución 5/2026" }],
  ] as [string, Made, Made][]) {
    const chinese = real.place === "CN",
      old: Made = chinese
        ? inChina({ title: "示例矿山检查办法", number: "矿安〔2020〕3号" })
        : { number: "Resolución 12/2019", authority: real.authority?.startsWith("圣克鲁斯省") ? real.authority : SM };
    const found = inAnyOrder([
      made("like", { published: "2026-12-01", effective: "2026-12-01", ...like }),
      made("real", { published: "2026-12-15", effective: "2026-12-16", ...real, acts: chinese ? repeals : derogates }),
      made("old", { published: "2019-05-01", ...old }),
    ]);
    assert.deepEqual([...found.later], [["old", { ended: { by: "real", on: "2026-12-16" }, amended: [], final: null }]], why);
    assert.deepEqual([...found.near.keys()].sort(), ["old", "real"], why);
  }
  // 三份同名：一份没写文号，另外两份文号不同，后一份废止前一份。
  const three = inAnyOrder([
    made("unnumbered", { ...inChina({ title: METHOD }), published: "2026-12-01" }),
    made("former", { ...inChina({ title: METHOD, number: "矿安〔2026〕9号" }), published: "2026-11-20" }),
    made("latter", {
      ...inChina({ title: METHOD, number: "矿安〔2026〕10号" }),
      published: "2026-12-18",
      effective: "2026-12-18",
      acts: orders("《示例矿山安全管理办法》（矿安〔2026〕9号）同时废止。"),
    }),
  ]);
  assert.deepEqual([...three.later], [["former", { ended: { by: "latter", on: "2026-12-18" }, amended: [], final: null }]]);
  // 没写文号的那份夹在两份中间，像哪一份都行：并到先公布的那一份上，哪一份先收到的都一样。
  const NOTICE = "关于修改部分规范性文件的通知",
    old = made("old", inChina({ title: "示例矿山检查办法", number: "矿安〔2020〕3号" }));
  const amends = (id: string, published: string, since: string, number: string | null, clause: string) =>
    made(id, { ...inChina({ title: NOTICE, number }), published, since, acts: orders(`将《示例矿山检查办法》（矿安〔2020〕3号）${clause}修改为：“……”`) });
  for (const since of ["2026-12-02", "2026-12-20"]) {
    const { later } = inAnyOrder([
      amends("eight", "2026-12-01", "2026-12-05", "矿安〔2026〕8号", "第二条"),
      amends("unnumbered", "2026-12-10", since, null, "第二条"),
      amends("ten", "2026-12-15", "2026-12-16", "矿安〔2026〕10号", "第九条"),
      old,
    ]);
    assert.deepEqual(
      later.get("old")!.amended.map(({ clause }) => clause),
      ["第九条", "第二条"],
      since,
    );
  }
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
  // 省公报常只印“DECRETO N° 749”，号是签署那年的。读不出哪天签的，看哪年公布：头三个月登的，也可能是头一年签的，说不准。
  for (const [published, signed, done] of [
    ["2025-01-10", "2024-12-27", "sure"],
    ["2024-01-10", "2023-12-27", "no"],
    ["2024-08-23", null, "sure"],
    ["2024-03-10", null, "maybe"],
    ["2025-01-10", null, "maybe"],
    ["2025-08-23", null, "no"],
    ["2026-01-10", null, "no"],
    ["2023-08-23", null, "no"],
    [null, null, "maybe"],
  ] as const)
    assert.equal(cites(SANTA_CRUZ, decree, { ...SANTA_CRUZ, number: "DECRETO N° 749", published, signed }), done, `${published} 公布，${signed} 签`);
  // 省里的文号，年份隔着别的字，号前面有 0，中间印着机关的缩写，都认得出；年初才登的，照文号的年份算，不照公布的年份。
  const JUJUY = { authority: "胡胡伊省矿业和油气秘书处" };
  for (const old of [
    { number: "5-E/2025", original_title: "Resolución Nº 5-E-JUJ-SMH#MM/2025" },
    { number: "RESOLUCION Nº 5-E-JUJ-SMH#MM/2025" },
    { title: "RESOLUCIÓN N° 005/JEMAP/2025" },
    { title: "RESOLUCIÓN M.E.yM.-N° 0005/2025" },
  ])
    for (const [year, done] of [
      ["2025", "sure"],
      ["2026", "no"],
      ["2019", "no"],
    ])
      assert.equal(
        cites({ ...JUJUY, number: "Resolución 90/2026" }, `Derógase la Resolución N° 5/${year}`, { ...JUJUY, ...old, published: "2026-01-08" }),
        done,
        `${year} | ${old.number ?? old.title}`,
      );
  for (const [said, printed] of [
    ["924/2025", "DECRETO N° 0924/2025"],
    ["0924/2025", "Decreto 924/2025"],
  ])
    assert.equal(cites(SANTA_CRUZ, `Derógase el Decreto N° ${said}`, { ...SANTA_CRUZ, title: printed }), "sure", `${said} | ${printed}`);
  // 两万号以上的法律只有全国的才排得到；小号的，各省都有。
  const law = { authority: "阿根廷国会", instrument: "法律", number: "24.196", original_title: "Ley de Inversiones Mineras" };
  assert.equal(cites(SANTA_CRUZ, "Sustitúyese el artículo 5° de la Ley N° 24.196 por el siguiente: “…”", law), "amended");
  assert.equal(cites(SANTA_CRUZ, "Derógase la Ley N° 8.229", { authority: "萨尔塔省议会", place: "AR-A", number: "Ley 8229" }), "no");
  assert.equal(cites(SALTA, "Derógase la Ley N° 8.229", { authority: "萨尔塔省议会", place: "AR-A", number: "Ley 8229" }), "sure");
  assert.equal(
    cites(SALTA, "Derógase la Ley N° 8.229", { authority: "萨尔塔省议会", place: "AR-A", number: "Ley 8229", published: "2026-12-20" }),
    "sure",
    "法律的号不重复，网站上写的日子晚一点也是它",
  );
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

  // “部令第4号”各部都有：写了名字的看名字，没写的看是不是它自己那个部的。
  const order = { number: "应急管理部令第4号", authority: "应急管理部", title: "示例重大隐患判定标准" };
  assert.equal(cites("《示例矿山勘查登记管理办法》（部令第4号）同时废止。", old("old", order)), "no");
  assert.equal(cites("《示例矿山勘查登记管理办法》（部令第4号）同时废止。", old("old", { number: "自然资源部令第4号" })), "sure");
  assert.equal(cites("《示例重大隐患判定标准》（部令第4号）同时废止。", old("old", order)), "sure");
  // “关于……的通知”各部门都发，光有名字、机关又对不上的，说不准；引文自己写明是哪个部门的，按它写的算。
  const notice = (more: Made = {}) => old("old", { title: "应急管理部关于加强示例矿山管理的通知", number: null, authority: "应急管理部", ...more });
  assert.equal(cites("《关于加强示例矿山管理的通知》同时废止。", notice()), "maybe");
  assert.equal(cites("《应急管理部关于加强示例矿山管理的通知》同时废止。", notice()), "sure");
  assert.equal(cites("《关于加强示例矿山管理的通知》同时废止。", notice({ title: "自然资源部关于加强示例矿山管理的通知" })), "sure");
  // 公布废止它、修改它的那一份，不是它；书名号里还有书名号的也一样。
  for (const title of [
    "自然资源部关于公布废止《关于加强示例矿山管理的通知》的公告",
    "自然资源部关于废止《关于印发〈关于加强示例矿山管理的通知〉的通知》的公告",
    "自然资源部关于发布修改《关于加强示例矿山管理的通知》的决定",
  ])
    assert.equal(cites("《关于加强示例矿山管理的通知》同时废止。", notice({ title, authority: "自然资源部" })), "no", title);
  // 两份都登在中国政府网上，或者都没写明是谁发的，不等于是同一个机关发的。
  for (const [one, other] of [
    ["自然资源部、中国政府网", "应急管理部、中国政府网"],
    ["原文页面没有写明", "原文页面没有写明"],
  ]) {
    const untitled = notice({ title: "关于加强示例矿山管理的通知", authority: other! });
    assert.equal(doneTo(known([by("《关于加强示例矿山管理的通知》同时废止。", one!), untitled]).later.get("old")), "maybe", other!);
  }
  // 登它的网站不是发它的机关，标题“关于”前面写着的才是。
  assert.equal(
    cites("《关于加强示例矿山管理的通知》同时废止。", notice({ title: "自然资源部关于加强示例矿山管理的通知", authority: "示例地质调查局" })),
    "sure",
  );
});

test("整份废止：到了那天才算；哪天起、是不是全部说不清的写没核实；只废止几条的不算；草案说了不算", () => {
  const today = "2026-12-24";
  const after = (more: Made, said = "Derógase la Resolución N° 5/2020", { checked, ...was }: Pick<Made, "status" | "ended"> & { checked?: string } = {}) => {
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
  // 核对那天以前就公布了的，核对时已经看过；同一天的分不出先后，当成没看过。
  assert.deepEqual(after({ effective: "2026-12-10" }, undefined, { checked: "2026-12-05" }), ["in_force", null, own, []]);
  assert.deepEqual(after({ effective: "2026-12-10" }, undefined, { checked: "2026-12-01" }), ["unknown", null, own, []]);
  // 底账自己写明了哪天起废止：新来的说不准、或者没更早的，照底账，只标正在核对。
  const planned = { checked: "2026-11-30", ended: "2027-02-01" };
  assert.deepEqual(after({ effective: "2026-12-10" }, "Derógase la Resolución SM N° 5/2020", planned), ["in_force", "2027-02-01", own, []]);
  assert.deepEqual(after({ effective: "2027-03-01" }, undefined, planned), ["in_force", "2027-02-01", own, []]);
  assert.deepEqual(after({ effective: "2027-01-01" }, undefined, planned), ["in_force", "2027-01-01", ["2026-12-30"], []]);
  assert.deepEqual(
    [
      ...known(
        [
          made("new", { published: "2026-12-01", acts: resolves("Derógase la Resolución SM N° 5/2020") }),
          made("old", { number: "Resolución 5/2020", ended: "2027-02-01" }),
        ],
        { old: "2026-11-30" },
      ).fresh.get("old")!,
    ],
    ["new"],
  );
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
  // 印发的是它的细则、修改单，或者公布废止它，都不是那份规定；印发几份的，每一份都是。
  for (const title of [
    "关于印发《示例矿山安全管理办法》实施细则的通知",
    "关于发布《示例矿山安全管理办法》第1号修改单的公告",
    "关于印发《示例矿山安全管理办法》有关配套表格的通知",
    "关于公布废止《示例矿山安全管理办法》等文件的公告",
    "关于废止印发《示例矿山安全管理办法》的通知的公告",
    "关于废止修订印发《示例矿山安全管理办法》的通知的公告",
    "关于修改印发《示例矿山安全管理办法》的通知的决定",
    "关于印发《示例矿山安全管理办法》的通知的补充通知",
    "关于废止《关于印发〈示例矿山安全管理办法〉的通知》的公告",
    "关于发布修改《示例矿山安全管理办法》的决定",
  ])
    assert.equal(ruleNames(title, false).includes("示例矿山安全管理办法"), false, title);
  for (const title of [
    "关于印发《示例矿山安全管理办法》（矿安〔2026〕9号）的通知",
    "关于发布《示例矿山安全管理办法》行业标准的公告",
    "关于印发《示例矿山安全管理办法》《示例矿山检查办法》两个规范性文件的通知",
    "关于修订印发《示例矿山检查办法》和《示例矿山安全管理办法》的通知",
    "关于修订印发《示例矿山安全管理办法》等2个文件的通知",
    "关于修订印发《示例矿山安全管理办法》的通知（矿安〔2026〕9号）",
    "关于修订发布《示例矿山安全管理办法》的公告（2026年第9号）",
    "关于修改公布《示例矿山安全管理办法》的命令",
    "示例矿山安全监察局印发《示例矿山安全管理办法》",
  ])
    assert.equal(ruleNames(title, false).includes("示例矿山安全管理办法"), true, title);
  assert.deepEqual(ruleNames("关于公开征求对《示例矿山安全规定》修改意见的函", true), ["示例矿山安全规定"]);
  // 标题里提到别的规定，要出的不是那一份。
  for (const [title, own] of [
    ["《中华人民共和国示例矿山安全法》实施条例（征求意见稿）", "示例矿山安全法实施条例"],
    ["关于修改《示例矿山安全规定（试行）》的决定（征求意见稿）", "关于修改示例矿山安全规定的决定"],
    ["关于贯彻落实《示例矿产资源法》的实施意见（征求意见稿）", "关于贯彻落实示例矿产资源法的实施意见"],
    ["关于公开征求《示例矿山安全规定》实施情况意见的通知", "关于公开征求示例矿山安全规定实施情况意见的通知"],
    ["示例监察局关于加强示例班组建设的指导意见（征求意见稿）", "关于加强示例班组建设的指导意见"],
  ])
    assert.deepEqual(ruleNames(title!, true), [own]);

  const CN: Made = { place: "CN", authority: "示例矿山安全监察局" };
  const draft = made("draft", { ...CN, title: DRAFT, draft: true, published: "2026-08-03", status: "consultation_closed", days: ["2027-01-01"] });
  const issued = (id: string, published: string, more: Made = {}) => made(id, { ...CN, title: "关于印发《示例矿山安全管理办法》的通知", published, ...more });
  const { later, near } = known([draft, issued("final", "2026-10-10"), issued("again", "2026-12-20"), issued("before", "2019-05-06")]);
  assert.deepEqual([later.get("draft"), [...near.get("draft")!].sort()], [{ ended: null, amended: [], final: "final" }, ["again", "before", "final"]]);
  const done = withLater(draft, later.get("draft")!, "2026-12-24");
  assert.deepEqual([done.listed.status, done.days, done.listed.next], ["final_published", [], null]);
  assert.equal(known([draft, issued("before", "2019-05-06")]).later.get("draft"), undefined, "它要改的那一份，不是它的正式文本");
  assert.equal(known([draft, issued("local", "2026-12-10", { authority: "云南省应急管理厅" })]).later.get("draft"), undefined);
  assert.equal(known([made("draft", { ...CN, title: DRAFT, draft: true, published: null }), issued("final", "2026-12-10")]).later.get("draft"), undefined);

  const outOf = (title: string, ...entries: LawEntry[]) =>
    known([made("draft", { ...CN, title, draft: true, published: "2026-08-03" }), ...entries]).later.get("draft")?.final;
  // 说到的那部法律后来公布了，不等于它的实施条例也公布了。
  const named = (id: string, title: string, published: string) => made(id, { ...CN, title, published });
  assert.equal(outOf("《示例矿山安全法》实施条例（征求意见稿）", named("law", "示例矿山安全法", "2026-12-10")), undefined);
  assert.equal(
    outOf("关于加强示例班组建设的指导意见（征求意见稿）", named("final", "示例矿山安全监察局关于加强示例班组建设的指导意见", "2026-12-10")),
    "final",
  );
  // “关于修改部分规章的决定”各部门都有，要同一个机关的才是；有名字的规定，常由下面的局征求意见、上级的部公布。
  const PLAIN = "关于修改部分规章的决定",
    asked = `自然资源部${PLAIN}（征求意见稿）`;
  assert.equal(outOf(asked, named("other", `应急管理部${PLAIN}`, "2026-12-10")), undefined);
  assert.equal(outOf(asked, named("other", `应急管理部${PLAIN}`, "2026-12-10"), named("final", `自然资源部${PLAIN}`, "2026-12-11")), "final");
  assert.equal(outOf(DRAFT, made("final", { place: "CN", authority: "应急管理部", title: "示例矿山安全管理办法", published: "2026-12-10" })), "final");
  assert.equal(outOf(DRAFT, named("ends", "关于公布废止《示例矿山安全管理办法》等文件的公告", "2026-12-10")), undefined);
  // 两份一起征求意见的，都公布了才算。
  const TWO = "关于公开征求《示例勘查登记办法（征求意见稿）》《示例开采登记办法（征求意见稿）》意见的公告";
  const one = named("one", "示例勘查登记办法", "2026-11-10"),
    other = named("other", "示例开采登记办法", "2026-12-10");
  assert.deepEqual([outOf(TWO, one), outOf(TWO, one, other)], [undefined, "other"]);
});
