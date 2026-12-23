/**
 * Lines that name a picture or a table, or say something of it, and belong to no sentence (TASK-1062). Pure. At the
 * head or the foot of a recognised page they stand between the two halves of a sentence. A sentence may go on with the
 * same words, "表1所列的标准执行" or "Tabla 2 del Anexo I, que se actualizará": what follows them tells the two apart.
 */
import { ZH_LIKELY_GOES_ON } from "../../core/provisions.ts";

const PICTURES =
  "fig(?:\\.|ura|ure)?|cuadro|tabla|table|gr[áa]fico|ilustraci[óo]n|esquema|(?:dia|organi|flujo|crono)grama|mapa|map|plano|l[áa]mina|croquis|imagen|image|foto(?:graf[íi]a)?|planilla|vista\\s+(?:general|panor[áa]mica|a[ée]rea|satelital|lateral|frontal|en\\s+planta)|(?:corte|perfil)\\s+(?:transversal|longitudinal|geol[óo]gico|topogr[áa]fico)";
/** "Figura N° 2", "Figura 1a", "Tabla A-1", "Continuación Cuadro I", "图1-1", "续表二", "（图3）". */
const NUMBERED = new RegExp(
  `^[（(]?(?:(?:continuaci[óo]n\\s+(?:de(?:l|\\s+la)?\\s+)?)?(?:${PICTURES})\\s*(?:n[°ºo.]+\\s*)?(?:(?:[a-z]-?)?\\d+(?:[-–.]\\d+)*[a-z]?|[ivx]{1,6}|[a-z](?=\\s*[.:–—-]))(?![\\p{L}\\d])|续?\\s*附?\\s*(?:插?图|表|照片)\\s*(?:\\d+(?:\\s*[-—–.]\\s*\\d+)*|[一二三四五六七八九十]{1,3}))\\s*[)）]?\\s*`,
  "iu",
);
/** "Fuente: …", "注1：…", "单位：万元", "Escala 1:50.000", "续表", "图例", "图：…", "Elaboración propia". */
const TOLD =
  /^[（(]?(?:(?:notas?|fuentes?|referencias?|leyenda|source|notes?|unidad(?:es)?)\s*(?:\(?\d{1,2}\)?)?\s*[:.]|(?:注|备注|说明|单位|图例|附?[图表]|(?:资料|数据|图片)?来源)\s*\d{0,2}\s*:|(?:escala|比例尺)\s*1\s*:|elaboraci[óo]n\s+propia(?!\p{L})|anexo\s+gr[áa]fico(?!\p{L})|(?:续[图表]|续[上前]表|图例(?:说明)?|continuaci[óo]n|leyenda|referencias)\s*[:)]?$)/iu;
/** What a title says at its end of the figures or the picture below it: "，单位：元", "（局部）", "，单位：米，比例1:500", ", escala 1:2.000". */
const UNIT =
  /(?:\s*\((?!以下)[^()]{1,30}\)|[,;]?\s*(?:(?:金额|计量)?单位\s*:\s*[^,;。()]{1,12}|(?:比例尺?\s*:?\s*|escala\s*:?\s*|esc\.\s*)?1\s*:\s*[\d.,]+))+$/iu;
/** What only a title says in brackets; "矿区范围图（一式三份）" and "（比例尺不小于1:2000）" are of the papers an applicant files. */
const OF_PICTURE =
  /^(?!.*(?:不[小大低少高]于|以[上下内]|标[注明示]|注明|应当?|[必须需]|盖|签|[份套]|复印|扫描|电子|纸质)).*(?:比例|坐标|单位|局部|续|示意|放大|\d\s*:\s*\d)/u;
/** "附图 某某矿区地形地质图": the word, and behind it a title of the same kind. */
const ATTACHED = /^附([图表])\s+[^,;:。]{2,40}\1$/u;
const ZH_TITLE = new RegExp(`^(?!${ZH_LIKELY_GOES_ON})\\p{Script=Han}`, "u");
const UNNUMBERED = new RegExp(`^(?:${PICTURES})(?!\\p{L})`, "iu");

export function isCaption(words: string): boolean {
  const text = words.normalize("NFKC").replaceAll("∶", ":").trim();
  if (text.length > 160) return false;
  // Without what is told of the scale behind it.
  const name = text.replace(UNIT, "");
  if (TOLD.test(text) || ATTACHED.test(name)) return true;
  const numbered = NUMBERED.exec(text);
  if (numbered) {
    const title = text.slice(numbered[0].length).replace(UNIT, "");
    if (/[。;]$/u.test(title)) return false;
    return (
      !title ||
      /^(?:[.:–—-]|、(?!附?[图表])|\((?:cont|续))/iu.test(title) ||
      (/^\p{Lu}/u.test(title) && !/;/u.test(title)) ||
      (ZH_TITLE.test(title) && !/[,;。]/u.test(title))
    );
  }
  const named = /^\p{Lu}/u.test(text) ? UNNUMBERED.exec(text) : null;
  if (named && /^\s*:\s*\S.*[^.;]$/u.test(text.slice(named[0].length))) return true;
  // Without a number a name says little: only a short line that begins with a capital, or ends in 图, and has no stop in it.
  if (text.length > 80 || /[,;:.。、]/u.test(name)) return false;
  return named !== null || (/^\p{Script=Han}{2,30}图$/u.test(name) && (name === text || OF_PICTURE.test(text.slice(name.length))));
}
