import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: "custom" });
after(() => server.close());
const detail = await server.ssrLoadModule(fileURLToPath(new URL("../reader/routes/topic.tsx", import.meta.url)));
const { BrandMark } = await server.ssrLoadModule(fileURLToPath(new URL("../reader/lists/BrandMark.tsx", import.meta.url)));
const topic = {
  slug: "fixture",
  name: "合成矿企",
  group: "company",
  definition: "说明",
  total: 1,
  recent: 1,
  indexable: false,
  latestAt: null,
  basis: "all",
  brand: { src: null, monogram: "合", raster: false },
};
function render(route: typeof detail, data: unknown) {
  const router = createMemoryRouter([{ id: "page", path: "*", element: createElement(route.default) }], {
    initialEntries: ["/topics/fixture"],
    hydrationData: { loaderData: { page: data } },
  });
  try {
    return renderToStaticMarkup(createElement(RouterProvider, { router }));
  } finally {
    router.dispose();
  }
}

test("a topic page draws its text mark without asking for an image", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    assert.equal(init?.method ?? "GET", "GET");
    const pathname = new URL(String(input)).pathname;
    if (pathname === "/api/site/topics/fixture") return Response.json({ topic: { ...topic, related: [] }, items: [], page: 1, pageCount: 1 });
    assert.equal(pathname, "/api/site/pool");
    return Response.json({
      filters: { channel: "all", category: null, tag: null, q: null, tab: "time" },
      items: [],
      page: 1,
      pageCount: 1,
      total: 1,
      todayCount: 0,
      freshness: "2026-10-25T00:00:00Z",
      generatedAt: "2026-10-25T00:00:00Z",
      facets: { sources: [], minerals: [] },
    });
  });
  const request = new Request("https://reader.invalid/topics/fixture");
  const html = render(detail, await detail.loader({ request, params: { slug: "fixture" } }));
  assert.match(html, /aria-hidden="true"[^>]*>合<\/span>/);
  assert.match(html, /合成矿企/);
  assert.doesNotMatch(html, /<img/);
});

test("local artwork sits on white, and only a drawing keeps it at night", () => {
  const mark = (src: string, raster = false) => renderToStaticMarkup(createElement(BrandMark, { brand: { src, monogram: "合", raster } }));
  assert.match(mark("/assets/owned-light.svg"), /dark:bg-white\/95/);
  assert.doesNotMatch(mark("/assets/owned-photo.png", true), /dark:bg-white\/95/);
  assert.match(mark("/assets/owned-light.svg"), /alt="" loading="lazy" decoding="async"/);
});
