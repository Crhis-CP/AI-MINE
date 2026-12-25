// The numbers of a source text (editorial/figures.ts), which the amounts of the Chinese copy are settled by. Pure.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chineseNumber, readingsOf, sourceNumbers } from "../packages/backend/src/editorial/figures.ts";

/** A source text, the values it must be read to hold, and (unless English) its language. */
const READ: [string, number[], string?][] = [
  // Scale words, in each language
  ["Rio Tinto approves $2.5 billion expansion", [2.5e9]],
  ["a deal valued at US$3.1bn", [3.1e9]],
  ["a US$3.1B deal", [3.1e9]],
  ["raised $300M in new equity", [3e8]],
  ["a sweetened A$39.3-billion takeover bid", [3.93e10]],
  ["output of 45 thousand tonnes", [45_000]],
  ["about 40k tonnes", [40_000]],
  ["a $1.2 trillion market", [1.2e12]],
  ["invertirá 2,5 mil millones de dólares", [2.5e9], "es"],
  ["invertirá 2.500 millones de dólares", [2.5e9], "es"],
  ["activos por 1,5 billones de pesos", [1.5e12], "es"],
  ["una producción de 300 mil toneladas", [300_000], "es"],
  ["investimento de R$ 4,2 bilhões", [4.2e9], "pt"],
  ["um investimento de 1,8 mil milhões de euros", [1.8e9], "pt"],
  ["un investissement de 3 milliards d'euros", [3e9], "fr"],
  ["инвестиции 10 млрд рублей", [1e10], "ru"],
  // Number words, and a range that writes its scale once
  ["a half a billion dollar investment", [5e8]],
  ["dos millones de toneladas", [2e6], "es"],
  ["to process 7-9 million metric tons of ore", [7e6, 9e6]],
  ["equivale a entre 15 y 20 millones de dólares", [1.5e7, 2e7], "es"],
  // Units that carry the scale letter, separators, percentages
  ["to produce 1.2Mt a year", [1.2e6]],
  ["gold output of 250koz", [250_000]],
  ["30Mlb of copper", [3e7]],
  ["una ley de 0,45% de cobre", [0.45], "es"],
  ["drilled 1,234 metres", [1234]],
  ["recortará 2.000 trabajadores", [2000], "es"],
  ["produire annuellement 50 000 tonnes de cuivre", [50_000], "fr"],
  ["cut rates by 50 basis points", [0.5]],
  // Chinese
  ["投资10至12亿美元，成本下降百分之三点五", [1e9, 1.2e9, 3.5], "zh"],
  ["储量两千万吨，申报6080千克", [2e7, 6080], "zh"],
];
for (const [text, values, language = "en"] of READ)
  test(`read: ${text}`, () => {
    const found = sourceNumbers([text], language).numbers.map((n) => n.value);
    for (const value of values) assert.ok(found.includes(value), `${value} in ${found.join(", ")}`);
  });

test("in a Chinese text dates, quarters, times of day, lists and numeral words are no figures", () => {
  const value = (text: string) => sourceNumbers([text], "zh").numbers.filter((n) => n.scaled || n.value > 10_000 || !Number.isInteger(n.value));
  for (const text of ["2026年11月18日签约", "第三季度", "上半年", "上午10:30宣布", "推进一体化运营，十分重要", "千万不要", "十四五规划"])
    assert.deepEqual(value(text), [], text);
});

test("an amount of money is told from tonnes with the same digits", () => {
  const money = (text: string) =>
    sourceNumbers([text], "en")
      .numbers.filter((n) => n.money)
      .map((n) => [n.value, n.currency]);
  assert.deepEqual(money("2.5 billion tonnes and US$2.5 billion"), [[2.5e9, "USD"]]);
  assert.deepEqual(money("C$40 million"), [[4e7, "CAD"]]);
});

test("a source digit string is read every way it can be meant", () => {
  assert.deepEqual(readingsOf("1,234.5"), [1234.5]);
  assert.deepEqual(readingsOf("1.234,5"), [1234.5]);
  assert.deepEqual(readingsOf("1,234"), [1.234, 1234]);
  assert.deepEqual(readingsOf("2,5"), [2.5]);
  assert.deepEqual(readingsOf("1.234.567"), [1234567]);
});

test("Chinese numerals are read as numbers only when they are one", () => {
  assert.equal(chineseNumber("两千万"), 20_000_000);
  assert.equal(chineseNumber("一千二百"), 1200);
  assert.equal(chineseNumber("三亿五千万"), 350_000_000);
  assert.equal(chineseNumber("一万亿"), 1e12);
  assert.equal(chineseNumber("一千零五"), 1005);
  assert.equal(chineseNumber("十四五"), null);
  assert.equal(chineseNumber("万一"), null);
});

test("a long Chinese source with thousands of figures is read in time proportional to its length", () => {
  const prose = "紫金矿业2025年第三季度铜产量增长12.5%，达到25.3万吨，营收约320亿元，同比增加18%。力拓发货8,450万吨，嘉能可钴产量3.5至4.0万吨。";
  const started = performance.now();
  sourceNumbers([prose.repeat(Math.ceil(200_000 / prose.length))], "zh");
  assert.ok(performance.now() - started < 1_500, `took ${Math.round(performance.now() - started)} ms`);
});
