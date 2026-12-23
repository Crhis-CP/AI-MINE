/**
 * What the comparison of two readings knows of words (TASK-1062). Data. Where the readings have different words at one
 * place, one of them can be a misread letter or both can be words of the law, and then neither is a slip.
 */
const words = (list: string) => new Set(list.split(/\s+/u));

/** Words that turn a clause round, however few their letters. */
export const TELLING = words(
  "no ni sin nunca jamas tampoco salvo excepto solo solamente unicamente y o u e podra podran puede pueden debera deberan debe deben prohibido prohibida obligatorio obligatoria" +
    " not nor never without unless except only and or may must shall" +
    " 不 未 无 非 禁 勿 毋 否 可 应 须 必 除 仅 只 免 上 下 左 右 内 外 前 后 买 卖 增 减 升 降 高 低 始 终",
);
/** Words that say nothing of their own. */
export const FILLING = words(
  "el la lo los las al del de en un una unos unas se su sus le les que a por para the an of to in on at by for its is are as that this 的 之 了 地",
);

/** Words of mining and its law that the dictionary of the program lacks. */
export const TERMS = words(
  "探矿 选矿 尾矿 原矿 精矿 金矿 银矿 铜矿 铁矿 锌矿 镍矿 钴矿 锂矿 铀矿 钨矿 钼矿 锰矿 钒矿 钛矿 磷矿 硼矿 钾盐 盐湖 矿种 矿体 矿脉 矿渣 矿长 废石 废渣 产能 抽采 抽放" +
    " 出让 受让 转租 发包 分包 外包 续期 注销 暂扣 收储 征地 压覆 复垦 闭坑 闭矿 整改 预案 详查 预查 边坡 坝体 坝高 库容 排洪 冒顶 排污 减排 低碳 限值 阈值 监理 监控 管控 督查" +
    " 汇交 汇总 填报 报送 举报 批复 印发 送审 送达 签收 听证 复议 会商 牵头 办结 补正 出具 确需 证照 资质 持证 发证 领证 换证 特种 台账 馆藏 权属 界桩 涉密 解密 在线 离线 联网" +
    " 免征 减征 缓缴 补缴 退税 返还 结转 摊销 质押 债权 保函 注资 增资 减资 参股 国资 内资 有偿 费率 从轻 从重 附则 分则 罚则 细则 导则 通则" +
    " 省级 市级 县级 地级 甲方 乙方 丙方 甲类 乙类 丙类 甲级 乙级 丙级 上年 下年 上月 下月 本年 本月 次年 首期 用海 用林 用草 环评 能评 安评",
);
/** Characters that are a word where nothing or another one of them stands before: what a row of a table is about, and how things are counted. */
export const ALONE = new Set(
  "金银铜铁锡铝铅锌镍钴锂铀钍钨钼锰铬钒钛铂钯铑铱钌锑铋汞镁钾钠钙锶钡铯铷铍锆铪铌钽镓锗铟铊镉硒碲铼钪钇镧铈镨钕钐铕钆铽镝钬铒铥镱镥硫磷硼溴碘砷氟氯钢煤甲乙丙丁戊己庚辛壬癸东西南北",
);
/** What something is counted in: another one of the same kind is another period or another amount, "次日" and "次月". */
export const UNITS = ["年季月旬周日时分秒", "元角分", "吨斤克", "里米", "亩顷"] as const;

/**
 * Spanish words of the law that another one is only a letter or two away from, whole or by the letters they begin with:
 * "exim-" is eximir, exime, eximido. "Exigido" is no slip for "eximido"; "exirnido" is none of these words, so it is one.
 */
const NEIGHBOURS = words(
  // What a clause does.
  "exig- exim- exist- exenci- extinci- extensi- expansi- expresi- explosi- expulsi- exent- event- extens- extern- extend- entend- excluy- incluy- exclusiv- excesiv-" +
    " derog- deleg- deneg- deriv- caducid- capacid- cancel- cautel- ratific- rectific- confirm- conform- validaci- valoraci- valuaci- variaci- convalid- consolid-" +
    " posesi- posici- petici- pertene- permane- pertine- remisi- rescisi- revisi- previsi- provisi- precisi- decisi- divisi- difusi- discusi- comisi- previst- provist-" +
    " pasible posible prescri- proscri- perjudic- prejudic- absolv- absorb- cobr- cobrad- contad- compr- vend- venc- pagar- pasar- pagad- pasad- pago paso peso piso puso licit- limit-" +
    " finaliz- fiscaliz- design- destin- emplaz- emplead- transit- tramit- transacci- transici- transferenci- transparenci- traslad- tratad- adopt- adapt- acept- adquier- adhier-" +
    " adhesi- admisi- aprobad- apropiad- donaci- dotaci- duraci- devoluci- disoluci- dispersi- distorsi- mediaci- medici- citaci- captaci- creaci- producci- protecci- proyecci-" +
    " product- proyect- inspecci- inyecci- infracci- interacci- elecci- elevaci- redacci- reducci- deducci- detecci- explor- explot- export- import- imput- impugn- habilit- habit-" +
    " constitu- constru- constat- contrat- contest- control- contrari- contenid- convenid- contraid- contacto contexto convenci- conversi- concesi- concepci- conclusi- concreci-" +
    " concret- concept- condici- conducci- complet- comput- compet- compon- demand- depend- refer- requer- refier- requier- recib- recog- recarg- recaud- reparaci- reparti-" +
    " repeti- reposi- respet- rescat- result- resuelt- restant- resultant- proced- proces- procedim- procesam- present- preserv- presunt- presunci- prestaci- prestad- precitad-" +
    " prevenci- estim- estimul- formaci- formulaci- fundaci- funci- indic- invoc- indici- inici- ingres- interes- encomiend- enmiend- lleg- llev- plante- plane- poblaci- prelaci-" +
    " haber hacer habra hara haga haya liberad- librad- relave- relev- adecuad- adeudad- alcanz- avanz- calcul- circul- afiliaci- ampliaci-" +
    " maximiz- minimiz- clausur- clausul- coordenad- coordinad- fundici- remediaci- remedici- asunci- atenci-" +
    // What it is about, and who.
    " derech- desech- debit- delit- defect- direct- distint- distrit- consum- consej- electric- electron- empres- expres- esencial- especial- espacial- estatal- estable estado estano" +
    " modalid- movilid- operativ- optativ- operaci- particip- particul- perdid- pedid- precari- prendari- precedent- procedent- president- procedenci- providenci- presidenci- presenci- provinci- audienci- ausenci- abogad- abonad- comitent- competent- direcci-" +
    " profesional- profesi- provisional- previsional- racional- regional- regimen- region- reuni- regla regul- relaci- solidari- solitari- residenci- resistenci- salari- sumari- sanci- secci- sesi- sucesi- termin- terren-" +
    " viabilid- vialid- visibilid- vigenci- violenci- causal- caudal- actual- anual- acta acto actor alta alto auto autor obra otra opera aporte aparte cosa causa casa caso cantera cartera cargo carga carta" +
    " clase clave corta corto costa costo cuadro cuanto cierto cuenca cuenta cupo cuyo danos datos deuda duda fauna faena flora flota fianza finanza- firma firme forma fondo fundo frente fuente gramo grado grano hora hoja junta justa lado laudo lago largo" +
    " manera minera minero mineral- marco medio medico medida medica mejor menor mayor modelo modulo neta neto nota pena plena puna plano pleno plazo plaza placa plata planta" +
    " precio previo predio presa prensa puerto puesto renta resta venta veta riego riesgo salar- solar- saldo salvo salto salta santa suelo sueldo tala tasa tema toma unica ubica vial vital" +
    " cobre cobro boro bono radio rodio cesio cerio interior- inferior- noreste nordeste noroeste sureste sudeste suroeste sudoeste",
);
const SHORTEST = Math.min(...[...NEIGHBOURS].filter((entry) => entry.endsWith("-")).map((entry) => entry.length - 1));
/** The word of the law a word is a form of, "exim" for "eximidos"; null for any other word. */
export function familyOf(word: string): string | null {
  const whole = [word, word.replace(/s$/u, ""), word.replace(/es$/u, "")].find((form) => NEIGHBOURS.has(form));
  if (whole) return whole;
  for (let n = word.length; n >= SHORTEST; n--) if (NEIGHBOURS.has(`${word.slice(0, n)}-`)) return word.slice(0, n);
  return null;
}
