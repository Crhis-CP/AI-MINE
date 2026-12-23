import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterContextProvider, RouterProvider } from "react-router";
import { createServer } from "vite";

const file = (value: string) => fileURLToPath(new URL(value, import.meta.url));
const server = await createServer({
  configFile: false,
  server: { middlewareMode: true },
  appType: "custom",
  resolve: { alias: { "./group.css": file("../app/public.css") } },
});
after(() => server.close());
const { WEB_MODULES } = await server.ssrLoadModule(file("../../../site/modules/web.ts"));
WEB_MODULES.push({
  name: "fixture-reader",
  root: { documentHeaders: (request: Request) => ({ "X-Module-Path": new URL(request.url).pathname }) },
  sidebar: { section: "合成扩展导航", items: [{ to: "/fixture-side", label: "合成侧栏入口", icon: () => null }] },
  tools: [{ to: "/fixture-tool", label: "合成工具入口", icon: null }],
  starredImports: [{ label: "合成收藏导入", run: async () => ({ ok: false, text: "未完成" }) }],
});
after(() => WEB_MODULES.pop());

test("installed reader additions reach their existing page consumers without replacing core entries", async (t) => {
  const { loader } = await server.ssrLoadModule(file("../app/root.tsx"));
  assert.deepEqual(Object.keys(loader()), ["release"], "module request context must not leak into response headers or loader data");
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(new URL(String(input)).pathname, "/api/site/meta");
    seen.push(new Headers(init?.headers).get("X-Module-Path") ?? "");
    return Response.json({ changelogVersion: "fixture-version" });
  });
  const { loader: metaLoader } = await server.ssrLoadModule(file("../app/routes/public-layout.tsx"));
  // An API answer without run-time filing numbers keeps the update mark and shows no numbers.
  // A data request reads no content versions (TASK-0679 R1): the layout carries none.
  assert.deepEqual(await metaLoader({ request: new Request("https://example.invalid/more"), context: new RouterContextProvider() }), {
    changelogVersion: "fixture-version",
    filings: { icp: null, publicSecurity: null, newsLicense: null },
    contentVersion: null,
  });
  assert.deepEqual(seen, ["/more"], "metadata request receives the module's document context");
  const { CONTENT_NAV, MORE_NAV } = await server.ssrLoadModule(file("../app/components/shell/nav.ts"));
  assert.ok(MORE_NAV.some((group: { title: string }) => group.title === "合成扩展导航"));
  assert.ok(CONTENT_NAV.some((item: { to: string }) => item.to === "/daily"));
  const render = (element: ReactElement) => {
    const router = createMemoryRouter([{ path: "/", element }]);
    try {
      return renderToStaticMarkup(createElement(RouterProvider, { router }));
    } finally {
      router.dispose();
    }
  };
  const { MoreMenu } = await server.ssrLoadModule(file("../app/components/shell/MoreMenu.tsx"));
  const phone = render(createElement(MoreMenu, { phone: true }));
  assert.match(phone, /href="\/fixture-side"[^>]*>.*合成侧栏入口/);
  assert.match(phone, /href="\/fixture-tool"[^>]*>.*合成工具入口/);
  assert.match(phone, /href="\/topics"/, "a section without a tab is in the phone's menu");
  assert.doesNotMatch(phone, /href="\/metals"/, "one with a tab is not, though its module names it as a tool too");
  const wide = render(createElement(MoreMenu));
  assert.match(wide, /href="\/fixture-side"/);
  assert.doesNotMatch(wide, /href="\/topics"/, "the header row has it");
  const { default: Starred } = await server.ssrLoadModule(file("../app/routes/starred.tsx"));
  const starred = render(createElement(Starred));
  assert.match(starred, /合成收藏导入/);
  assert.match(starred, /导出收藏与已读记录/);
});
