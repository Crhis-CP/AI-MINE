// Until when comments on a draft are taken, and where to (TASK-1064): only from a sentence that is about handing in
// opinions on it. The day of a report, of a list of names, of a hearing or of a rule in the draft is no such day, and where two
// of them could be meant none is told. Every text is made up.
import assert from "node:assert/strict";
import test from "node:test";
import { argentineLifecycle } from "../modules/policy/backend/core/ar-lifecycle.ts";
import { chineseLifecycle } from "../modules/policy/backend/core/zh-lifecycle.ts";

const NAME = "关于加强矿业权管理的通知",
  DRAFT = `${NAME}（征求意见稿）`,
  TITLE = `某省自然资源厅关于公开征求《${DRAFT}》意见的公告`,
  PUT_UP = `为加强矿业权管理，我厅起草了《${DRAFT}》，现向社会公开征求意见。`,
  SIGNED = ["某省自然资源厅", "2026年12月1日"] as const,
  RULES = ["各市自然资源局：", "一、规范登记。", "二、各市应当于2027年3月31日前将贯彻落实意见报省厅。矿业权人可在2027年3月31日前提出书面意见。"] as const;
const comment = (title: string, ...lines: string[]) => chineseLifecycle({ title, text: lines.join("\n"), publicationDate: "2026-12-01", draft: true }).comment;
const until = (title: string, ...lines: string[]) => {
  const read = comment(title, ...lines);
  return read && (read.until ?? read.zh);
};

test("China: the day until when comments are taken, however the notice says it", () => {
  for (const [sentence, day] of [
    ["书面意见请于12月30日前报送我部。", "2026-12-30"],
    ["请各单位确定一名联系人，于2026年12月10日前反馈联系方式；书面意见请于2026年12月30日前报送我部。", "2026-12-30"],
    ["请于12月10日前将落实情况反馈我部。如有意见，请于12月30日前反馈。", "2026-12-30"],
    ["请于12月10日前反馈联系人名单，并于12月30日前提出修改意见。", "2026-12-30"],
    ["请研究提出意见，于12月20日前以正式文件报送我部。", "2026-12-20"],
    ["请于2027年1月10日前书面反馈。", "2027-01-10"],
    ["请各单位于12月25日下班前将意见反馈我部，逾期未反馈的视为无意见。", "2026-12-25"],
    ["截至2026年11月30日，共收到反馈意见120条，现再次公开征求意见，请于2026年12月30日前反馈。", "2026-12-30"],
    ["报名截止时间为2026年12月10日，意见反馈截止时间为2027年1月4日。", "2027-01-04"],
    ["征求意见时间为2026年12月5日至2027年1月4日。", "2027-01-04"],
    ["意见征集时间：2026年12月1日-2026年12月31日。", "2026-12-31"],
    ["现向社会公开征求意见，公示期自2026年12月5日起至2027年1月3日止。", "2027-01-03"],
    ["我部定于2027年1月20日召开座谈会听取意见，请于2027年1月10日前报名。书面意见可于2027年1月31日前提交。", "2027-01-31"],
    ["请于12月20日前填写《意见反馈表》并发送至邮箱a@example.gov.cn。", "2026-12-20"],
    ["请于2026年12月30日17:00前将意见建议反馈至我司。", "2026-12-30"],
    ["请于2026年12月31日（含）前反馈意见。", "2026-12-31"],
    ["前期已于2026年10月31日前书面征求了各市意见。请于2026年12月31日前反馈意见。", "2026-12-31"],
    ["公开征求意见时间为30天，请于2026年12月31日前反馈。", "2026-12-31"],
  ] as const)
    assert.equal(until(TITLE, `${PUT_UP}${sentence}`), day, sentence);
  for (const [sentence, words] of [
    ["请自公告发布之日起30日内将意见反馈我部。", "发布之日起30日内可以提意见"],
    ["公开征求意见，为期30天。", "30天内可以提意见"],
    ["公开征求意见期限为30个工作日。", "30个工作日内可以提意见"],
  ] as const)
    assert.ok(until(TITLE, `${PUT_UP}${sentence}`)?.endsWith(words), sentence);
});

test("China: another day is not the one for comments, and of two that could be meant none is told", () => {
  for (const sentence of [
    "请各单位确定一名联系人，于2026年12月10日前反馈我部。",
    "请于12月10日前反馈联系方式，逾期未反馈的视为无意见。",
    "截至2026年11月30日，共收到反馈意见120条。",
    "整治期限自2027年1月1日至2027年12月31日，请提出意见。",
    "请自通知印发之日起5日内报送联系人名单，并组织征求意见。",
    "请于12月20日前将《关于加强统计的指导意见》落实情况反馈我部。",
    "听证会于2026年12月20日举行，请于2026年12月15日前报名。",
    "前期已于2026年10月31日前书面征求了各市意见。",
    "单位意见请于2026年12月20日前反馈，公众意见请于2026年12月30日前反馈。",
    "征求意见期限为30天。请于2027年2月28日前反馈意见。",
    "请于发布之日起10日内反馈意见。请于2026年12月31日前反馈意见。",
  ])
    assert.equal(until(TITLE, `${PUT_UP}${sentence}`), null, sentence);
});

test("China: the notice says it, never the draft that is printed behind", () => {
  const asks = `${PUT_UP}请于2026年12月31日前反馈意见。`,
    silent = `${PUT_UP}意见请反馈我厅。`;
  for (const [title, day, lines] of [
    [TITLE, "2026-12-31", ["某省自然资源厅关于公开征求", `《${NAME}`, "（征求意见稿）》意见的公告", asks, ...SIGNED, DRAFT, ...RULES]],
    [TITLE, "2026-12-31", [TITLE, asks, `附件：1.${DRAFT}`, "2.起草说明", ...SIGNED, DRAFT, ...RULES]],
    [DRAFT, "2026-12-31", [DRAFT, asks, ...SIGNED, DRAFT, ...RULES]],
    // Without a date under it, it ends where the title or the rules of the draft begin.
    [TITLE, "2026-12-31", [asks, NAME, "（征求意见稿）", ...RULES]],
    [TITLE, "2026-12-31", [asks, NAME, ...RULES]],
    [TITLE, null, [silent, NAME, ...RULES]],
    [TITLE, null, [silent, ...SIGNED, ...RULES]],
    [TITLE, null, [TITLE, NAME, "（征求意见稿）", ...RULES]],
    [TITLE, null, [DRAFT, ...RULES]],
    [DRAFT, null, [DRAFT, ...RULES]],
    [DRAFT, null, [...RULES, ...SIGNED]],
  ] as const)
    assert.equal(until(title, ...lines), day, lines.join("|"));
  const { where } = comment(
    TITLE,
    `${PUT_UP}公众可通过以下途径反馈意见：`,
    "1.电子邮件：kyq@example.gov.cn。",
    "意见反馈截止时间为2026年12月31日。",
    ...SIGNED,
    DRAFT,
    "四、材料发送至 baosong@example.gov.cn。",
  )!;
  assert.deepEqual(where, ["kyq@example.gov.cn"], "and not the address in the draft");
});

test("Argentina: comments on a draft that is put up, not on the reports about a project or in every procedure to come", () => {
  const read = (draft: boolean, ...articles: string[]) =>
    argentineLifecycle({
      text: ["LA SECRETARIA DE MINERIA", "RESUELVE:", ...articles.map((words, at) => `ARTÍCULO ${at + 1}°.- ${words}`)].join("\n"),
      publicationDate: "2026-11-05",
      draft,
    }).comment;
  const announced = read(
    true,
    "Póngase a consideración de la ciudadanía el proyecto de resolución que como Anexo I forma parte de la presente.",
    "Las opiniones y propuestas podrán ser remitidas a consulta@example.gob.ar hasta el 15 de enero de 2027.",
  );
  assert.deepEqual([announced?.until, announced?.where], ["2027-01-15", ["consulta@example.gob.ar"]]);
  assert.match(
    read(
      true,
      "Declárase la apertura del procedimiento de elaboración participativa de normas respecto del proyecto de decreto que como Anexo forma parte.",
      "Los interesados podrán presentar sus opiniones y propuestas en un plazo de QUINCE (15) días hábiles contados desde la publicación.",
    )?.zh ?? "",
    /15 个工作日内/u,
  );
  for (const words of [
    "La consulta pública sobre cada informe tendrá una duración de TREINTA (30) días corridos contados desde la publicación.",
    "Los interesados podrán presentar observaciones al Informe de Impacto Ambiental dentro de los DIEZ (10) días corridos de su publicación.",
    "Dispónese que las empresas remitan los informes de impacto ambiental y las observaciones de los municipios hasta el 31 de marzo de 2027.",
    "Convócase a las Provincias a presentar propuestas para la elaboración de un proyecto de decreto reglamentario hasta el 31 de marzo de 2027.",
    "Establécese el procedimiento de consulta pública de los Informes de Impacto Ambiental, con un plazo de TREINTA (30) días corridos contados desde su publicación.",
    "Dispónese la consulta pública del proyecto de norma que elabore cada Dirección, por el plazo de QUINCE (15) días corridos desde su publicación.",
  ])
    assert.equal(read(false, words), null, words);
});
