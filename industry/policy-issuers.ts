/**
 * 发布机关的中文名（TASK-1063）：官方页面印的是西班牙语机关名，读者看到的要是中文。
 * 只收法规线所盯国家里会发矿业相关文件的机关。表里没有的不猜，读者看到页面上印的原名。
 * 中文写法和 `industry/laws/` 里人工核对过的条目一致，`tests/policy-printed-facts.test.ts` 会核对。
 */

/** 各级都用的机关名，不带国名和省名。同一个名字在中央和省里是同一类机关；叫法不同的两个单列在 `provincial`。 */
const BODIES: Record<string, string> = {
  "Poder Ejecutivo": "总统府",
  "Honorable Congreso de la Nación": "国会",
  Legislatura: "议会",
  "Jefatura de Gabinete de Ministros": "内阁首席部长办公室",
  "Ministerio de Economía": "经济部",
  "Ministerio de Seguridad Nacional": "国家安全部",
  "Ministerio de Justicia": "司法部",
  "Ministerio de Capital Humano": "人力资本部",
  "Ministerio del Interior": "内政部",
  "Ministerio de Desregulación y Transformación del Estado": "放松管制和国家转型部",
  "Ministerio de Relaciones Exteriores, Comercio Internacional y Culto": "外交、国际贸易和宗教事务部",
  "Secretaría de Minería": "矿业秘书处",
  "Secretaría de Política Minera": "矿业政策秘书处",
  "Subsecretaría de Política Minera": "矿业政策副秘书处",
  "Secretaría de Energía": "能源秘书处",
  "Secretaría de Transporte": "交通秘书处",
  "Secretaría de Industria y Comercio": "工商秘书处",
  "Secretaría de Hacienda": "财政秘书处",
  "Secretaría de Finanzas": "金融秘书处",
  "Secretaría de Política Económica": "经济政策秘书处",
  "Secretaría de Coordinación de Producción": "生产协调秘书处",
  "Secretaría de Agricultura, Ganadería y Pesca": "农牧渔业秘书处",
  "Secretaría de Trabajo, Empleo y Seguridad Social": "劳动、就业和社会保障秘书处",
  "Subsecretaría de Ambiente": "环境副秘书处",
  "Agencia de Recaudación y Control Aduanero": "税务和海关局（ARCA）",
  "Banco Central de la República Argentina": "中央银行",
  "Ente Nacional Regulador del Gas y la Electricidad": "燃气和电力监管局（ENReGE）",
  "Comisión Nacional de Valores": "国家证券委员会",
  "Agencia Nacional de Materiales Controlados": "国家管制材料局（ANMaC）",
  "Superintendencia de Riesgos del Trabajo": "劳动风险监管局",
  "Administración de Parques Nacionales": "国家公园管理局",
  "Dirección Nacional de Vialidad": "国家公路局",
  "Servicio Geológico Minero Argentino": "地质矿业局（SEGEMAR）",
  "Instituto Nacional de Asuntos Indígenas": "国家原住民事务研究所",
  "Ministerio de Minería": "矿业部",
  "Ministerio de Energía y Minería": "能源和矿业部",
  "Ministerio de Energía y Ambiente": "能源和环境部",
  "Ministerio de Producción": "生产部",
  "Ministerio de Producción y Minería": "生产和矿业部",
  "Ministerio de Hacienda y Finanzas": "财政和金融部",
  "Secretaría de Minería e Hidrocarburos": "矿业和油气秘书处",
  "Secretaría de Minería y Energía": "矿业和能源秘书处",
  "Secretaría de Estado de Recursos Hídricos": "水资源秘书处",
};
const PROVINCIAL: Record<string, string> = { "Poder Ejecutivo": "政府", Gobierno: "政府" };
const PROVINCES: Record<string, string> = {
  Catamarca: "卡塔马卡省",
  Chubut: "丘布特省",
  Córdoba: "科尔多瓦省",
  Jujuy: "胡胡伊省",
  "La Rioja": "拉里奥哈省",
  Mendoza: "门多萨省",
  Neuquén: "内乌肯省",
  "Río Negro": "里奥内格罗省",
  Salta: "萨尔塔省",
  "San Juan": "圣胡安省",
  "San Luis": "圣路易斯省",
  "Santa Cruz": "圣克鲁斯省",
};

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
const folded = (table: Record<string, string>) => new Map(Object.entries(table).map(([name, zh]) => [fold(name), zh]));
const bodies = folded(BODIES),
  provincial = folded(PROVINCIAL),
  provinces = folded(PROVINCES);
/** 长名在前：“矿业和油气秘书处”不能只认出“矿业秘书处”。 */
const NAMES = [...new Set([...bodies.keys(), ...provincial.keys()])].sort((a, b) => b.length - a.length).join("|");
const LIST = new RegExp(`(${NAMES})(\\s*(?:[,;./–-]|\\bY\\b)\\s*|\\s+|$)`, "y");
/** 名字还没完：“Secretaría de Minería e Industria”“Ministerio de Economía, Infraestructura y Energía”是别的机关。 */
const GOES_ON = String.raw`(?:\s*,\s+\p{L}+)?\s+[EY]\s+(?!(?:LAS?|LOS|EL|SUS?|DEL?|N|NROS?|RESOLUCION(?:ES)?|DISPOSICION(?:ES)?|DECRETOS?|LEY(?:ES)?|AMB[AO]S|TOD[AO]S|OTR[AO]S|DEMAS)(?!\p{L}))\p{L}`;
const FIRST = new RegExp(`^(?:${NAMES})(?!\\p{L}|${GOES_ON})`, "u");
/** 一段话开头写的是哪个机关（“Secretaría de Minería del ex Ministerio de …”），给不带国名、省名的中文名；不是表里的机关返回 null。 */
export function bodyNamedFirst(text: string): string | null {
  const name = FIRST.exec(fold(text))?.[0];
  return name ? (bodies.get(name) ?? provincial.get(name)!) : null;
}
/** 读者看到的机关名（中文的，或者表里没有、照原文写的）是哪个省、哪个市的；全国的是 null。 */
export function issuerProvince(authority: string): string | null {
  const printed = / DE LA PROVINCIA DE (.+)$/.exec(fold(authority))?.[1];
  return printed ? (provinces.get(printed) ?? printed) : (/^(?:中共)?(\p{Script=Han}+?(?:省|自治区|市(?!场)))/u.exec(authority)?.[1] ?? null);
}

/**
 * 一个机关，或几个机关连着印（“MINISTERIO DE ECONOMÍA SECRETARÍA DE MINERÍA”“… Y …”）的中文名。省里的机关写成
 * “… de la Provincia de Salta”。有一个名字不在表里就返回 null：半句中文半句西语比原名更难懂。
 */
export function issuerNameZh(printed: string): string | null {
  const [, listed, province] = /^(.*?)(?: DE LA PROVINCIA DE (.+))?$/.exec(fold(printed))!;
  const place = province ? provinces.get(province) : "阿根廷";
  if (!place || !listed) return null;
  let name = place,
    joined = "";
  for (let at = 0; at < listed.length; at = LIST.lastIndex) {
    LIST.lastIndex = at;
    const match = LIST.exec(listed);
    if (!match) return null;
    // 部下面的秘书处紧跟在部的后面；并列的机关之间用顿号。
    if (at) name += joined.trim() || !/^(?:SUB)?SECRETARIA |^DIRECCION /.test(match[1]!) ? "、" : "";
    const zh = (province && provincial.get(match[1]!)) || bodies.get(match[1]!);
    if (!zh) return null;
    name += zh;
    joined = match[2]!;
  }
  return name;
}
