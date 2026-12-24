// Numbers of an official text as values with their units (TASK-1064): the same amount in any wording is the same, and one
// that stands nowhere in the words quoted is found out. Every sentence here is made up.
import assert from "node:assert/strict";
import test from "node:test";
import { amountsIn, unfounded } from "../modules/policy/backend/core/amounts.ts";

const spanish = (text: string) => amountsIn(text, { spanish: true }).map(({ values, unit }) => `${values.join("|")}${unit ? ` ${unit}` : ""}`);
const chinese = (text: string) => amountsIn(text).map(({ values, unit }) => `${values.join("|")}${unit ? ` ${unit}` : ""}`);
const why = (ours: string, source: string, options: { spanish?: boolean } = {}) =>
  unfounded(amountsIn(ours, { counted: true }), amountsIn(source, options))?.why ?? "founded";

test("a Spanish figure is read whole, in words, in digits and with its unit", () => {
  for (const [text, read] of [
    ["DOLARES ESTADOUNIDENSES CUATROCIENTOS MILLONES (USD 400.000.000)", ["400000000 usd", "400000000 usd"]],
    ["en el plazo de TREINTA (30) días hábiles administrativos", ["30 workday", "30 workday"]],
    ["el CERO COMA CINCO POR CIENTO (0,5 %)", ["0.5 %", "0.5 %"]],
    ["USD 1,500,000", ["1500000 usd"]],
  ] as const)
    assert.deepEqual(spanish(text), read, text);
});

test("a Chinese figure is read whole: 万 and 亿, 千分之, an open range, the parts of a citation", () => {
  assert.deepEqual(chinese("一亿二千万元"), ["120000000 cny"]);
  assert.deepEqual(chinese("自收到申请之日起二十个工作日内"), ["20 workday"]);
  assert.deepEqual(chinese("千分之二"), ["0.2 %"]);
});

test("our sentence is founded when the same value with the same unit stands in the words quoted, however either writes it", () => {
  const source =
    "en el plazo de TREINTA (30) días hábiles administrativos, un monto de DOLARES ESTADOUNIDENSES CUATROCIENTOS MILLONES (USD 400.000.000), hasta el 9 de mayo de 2028, artículo 6°";
  const read = (ours: string) => why(ours, source, { spanish: true });
  for (const ours of ["30 个工作日内", "4 亿美元", "投资额至少 40,000 万美元", "2028年5月9日", "2028年5月", "第6条"]) assert.equal(read(ours), "founded", ours);
  for (const ours of ["30 天内", "4 亿比索"]) assert.equal(read(ours), "unit", ours);
  for (const ours of ["4000 万美元", "6 年内", "9 天内", "6%"]) assert.notEqual(read(ours), "founded", ours);
  for (const ours of ["2028年9月5日", "9月5日", "2028年9月", "2029年5月9日"]) assert.equal(read(ours), "number", ours);
});

test("a date is one amount with the parts it gives, whichever way it is written, and is only found whole", () => {
  assert.deepEqual(chinese("2027年7月8日前"), ["2027y|7m|8d date"]);
  assert.deepEqual(chinese("2027年7月起，每年3月31日前"), ["2027y|7m date", "3m|31d date"]);
  assert.deepEqual(spanish("antes del 31 de marzo, y en junio de 2027"), ["31d|3m date", "6m|2027y date"]);
  const source = "a partir del 15 de julio de 2027 y del 8 de marzo de 2028";
  assert.equal(why("7月8日", source, { spanish: true }), "number", "the month of one and the day of another");
  assert.equal(why("2027 年度", "Presupuesto 2027", { spanish: true }), "founded");
});

test("an ordinal before a year counts it, “del mismo año” is the year before, and a document may be cited by its day", () => {
  const read = (ours: string, source: string) => why(ours, source, { spanish: true });
  const span = "durante el primer y segundo año contados desde la notificación";
  for (const ours of ["头两年", "第一年", "第二年"]) assert.equal(read(ours, span), "founded", ours);
  assert.equal(read("头三年", span), "number");
  assert.notEqual(read("2 年内", "el artículo segundo del Anexo"), "founded", "the second article is no two years");
  assert.deepEqual(spanish("para el mes de junio del año 2027"), ["6m|2027y date"]);
  assert.equal(read("到 2026年9月30日", "desde el 1º de abril de 2026 y hasta el 30 de septiembre del mismo año"), "founded");
  assert.equal(why("到 2026年9月30日", "2026年4月1日起，同年9月30日止"), "founded");
  assert.equal(read("到 2026年9月30日", "desde el 1º de abril de 2026 y hasta el 30 de septiembre"), "number");
  assert.equal(read("修改第300/2024号法令", "el Decreto N° 300 del 5 de junio de 2024"), "founded");
  assert.equal(read("修改第300/2023号法令", "el Decreto N° 300 del 5 de junio de 2024"), "number");
  for (const [ours, source] of [
    ["罚款按 2 倍算", "una multa equivalente al doble"],
    ["减少 50%", "se reducirá a la mitad"],
  ] as const)
    assert.equal(read(ours, source), "founded", ours);
});

test("a round number of ours is near the one it stands for, on the side that its word says", () => {
  const source = "una inversión de USD 217.384.215, de los que USD 10.000.000 son propios";
  const read = (ours: string) => why(ours, source, { spanish: true });
  for (const ours of ["约 2.17 亿美元", "约 2.2 亿美元", "约 2 亿美元", "超过 2 亿美元", "近 2.2 亿美元", "约 1000 万美元"])
    assert.equal(read(ours), "founded", ours);
  for (const ours of ["2.17 亿美元", "约 1 亿美元", "约 3 亿美元", "约 2.1 亿美元", "超过 2.2 亿美元", "近 2 亿美元", "多达 2 亿美元"])
    assert.equal(read(ours), "number", ours);
  assert.equal(why("约 1 万元", "处五百元罚款"), "number");
  assert.equal(why("约 30 天", "31 日内"), "number");
});

test("what is counted is read behind a number written twice, in either order, and for the first of two", () => {
  const read = (ours: string, source: string) => why(ours, source, { spanish: true });
  for (const [source, right, wrong] of [
    ["dentro de los 30 (treinta) días hábiles administrativos", "30 个工作日", "30 天"],
    ["durante los dos (2) primeros años", "头两年", "头 2 个月"],
    ["por el término de 3 (tres) meses", "3 个月", "3 年"],
    ["a los SEIS (6) y DOCE (12) meses", "6 个月和 12 个月", "6 天"],
    ["DIEZ (10) o QUINCE (15) días hábiles", "10 或 15 个工作日", "10 天"],
  ] as const) {
    assert.equal(read(right, source), "founded", source);
    assert.equal(read(wrong, source), "unit", source);
  }
  assert.equal(why("30 天", "三十（30）个工作日内"), "unit");
});

test("half a year is six months in either language, and the first half of a year is no time at all", () => {
  for (const [ours, source] of [
    ["每半年报一次", "每半年报告一次"],
    ["每 6 个月报一次", "应当每半年报告一次"],
    ["一年半内办完", "期限为18个月"],
    ["2 年半", "有效期两年半"],
  ] as const)
    assert.equal(why(ours, source), "founded", ours);
  const read = (ours: string, source: string) => why(ours, source, { spanish: true });
  assert.equal(read("半年内", "dentro de los SEIS (6) meses"), "founded");
  assert.equal(read("一年半内", "por UN (1) año y medio"), "founded");
  assert.equal(read("一年内", "por UN (1) año y medio"), "number");
  // “El primer y segundo año” are the first two.
  for (const [ours, expected] of [
    ["头两年内", "founded"],
    ["第一年和第二年", "founded"],
    ["头三年内", "number"],
    ["第三年", "number"],
  ] as const)
    assert.equal(read(ours, "durante el primer y segundo año contados desde la notificación"), expected, ours);
  assert.equal(read("半年内", "dentro de los TRES (3) meses"), "number");
  assert.deepEqual([chinese("上半年完成，下半年验收"), chinese("前半年未开工")], [[], []]);
});

test("a count of our own is a number like any other; a word that only sounds like one is none", () => {
  assert.equal(why("一共 3 个项目", "本办法适用于下列项目"), "number");
  for (const ours of ["同一年内不得重复申请", "两类企业都要办", "最后一天", "前一年已经申报的", "按前一年的产量计算", "后一年再报"])
    assert.equal(why(ours, "本办法适用于矿山企业"), "founded", ours);
  // Behind or before something, one year is so many.
  for (const ours of ["办法施行后一年内完成整改", "投产后1年内验收", "许可证到期前一个月申请", "停采前1个月报告", "验收后一周内备案"])
    assert.equal(why(ours, "应当在90日内办理"), "number", ours);
  assert.equal(why("办法施行后一年内完成整改", "应当自本办法施行之日起12个月内完成整改"), "founded");
  assert.equal(why("许可证到期前一个月申请", "应当在期限届满前1个月提出申请"), "founded");
  // Twelve months are a year.
  assert.equal(why("两年内", "dentro de los VEINTICUATRO (24) meses", { spanish: true }), "founded");
  assert.equal(why("12个月内", "应当在1年内完成"), "founded");
  assert.equal(why("一年内", "应当在10个月内完成"), "number");
  assert.equal(why("6 年内", "应当在6个月内完成"), "unit");
});

test("a number joined to its unit across a scan's doubt is not read at all", () => {
  assert.deepEqual(chinese("罚款▯万元"), []);
});
