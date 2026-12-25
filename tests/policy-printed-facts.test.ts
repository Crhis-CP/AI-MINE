// What readers are told of a document comes from its own page, by the places its source names (TASK-1063). The saved
// official pages are those of policy-pilot-sources.test.ts; the other pages are made up, in the structure each site has.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { LAW_DOCUMENTS } from "@amp/industry/laws";
import { issuerNameZh } from "@amp/industry/policy-issuers";
import { ALL_POLICY_SOURCES } from "@amp/industry/policy-sources";
import { formUrls } from "@amp/backend/sources/form-address";
import { PolicyAutomationProfile } from "../modules/policy/backend/core/automation-profile.ts";
import { loadPolicyDocument, readPolicyIdentityFields } from "../modules/policy/backend/core/identity-fields.ts";
import { asPrinted, readerLink, readPrintedFacts } from "../modules/policy/backend/core/printed-facts.ts";

const URL_OF_PAGE = "https://official.invalid/document/1";
/** A page of this source as its reader is told of it. The archive's own title is what the page has where the source looks for it. */
function told(id: string, html: string, url = URL_OF_PAGE) {
  const { config } = ALL_POLICY_SOURCES.find((source) => source.id === id)!.collect!,
    profile = PolicyAutomationProfile.parse(config.policyProfile),
    $ = loadPolicyDocument(html, "text/html"),
    number = profile.numberSelector ? $(profile.numberSelector).first().text().trim() : "";
  return asPrinted(
    {
      originalTitle: $(profile.titleSelector).first().text() || $(profile.titleSelector).first().attr("content") || "",
      documentNumber: number || null,
      authority: profile.identity.authority.value,
      documentType: profile.identity.documentType?.value ?? null,
      officialUrl: url,
    },
    readPrintedFacts($, profile.printed, url),
    { forms: formUrls(config), register: profile.officialRole.evidenceUrl },
  );
}
const facts = ({ originalTitle, documentNumber, authority }: ReturnType<typeof told>) => [originalTitle, documentNumber, authority];

test("the saved official pages: the act's own title and number, and the body that made it instead of the one that publishes it", () => {
  const saved = (name: string) => readFileSync(path.join(import.meta.dirname, "fixtures/policy/pilot", `${name}.html`), "utf8");
  const of = (id: string, name: string) => {
    const { config } = ALL_POLICY_SOURCES.find((source) => source.id === id)!.collect!,
      profile = PolicyAutomationProfile.parse(config.policyProfile),
      $ = loadPolicyDocument(saved(name), "text/html"),
      archived = readPolicyIdentityFields($, profile);
    return facts(
      asPrinted(
        {
          originalTitle: archived.title.raw,
          documentNumber: archived.number?.raw ?? null,
          authority: profile.identity.authority.value,
          documentType: null,
          officialUrl: URL_OF_PAGE,
        },
        readPrintedFacts($, profile.printed, URL_OF_PAGE),
      ),
    );
  };
  assert.deepEqual(of("CN-002", "cn-gov-content-7084279"), ["事业单位登记管理条例", "国务院令第849号", "国务院"]);
  assert.deepEqual(of("CN-002", "cn-gov-content-7085098"), ["国务院关于修改和废止部分行政法规的决定", "国务院令第851号", "国务院"]);
  assert.deepEqual(of("CN-004", "cn-mee-ling-1184708"), ["新化学物质环境管理登记办法", "生态环境部令第40号", "生态环境部"]);
  assert.deepEqual(of("CN-P01", "cn-mem-gz11-715240"), ["煤矿企业安全生产许可证实施办法", "应急管理部令第22号", "应急管理部"]);
  assert.deepEqual(of("AR-007", "ar-salta-decreto-719-26"), [
    "DECRETO N° 719/26. RECHAZA RECURSO DE RECONSIDERACIÓN INTERPUESTO POR EL SR. JULIO MARCOS FERNANDO SOSA, EN CONTRA DEL DECRETO Nº 821/2025.",
    "DECRETO N° 719/26",
    "萨尔塔省政府",
  ]);
  assert.deepEqual(of("AR-008", "ar-jujuy-437475"), ["RESOLUCION Nº 150-E-JUJ-SMH#MM/2026", "RESOLUCION Nº 150-E-JUJ-SMH#MM/2026", "胡胡伊省矿业和油气秘书处"]);
});

const national = (body: string, act: string, reference: string) => `<div id="tituloDetalleAviso"><h1>${body}</h1> <h2>${act}</h2> <h6>${reference}</h6></div>`;
const santaCruz = (act: string, theme: string, text: string) =>
  `<h2 class="itemTitle"> ${act} </h2><div class="itemBody"><div class="itemIntroText"> ${theme} </div><div class="itemFullText"><div>${text}</div></div></div>`;
const row = (...cells: string[]) => `<div class="row">${cells.map((cell) => `<div class="col"> ${cell} </div>`).join("")}</div>`;
const mendoza = (theme: string, body: string, act: string) =>
  `<div id="detail-header"><div class="col"><a href="https://boe.mendoza.gov.ar/publico/pdf_pedido/0a1b"> Texto Publicado </a></div></div>
   <div id="detail-sub-header" class="row"><div class="col">${row(`<strong>Tema:</strong> ${theme}`)}${row(`<strong>Origen:</strong> ${body}`)}${row(act, "<strong>Fecha:</strong> 17/11/2026")}</div></div>`;
const portal = (theme: string, act: string) =>
  `<article class="m-t-2"><h3 class="sr-only">Norma</h3><p>${theme}</p><p>${act}</p><p>CIUDAD, 1 de Octubre de 2026</p></article>`;
const survey = (title: string, text: string) => `<div class="Con_title"><h3 class="Con_bt">${title}</h3></div><div class="con_nr">${text}</div>`;
const mineSafety = (title: string, text: string) =>
  `<html><head><meta name="ArticleTitle" content="${title}"/></head><body><div class="txtbox" id="nrBox"><div class=TRS_Editor>${text}</div></div></body></html>`;

test("every other source, page by page: title, number and issuing body as the page prints them", () => {
  const cases: [string, string, (string | null)[]][] = [
    [
      "AR-001",
      national("PODER EJECUTIVO", "Decreto 999/2026", "DECTO-2026-999-APN-PTE - Régimen de Ensayo. Modificación."),
      ["Decreto 999/2026. Régimen de Ensayo. Modificación.", "Decreto 999/2026", "阿根廷总统府"],
    ],
    // A law has its subject where the others have their body.
    [
      "AR-001",
      national("RÉGIMEN DE ENSAYO", "Ley 99999", "Disposiciones generales. Sancionada: Octubre 1 de 2026"),
      ["Ley 99999. RÉGIMEN DE ENSAYO. Disposiciones generales.", "Ley 99999", "阿根廷国会"],
    ],
    [
      "AR-001",
      national("MINISTERIO DE ECONOMÍA<br>SECRETARÍA DE MINERÍA", "Resolución 99/2026", "RESOL-2026-99-APN-SM#MEC"),
      ["Resolución 99/2026", "Resolución 99/2026", "阿根廷经济部矿业秘书处"],
    ],
    [
      "AR-001",
      national(
        "SECRETARÍA DE MINERÍA Y AGENCIA DE RECAUDACIÓN Y CONTROL ADUANERO",
        "Resolución Conjunta 9/2026",
        "RESFC-2026-9-APN-SM#MEC - Registro de ensayo.",
      ),
      ["Resolución Conjunta 9/2026. Registro de ensayo.", "Resolución Conjunta 9/2026", "阿根廷矿业秘书处、税务和海关局（ARCA）"],
    ],
    // A body the table does not know keeps its own name.
    [
      "AR-001",
      national("INSTITUTO NACIONAL DE ENSAYOS", "Disposición 9/2026", "DI-2026-9-APN-INE"),
      ["Disposición 9/2026", "Disposición 9/2026", "INSTITUTO NACIONAL DE ENSAYOS"],
    ],
    ["AR-010", santaCruz("LEY N° 9999", "CÓDIGO DE ENSAYO", "El Poder Legislativo"), ["LEY N° 9999. CÓDIGO DE ENSAYO", "LEY N° 9999", "圣克鲁斯省议会"]],
    [
      "AR-010",
      santaCruz("RESOLUCIÓN N° 99", "REGISTRO DE ENSAYO.", "Por ello:</div><div>EL MINISTRO DE ENERGÍA Y MINERÍA</div><div>R E S U E L V E :"),
      ["RESOLUCIÓN N° 99. REGISTRO DE ENSAYO.", "RESOLUCIÓN N° 99", "圣克鲁斯省能源和矿业部"],
    ],
    // A theme that is only a file number says nothing; the year of a decree is that of its date.
    ["AR-011", mendoza("(*) - SANCION 9999", "MINISTERIO DE ENSAYO", "<strong>Ley:</strong> 9999"), ["Ley 9999", "Ley 9999", "门多萨省议会"]],
    [
      "AR-011",
      mendoza("(*) - REGLAMENTO DE ENSAYO", "MINISTERIO DE ENERGÍA Y AMBIENTE", "<strong>Decreto:</strong> 999"),
      ["Decreto 999/2026. REGLAMENTO DE ENSAYO", "Decreto 999/2026", "门多萨省政府"],
    ],
    [
      "AR-011",
      mendoza("EX-2026-999-GDEMZA", "MINISTERIO DE ENERGÍA Y AMBIENTE", "<strong>Resolución:</strong> 99"),
      ["Resolución 99/2026", "Resolución 99/2026", "门多萨省能源和环境部"],
    ],
    ["AR-P02", portal("Régimen de ensayo", "LEY 9999"), ["LEY 9999. Régimen de ensayo", "LEY 9999", "卡塔马卡省议会"]],
    ["AR-P03", portal("Reglamentación de ensayo.", "DECRETO 99/2026"), ["DECRETO 99/2026. Reglamentación de ensayo.", "DECRETO 99/2026", "圣胡安省政府"]],
    // The portal belongs to a ministry of the nation, which is not said to have issued what a province did.
    ["AR-P02", portal("Registro de ensayo.", "RESOLUCION 99/2026"), ["RESOLUCION 99/2026. Registro de ensayo.", "RESOLUCION 99/2026", "卡塔马卡省政府"]],
    // A title the page breaks into lines is one run of words; a pause of its own stays.
    [
      "CN-005",
      '<span class="t"> 云南省试验厅关于印发<div>《云南省合成矿山 管理办法》的通知</div> </span><span class="t1"> 云试规〔2026〕9号 </span>',
      ["云南省试验厅关于印发《云南省合成矿山 管理办法》的通知", "云试规〔2026〕9号", "云南省试验厅"],
    ],
    [
      "CN-007",
      '<div class="detail"><h1>关于印发《合成矿产管理办法（试行）》的通知（新试资规〔2026〕9号）</h1></div><div id="NewsContent"><p>正文。</p><p>新疆维吾尔自治区试验厅</p><p>新疆维吾尔自治区合成局</p><p>2026年6月1日</p></div>',
      ["关于印发《合成矿产管理办法（试行）》的通知", "新试资规〔2026〕9号", "新疆维吾尔自治区试验厅、新疆维吾尔自治区合成局"],
    ],
    // Who forwards or prints another body's document is its issuer here; a title that opens with the verb names none.
    [
      "CN-005",
      '<span class="t">云南省试验厅办公室转发国家试验局关于合成矿山意见的通知</span><span class="t1">云试办发〔2026〕9号</span>',
      ["云南省试验厅办公室转发国家试验局关于合成矿山意见的通知", "云试办发〔2026〕9号", "云南省试验厅办公室"],
    ],
    [
      "CN-007",
      '<div class="detail"><h1>转发试验部关于合成矿产通知的通知</h1></div><div id="NewsContent"><p>正文。</p><p>新疆维吾尔自治区试验委</p><p>2026年6月1日</p></div>',
      ["转发试验部关于合成矿产通知的通知", null, "新疆维吾尔自治区试验委"],
    ],
    ["CN-010", survey("试验部关于规范合成矿权出让的通知", "<p>各单位：</p>"), ["试验部关于规范合成矿权出让的通知", null, "试验部"]],
    // The first verb of a title ends its issuer's name, whatever the name ends in; an answer to another body is not that body's.
    [
      "CN-010",
      survey("试验局合成调查中心关于转发试验局办公室关于合成检查通知的通知", "<p>各单位：</p>"),
      ["试验局合成调查中心关于转发试验局办公室关于合成检查通知的通知", null, "试验局合成调查中心"],
    ],
    ["CN-010", survey("对试验部关于合成矿权请示的复函", "<p>试验部：</p><p>试验院</p><p>2026年1月2日</p>"), ["对试验部关于合成矿权请示的复函", null, "试验院"]],
    ["CN-010", survey("试验部 合成总局联合印发《合成矿山目录》", "<p>各单位：</p>"), ["试验部 合成总局联合印发《合成矿山目录》", null, "试验部、合成总局"]],
    // What the site reprints is the legislature's or the government's, not the site's.
    [
      "CN-010",
      survey("中华人民共和国合成矿产法", "<p>（1999年1月2日第九届全国人民代表大会常务委员会第九次会议通过　2026年1月2日修订）</p>"),
      ["中华人民共和国合成矿产法", null, "全国人民代表大会常务委员会"],
    ],
    [
      "CN-010",
      survey("中华人民共和国合成矿山法", "<p>中华人民共和国主席令</p><p>第99号</p><p>第一条　为了试验。</p>"),
      ["中华人民共和国合成矿山法", null, "全国人民代表大会或其常务委员会"],
    ],
    ["CN-010", survey("中华人民共和国合成矿产法实施条例", "<p>第一条　为了试验。</p>"), ["中华人民共和国合成矿产法实施条例", null, "国务院"]],
    [
      "CN-010",
      survey("合成稀土管理条例", "<p>中华人民共和国国务院令</p><p>第999号</p><p>《合成稀土管理条例》已经通过，现予公布。</p>"),
      ["合成稀土管理条例", "国务院令第999号", "国务院"],
    ],
    [
      "CN-010",
      survey("合成矿产登记办法", "<p>（2020年1月2日试验部令第9号公布　根据2026年1月2日试验部令第99号修正）</p>"),
      ["合成矿产登记办法", "试验部令第9号", "试验部"],
    ],
    [
      "CN-010",
      survey("中华人民共和国合成矿山法实施条例", "<p>（1996年1月2日国务院批准　1996年1月30日试验部令第4号发布）</p>"),
      ["中华人民共和国合成矿山法实施条例", "试验部令第4号", "试验部"],
    ],
    ["CN-010", survey("中华人民共和国合成矿产登记办法", "<p>第一条　为了试验。</p>"), ["中华人民共和国合成矿产登记办法", null, "原文页面没有写明"]],
    // An order the text only cites is not its own; neither is a company in a table, nor a date inside a sentence.
    [
      "CN-010",
      survey("关于做好合成统计的通知", "<p>根据2026年1月2日试验部令第9号公布的《合成办法》，通知如下：</p>"),
      ["关于做好合成统计的通知", null, "原文页面没有写明"],
    ],
    [
      "CN-010",
      survey(
        "关于合成矿权注销名单的公告",
        "<table><tr><td>合成矿业有限公司</td><td>2026年3月1日</td></tr></table><p>（一）经试验院</p><p>2026年1月2日批准。</p><p>试验厅</p><p>2026年6月1日</p>",
      ),
      ["关于合成矿权注销名单的公告", null, "试验厅"],
    ],
    [
      "CN-010",
      survey("合成矿产管理办法", "<p>（2026年1月2日中华人民共和国试验部令第9号公布　自2026年3月1日起施行）</p>"),
      ["合成矿产管理办法", "试验部令第9号", "试验部"],
    ],
    [
      "CN-010",
      survey("关于合成矿种目录的公告", "<p>正文。</p><p>试验部</p><p>合成委员会</p><p>试制局</p><p>试用办</p><p>2026年1月2日</p>"),
      ["关于合成矿种目录的公告", null, "试验部、合成委员会、试制局等 4 部门"],
    ],
    [
      "CN-P02",
      mineSafety(
        "国家矿山安全监察局关于印发《合成矿山检查办法》的通知",
        "<p>国家矿山安全监察局关于印发</p><p>《合成矿山检查办法》的通知</p><p>矿安〔2026〕999号</p><p>各省级局：</p>",
      ),
      ["国家矿山安全监察局关于印发《合成矿山检查办法》的通知", "矿安〔2026〕999号", "国家矿山安全监察局"],
    ],
    [
      "CN-P02",
      mineSafety("国家矿山安全监察局公告（2026年 第9号）", "<p>正文。</p><p>国家矿山安全监察局</p><p>2026年1月2日</p>"),
      ["国家矿山安全监察局公告（2026年 第9号）", "国家矿山安全监察局公告2026年第9号", "国家矿山安全监察局"],
    ],
  ];
  for (const [id, html, expected] of cases) assert.deepEqual(facts(told(id, html)), expected, `${id}: ${expected[0]}`);

  // An order several ministries sign, and a rule whose last word is that of the office before today's.
  const order =
      '<div class="content_top_box"><ul><li><div><span>发布机关</span><i>生态环境部</i><i>、合成部</i></div><div><span>生成日期</span></div></li></ul></div>',
    rule = "<p>合成矿山处罚办法</p><p>（2007年1月2日试验局令第9号公布，2015年1月2日原试验总局令第99号修正）</p>";
  assert.equal(told("CN-004", order).authority, "生态环境部、合成部");
  assert.equal(told("CN-P01", `<div class="zhenwen_neir"><div class="TRS_Editor">${rule}</div></div>`).authority, "试验总局");
});

test("readers are sent to an address they can open: the published file a form's page links, else the official register", () => {
  const page = mendoza("(*) - SANCION 9999", "MINISTERIO DE ENSAYO", "<strong>Ley:</strong> 9999"),
    form = "https://portalgateway.mendoza.gov.ar/api/boe/detail?norma_edicto_id=1&numero=",
    law = told("AR-011", page, form);
  assert.equal(law.officialUrl, form, "the archive keeps the address it asked");
  assert.equal(law.link, "https://boe.mendoza.gov.ar/publico/pdf_pedido/0a1b");
  assert.equal(readerLink(law, form), law.link);
  assert.equal(told("AR-011", page.replace(/<a href.*?<\/a>/, ""), form).link, "https://www.mendoza.gob.ar/boletinoficial/", "nothing published is linked");
  // An annex only a form hands out is reached from the page of its document; one with an address of its own is linked itself.
  const act = told("AR-001", national("PODER EJECUTIVO", "Decreto 999/2026", "DECTO-2026-999-APN-PTE"));
  assert.equal(readerLink(act, "https://www.boletinoficial.gob.ar/pdf/download_anexo?nroAnexo=1"), URL_OF_PAGE);
  assert.equal(readerLink(act, "https://official.invalid/anexo.pdf"), "https://official.invalid/anexo.pdf");
});

test("a page without the places its source names is told of as the archive has it", () => {
  const plain = told("AR-011", '<div id="detail-sub-header">Tema: algo</div>');
  assert.deepEqual([plain.documentNumber, plain.authority, plain.issuer, plain.link], [null, "门多萨省政府公报处", "门多萨省政府公报处", URL_OF_PAGE]);
});

test("bodies are named in Chinese as in the hand-checked register, and never by half", () => {
  const known = new Map([
    ["PODER EJECUTIVO", "阿根廷总统府"],
    ["Honorable Congreso de la Nación", "阿根廷国会"],
    ["MINISTERIO DE ECONOMIA", "阿根廷经济部"],
    ["MINISTERIO DE ECONOMÍA SECRETARÍA DE MINERÍA", "阿根廷经济部矿业秘书处"],
    ["AGENCIA DE RECAUDACIÓN Y CONTROL ADUANERO", "阿根廷税务和海关局（ARCA）"],
    ["BANCO CENTRAL DE LA REPÚBLICA ARGENTINA", "阿根廷中央银行"],
  ]);
  const register = new Set(LAW_DOCUMENTS.map(({ authority }) => authority));
  for (const [printed, name] of known) {
    assert.equal(issuerNameZh(printed), name);
    assert.ok(register.has(name), `${name}: the register calls it otherwise now`);
  }
  assert.equal(issuerNameZh("MINISTERIO DE ECONOMÍA Y MINISTERIO DE ENSAYO"), null);
  assert.equal(issuerNameZh("Ministerio de Minería de la Provincia de Ensayo"), null);
});
