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
function render(route: typeof detail, { data }: { data: unknown }) {
  const router = createMemoryRouter([{ id: "page", path: "*", element: createElement(route.default, { loaderData: data }) }], {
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
    assert.equal(pathname, "/api/v3/feed");
    return Response.json({
      content_version: "1",
      generated_at: "2026-10-25T00:00:00Z",
      cards: [],
      page: 1,
      page_count: 1,
      total: 0,
      today_count: 0,
      report_total: 0,
      facets: { sources: [], minerals: [] },
      freshness: "2026-10-25T00:00:00Z",
    });
  });
  const request = new Request("https://reader.invalid/topics/fixture");
  const html = render(detail, await detail.loader({ request, params: { slug: "fixture" } }));
  assert.match(html, /aria-hidden="true"[^>]*>合<\/span>/);
  assert.match(html, /合成矿企/);
  assert.doesNotMatch(html, /<img/);
});
