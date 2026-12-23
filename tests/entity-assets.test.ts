// The mines, projects and smelters of the entity library (packages/backend/src/pipeline/entities): which assets a title
// names, and which larger asset each belongs to. Built to miss rather than to mistake, so half of this file is about
// what must not be found: company names, business units, places and words that share a mine's spelling.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SEED_ASSETS } from "../packages/backend/src/pipeline/entities/asset-data.ts";
import { assetRoot, assetsNamed } from "../packages/backend/src/pipeline/entities/assets.ts";
import { impliedCountries } from "../packages/backend/src/pipeline/entities/implied.ts";
import { buildIndex, findHits, linkText } from "../packages/backend/src/pipeline/entities/link.ts";
import type { EntityRow, StatementRow } from "../packages/backend/src/pipeline/entities/model.ts";
import { companyName, renderNames } from "../packages/backend/src/pipeline/entities/names.ts";
import { aliasKey } from "../packages/backend/src/pipeline/entities/normalize.ts";
import { seedRows } from "../packages/backend/src/pipeline/entities/seed.ts";

const seed = seedRows();
const index = buildIndex(seed.entities, seed.statements, seed.relations);
const named = (text: string) => assetsNamed(index, text);

const asset = (id: string, extra: Partial<EntityRow> = {}): EntityRow => ({
  id,
  kind: "asset",
  nameZh: null,
  nameOriginal: id,
  showOriginal: true,
  origin: "admin",
  status: "active",
  mergedInto: null,
  ...extra,
});
const alias = (entityId: string, value: string, extra: Partial<StatementRow> = {}): StatementRow => ({
  entityId,
  property: "alias",
  value,
  scope: "text",
  lang: null,
  caseSensitive: false,
  origin: "admin",
  status: "active",
  ...extra,
});

test("every asset has its own id and spellings, and a public page that a person can open", () => {
  const ids = seed.entities.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, "an asset may not reuse a company's id");
  const owner = new Map<string, string>();
  for (const { id, aliases, source } of SEED_ASSETS) {
    assert.match(id, /^[a-z0-9][a-z0-9-]{1,62}$/, id);
    assert.equal(new URL(source).protocol, "https:", id);
    assert.ok(aliases.length > 0, id);
    for (const spec of aliases) {
      const key = aliasKey(typeof spec === "string" ? spec : spec.value);
      assert.ok(!owner.has(key), `${key}: ${owner.get(key)} and ${id}`);
      owner.set(key, id);
    }
  }
});

test("a title names its mines, projects and smelters, in Chinese and in the original spelling", () => {
  const cases: Array<[string, string[]]> = [
    ["英美资源（Anglo American）Los Bronces 铜矿停产十天，伦敦股价下跌 4,7%", ["los-bronces"]],
    ["力拓（Rio Tinto）投资29亿美元延长Kennecott铜矿寿命", ["kennecott"]],
    ["智利埃斯孔迪达铜矿劳资谈判达成协议，罢工风险解除", ["escondida"]],
    ["Codelco descarta cierre de la mina Chuquicamata", ["chuquicamata"]],
    ["Implats 将以 2.2 亿美元收购 Mimosa 50% 股权", ["mimosa"]],
    ["力拓从西芒杜发出首船运往欧洲的铁矿石", ["simandou"]],
    ["Los Azules与El Pachón或使Ruta 149日增近400辆卡车", ["los-azules", "el-pachon"]],
  ];
  for (const [title, ids] of cases) assert.deepEqual(named(title), ids, title);
  assert.equal(named("Whyalla Steelworks 出售进入最后阶段").length, 1, "a steelworks is an asset");
  assert.equal(named("Nyrstar 的 Port Pirie 冶炼厂首次发运锑金属").length, 1, "a smelter is an asset");
});

test("companies, business units and countries are not assets", () => {
  for (const title of [
    "第一量子（First Quantum）铜矿能否复产",
    "MinRes 拟分拆锂业务 LithCo",
    "巴拿马铜矿重启谈判",
    "力拓（Rio Tinto）以2.28亿美元增持McEwen Copper至35.4%",
    "刚果（金）延长钴出口禁令",
  ])
    assert.deepEqual(named(title), [], title);
});

test("a doubtful spelling counts only beside a mine word; a company word after any spelling makes it a company", () => {
  const ix = buildIndex([asset("candelaria"), asset("marimaca")], [alias("candelaria", "Candelaria", { scope: "anchored" }), alias("marimaca", "Marimaca")]);
  for (const text of ["Candelaria铜矿扩建", "mina Candelaria reanuda", "Candelaria copper mine restarts", "Candelaria（智利）铜矿扩建"])
    assert.deepEqual(assetsNamed(ix, text), ["candelaria"], text);
  for (const text of ["La Candelaria 街区举行游行", "Candelaria 当选议员"]) assert.deepEqual(assetsNamed(ix, text), [], text);
  assert.deepEqual(assetsNamed(ix, "Marimaca Copper Corp 完成融资"), []);
  assert.deepEqual(assetsNamed(ix, "Marimaca矿业完成融资"), []);
  assert.deepEqual(assetsNamed(ix, "Marimaca资源量上调"), ["marimaca"], "资源量 is what the mine holds, not a company");
  assert.deepEqual(assetsNamed(ix, "Marimaca Copper Corp 推进 Marimaca 项目"), ["marimaca"]);
  assert.deepEqual(assetsNamed(ix, "Marimacas 项目"), [], "whole words only");
});

test("the parts of one development share a root", () => {
  for (const title of ["必和必拓批准 Josemaría 建设", "Filo del Sol 矿床道路合同授标", "阿根廷Vicuña项目北通道道路建设合同授标"])
    assert.deepEqual(
      named(title).map((id) => assetRoot(index, id)),
      ["vicuna"],
      title,
    );
  assert.equal(assetRoot(index, "escondida"), "escondida", "an asset of its own is its own root");
  assert.equal(assetRoot(index, "no-such-asset"), null);
});

test("roots follow merges, skip retired assets and survive a cycle", () => {
  const rows = [asset("top"), asset("old", { mergedInto: "mid" }), asset("mid"), asset("part"), asset("gone", { status: "retired" }), asset("x"), asset("y")];
  const ix = buildIndex(
    rows,
    [],
    [
      { entityId: "part", kind: "part_of", targetId: "old" },
      { entityId: "mid", kind: "part_of", targetId: "top" },
      { entityId: "gone", kind: "part_of", targetId: "top" },
      { entityId: "x", kind: "part_of", targetId: "y" },
      { entityId: "y", kind: "part_of", targetId: "x" },
    ],
  );
  assert.equal(assetRoot(ix, "part"), "top");
  assert.equal(assetRoot(ix, "old"), "top");
  assert.equal(assetRoot(ix, "gone"), null);
  assert.ok(["x", "y"].includes(assetRoot(ix, "x")!));
});

test("the version changes with the catalogue and with nothing else", () => {
  const rows = [asset("a"), asset("b")];
  const spellings = [alias("a", "Alfa"), alias("b", "Beta")];
  const part = { entityId: "a", kind: "part_of" as const, targetId: "b" };
  const { assetVersion } = buildIndex(rows, spellings, []);
  assert.match(assetVersion, /^entity-assets-v1:[0-9a-f]{12}$/);
  assert.equal(buildIndex([...rows].reverse(), [...spellings].reverse()).assetVersion, assetVersion, "the order of rows does not matter");
  // A company's name decides too: "Alfa" inside "Alfa Holding" is the company, so the same text gets another answer.
  const withFirm = buildIndex([...rows, asset("firm", { kind: "company" })], [...spellings, alias("firm", "Alfa Fungurume Holding")]);
  const text = "Alfa Fungurume Holding signs";
  assert.notDeepEqual(assetsNamed(withFirm, text), assetsNamed(buildIndex(rows, spellings), text));
  assert.notEqual(withFirm.assetVersion, assetVersion);
  assert.notEqual(buildIndex(rows, [...spellings, alias("a", "Alpha")]).assetVersion, assetVersion);
  assert.notEqual(buildIndex(rows, spellings, [part]).assetVersion, assetVersion);
});

test("companies are found, and rendered under their one name, exactly as without the catalogue", () => {
  const companies = new Set(seed.entities.filter((e) => e.kind !== "asset").map((e) => e.id));
  const without = buildIndex(
    seed.entities.filter((e) => companies.has(e.id)),
    seed.statements.filter((s) => companies.has(s.entityId)),
  );
  for (const title of [
    "Codelco Andina controla posible derrame de relaves en río Blanco",
    "Zijin 巨龙铜矿投运70余台无人驾驶矿卡，Zijin Mining 称",
    "BHP 与 Lundin 批准 Josemaría 建设",
  ]) {
    const links = (ix: typeof index) =>
      linkText(ix, { title, body: "", language: null })
        .filter((l) => companies.has(l.entityId))
        .map(({ entityId, role, alias, hits }) => ({ entityId, role, alias, hits }));
    assert.ok(links(without).length > 0, title);
    assert.deepEqual(links(index), links(without), title);
    assert.equal(renderNames(index, title).text, renderNames(without, title).text, title);
  }
  assert.ok(named("Codelco Andina controla posible derrame").length === 1, "the division and its owner are both named");
  assert.equal(companyName(index, "Escondida"), null, "a mine has no company name");
});

test("a mine's name inside a company's longer name is the company's", () => {
  const ix = buildIndex(
    [asset("tenke"), asset("tenke-holding", { kind: "company" })],
    [alias("tenke", "Tenke"), alias("tenke-holding", "Tenke Fungurume Holding")],
  );
  assert.deepEqual(
    findHits(ix, "Tenke Fungurume Holding signs").map((h) => h.entityId),
    ["tenke-holding"],
  );
});

test("the structure step names companies only: an asset's role is read from the text", () => {
  const links = linkText(index, { title: "Glencore restarts Alumbrera early", body: "", language: "en", modelSubjects: ["glencore"] });
  assert.deepEqual(Object.fromEntries(links.map((l) => [l.entityId, l.role])), { glencore: "subject", alumbrera: "subject" });
});

/** Which countries an article involves without naming them (implied.ts); see the last four tests. */
const library = { index, relations: seed.relations };
const countries = (text: string) => impliedCountries(library, text).map((c) => c.country);

test("the three links the holdout set missed for want of a register are found, each with its reason", () => {
  // Shortened from the published items; the country is in none of them by name.
  const [serbia] = impliedCountries(library, "公司自主研发的环集烟气智能控制系统已在塞紫铜TIR冶炼厂推广应用。");
  assert.equal(serbia?.country, "RS");
  assert.equal(serbia?.because.kind, "asset");
  const filoSur = impliedCountries(library, "收购 Filo Sur 项目 1.5% 权益金。交易尚待包括 TSX Venture Exchange 在内的常规监管批准。");
  assert.deepEqual(
    filoSur.map((c) => [c.country, c.region, c.because.kind]),
    [
      ["AR", "AR-J", "asset"],
      ["CA", null, "exchange_approval"],
    ],
  );
  assert.deepEqual(countries("Centurion Minerals Ltd.（TSXV: CTN）签署最终协议。交易尚待 TSX Venture Exchange 批准。"), ["CA"]);
});

test("approval is read in either order and in the source's language", () => {
  for (const text of [
    "The transaction is subject to the approval of the TSX Venture Exchange.",
    "Closing remains subject to TSXV approval.",
    "La transacción está sujeta a la aprobación de la TSX Venture Exchange.",
    "本次配售须经多伦多证券交易所批准。",
    "It requires the approval of shareholders and the Toronto Stock Exchange.",
    "Sujeto a la aprobación de los accionistas y de la TSXV.",
    "尚待包括 TSX Venture Exchange 在内的常规监管批准",
    "获 TSXV 有条件上市批准",
  ])
    assert.deepEqual(countries(text), ["CA"], text);
  assert.deepEqual(countries("分拆上市已获香港联交所批准"), ["HK"]);
});

test("a listing, a ticker or somebody else's approval ties nobody to an exchange's country", () => {
  for (const text of [
    "Centurion Minerals Ltd.（TSXV: CTN）公布钻探结果",
    "公司获环保部门批准扩建，股票在 TSX Venture Exchange 上涨 5%",
    "The mine received approval (ASX: BHP) from regulators",
    "该项目尚待环境许可。公司在澳交所上市。",
    "The company received environmental approval and its shares trade on ASX.",
    "It announced approval of its mine plan by regulators in a statement to the ASX.",
    "After approval of the permit by the state its shares on ASX rose.",
    "公司获得融资，在澳交所上市，扩建待环保部门批准",
    "公司获注资后在澳交所上市并等政府批准",
  ])
    assert.deepEqual(countries(text), [], text);
});

test("a part without a place of its own takes the larger asset's", () => {
  const relations = seed.relations.filter((r) => !(r.entityId === "josemaria" && r.kind === "located_in"));
  const [place] = impliedCountries({ ...library, relations }, "Josemaría 建设获批");
  assert.equal(place?.region, "AR-J");
});
