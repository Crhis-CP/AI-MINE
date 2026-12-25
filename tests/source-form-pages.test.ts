// Lists and pages an official site hands out in more than one step: a gazette whose first page only names the current
// issue and whose index and notices answer a posted form (Mendoza), a file wrapped as base64 in JSON (the Argentine
// national gazette), a law portal that keeps its lists by year and by kind. The structure is the sites', the text made up.
import "./setup.ts";
import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { config } from "@amp/backend/config";
import { guardedFetch } from "@amp/backend/lib/http-fetch";
import { sourceDateConfigHash, unsupportedConfig } from "@amp/backend/sources/config-keys";
import { fetchDetail, fetchWebList, fetchWebListConditional } from "@amp/backend/sources/web-list";
import { throughForms } from "@amp/backend/sources/form-address";

const item = (id: string, date: string, version: string, label: string) =>
  `<li class="list-group-item"><strong>Tema:</strong>
    <a class="boe-detail" href="javascript:void(0);" data-type="norma" data-id="${id}" data-fecha="${date}" data-version="${version}">EX-${id}</a>
    <br><strong>${label}</strong></li>`;
const INDEX = `<div id="boe-body"><h2>DECRETOS</h2><ul>${item("336374", "2031-12-01", "2", "Decreto Nro. 2707")}${item("336376", "2031-12-02", "2", "Decreto Nro. 2708")}
  <li class="list-group-item"><a class="boe-detail" href="javascript:void(0);" data-id="1">sin fecha</a></li></ul></div>`;
const row = (slug: string, date: string) =>
  `<tr><td data-label="Normativa"><a href="/normativa/provincial/${slug}">Ley 1</a></td><td><time datetime="${date}">${date}</time></td></tr>`;
const table = (...rows: string[]) => `<table><tbody>${rows.join("")}</tbody></table>`;
const year = new Date().getUTCFullYear();

const posted: string[] = [];
let issue = '<div id="boe-header" data-boe-date="22/12/2031" data-boe-nro="32742"></div>';
let lists: Record<string, string> = {};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url!, "http://local");
  let body = "";
  for await (const chunk of req) body += chunk;
  const answer = (status: number, text: string, type = "text/html; charset=utf-8") => res.writeHead(status, { "content-type": type }).end(text);
  if (req.method === "POST") {
    posted.push(`${url.pathname} ${req.headers["content-type"]} ${body}`);
    if (url.pathname === "/index") return answer(body === "fecha=2031-12-22&numero=32742" ? 201 : 400, INDEX);
    if (url.pathname === "/detail") return answer(201, `<main><h1>Decreto ${new URLSearchParams(body).get("id")}</h1></main>`);
    if (url.pathname === "/annex") {
      const file = body === "id=7" ? { pdf: Buffer.from("%PDF-1.4 anexo").toString("base64") } : { error: "no existe" };
      return answer(200, JSON.stringify(file), "application/json");
    }
    if (url.pathname === "/moved") return res.writeHead(302, { location: "/current" }).end();
  }
  if (url.pathname === "/current") return answer(200, issue);
  if (url.pathname === "/normativa") return answer(200, lists[`${url.searchParams.get("tipo")}-${url.searchParams.get("sancion")}`] ?? table());
  return answer(404, "");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
config.allowPrivateNetworkFetch = true;
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

const source = (config: Record<string, unknown>) => ({ id: "test-forms", kind: "web_list", lane: "policy", config }) as never;
const gazette = {
  url: `${base}/current`,
  forms: [{ url: `${base}/index` }, { url: `${base}/detail` }],
  listAddress: {
    pattern: 'data-boe-date="(?<published>(?<d>\\d{2})/(?<m>\\d{2})/(?<y>\\d{4}))"\\s+data-boe-nro="(?<nro>\\d+)"',
    url: `${base}/index?fecha={y}-{m}-{d}&numero={nro}`,
  },
  itemSelector: "li.list-group-item",
  linkSelector: "a.boe-detail",
  titleSelector: "li.list-group-item",
  linkTemplate: `${base}/detail?id={data-id}&desde={data-fecha}&hasta=&tipo={data-version}`,
  language: "es",
  sourceDate: { format: "declared", formatPattern: "DD/MM/YYYY", language: "es" },
};
const portal = {
  url: `${base}/normativa?tipo=leyes&sancion={year}`,
  alsoUrls: [`${base}/normativa?tipo=leyes&sancion={lastYear}`, `${base}/normativa?tipo=decretos&sancion={year}`],
  itemSelector: "table tbody tr",
  linkSelector: "td a[href]",
  linkTemplate: "{href}/actualizacion",
  publishedAtSelector: "time[datetime]",
};

test("a gazette's first page names the issue; its index and notices are read by posting their address", async () => {
  assert.deepEqual(unsupportedConfig("web_list", gazette), []);
  posted.length = 0;
  const items = await fetchWebList(source(gazette));
  assert.deepEqual(posted, ["/index application/x-www-form-urlencoded fecha=2031-12-22&numero=32742"]);
  // The entry that lacks what its address is made of is left out; the others carry the issue's date, not the decree's own.
  assert.deepEqual(
    items.map((entry) => [entry.url, entry.sourceDateObservation?.raw, entry.sourceDateObservation && entry.title.replace(/\s+/g, " ")]),
    [
      [`${base}/detail?id=336374&desde=2031-12-01&hasta=&tipo=2`, "22/12/2031", "Tema: EX-336374 Decreto Nro. 2707"],
      [`${base}/detail?id=336376&desde=2031-12-02&hasta=&tipo=2`, "22/12/2031", "Tema: EX-336376 Decreto Nro. 2708"],
    ],
  );
  const notice = await fetchDetail(items[0]!.url, source({ ...gazette, detail: { titleSelector: "h1" } }), { date: false, title: true, summary: false });
  assert.equal(notice.title, "Decreto 336374");
});

test("a first page that names no issue fails the run", async () => {
  const before = issue;
  issue = "<p>En este momento el servicio no está disponible</p>";
  await assert.rejects(fetchWebList(source(gazette)), /names no list/);
  issue = before;
});

test("a file inside JSON is taken out and held to the limit; an answer without it is a failed read", async () => {
  const get = throughForms({ forms: [{ url: `${base}/annex`, file: { field: "pdf", mediaType: "application/pdf" } }, { url: `${base}/moved` }] }, guardedFetch);
  const annex = await get(`${base}/annex?id=7`, { maxBytes: 100 });
  assert.deepEqual(
    [annex.status, annex.url, annex.headers.get("content-type"), annex.body.toString()],
    [200, `${base}/annex?id=7`, "application/pdf", "%PDF-1.4 anexo"],
  );
  assert.equal((await get(`${base}/annex?id=8`, {})).status, 502);
  await assert.rejects(get(`${base}/annex?id=7`, { maxBytes: 5 }), /^Error: Response too large/);
  // A form that leads elsewhere does not pass for the page asked for; an address without fields is an ordinary page.
  assert.equal((await get(`${base}/moved?a=1`, { maxRedirects: 1 })).url, `${base}/current`);
  assert.equal((await get(`${base}/annex`, {})).status, 404);
});

test("lists kept by year and kind are read together; an empty one is passed over unless all are", async () => {
  assert.deepEqual(unsupportedConfig("web_list", portal), []);
  lists = {
    [`leyes-${year - 1}`]: table(row("ley-5", "2031-12-20"), row("ley-4", "2031-12-10")),
    [`decretos-${year}`]: table(row("decreto-9", "2032-01-05"), row("ley-5", "2031-12-20")),
  };
  const { candidates, notModified } = await fetchWebListConditional(source(portal), null);
  assert.equal(notModified, false);
  assert.deepEqual(
    candidates.map((entry) => [entry.url, entry.sourceDateObservation?.raw]),
    [
      [`${base}/normativa/provincial/ley-5/actualizacion`, "2031-12-20"],
      [`${base}/normativa/provincial/ley-4/actualizacion`, "2031-12-10"],
      [`${base}/normativa/provincial/decreto-9/actualizacion`, "2032-01-05"],
    ],
  );
  lists = {};
  await assert.rejects(fetchWebList(source(portal)), /no items matched \(html\)/);
});

test("settings that would be ignored or cannot work are refused; a source without them keeps its date identity", () => {
  const refused = (change: Record<string, unknown>) => unsupportedConfig("web_list", { ...gazette, ...change });
  assert.deepEqual(refused({ listAddress: { ...gazette.listAddress, url: `${base}/index?fecha={day}` } }), ["listAddress"]);
  assert.deepEqual(refused({ listAddress: { ...gazette.listAddress, pattern: "(?<nro>" } }), ["listAddress"]);
  assert.deepEqual(refused({ forms: [{ url: `${base}/index?fecha=1` }] }), ["forms"]);
  assert.deepEqual(refused({ linkTemplate: `${base}/detail` }), ["linkTemplate"]);
  assert.deepEqual(refused({ alsoUrls: ["/normativa"] }), ["alsoUrls"]);
  assert.deepEqual(unsupportedConfig("web_list", { ...portal, parseMode: "markdown" }), ["alsoUrls+markdown", "linkTemplate+markdown"]);
  assert.deepEqual(unsupportedConfig("rss", { feedUrl: `${base}/feed`, forms: gazette.forms }), ["forms"]);
  const { linkTemplate: _, ...plain } = gazette;
  assert.notEqual(sourceDateConfigHash("web_list", gazette), sourceDateConfigHash("web_list", plain));
  const annexes = [...gazette.forms, { url: `${base}/annex`, file: { field: "pdf", mediaType: "application/pdf" } }];
  assert.equal(sourceDateConfigHash("web_list", { ...gazette, forms: annexes }), sourceDateConfigHash("web_list", gazette), "a form says nothing of dates");
});
