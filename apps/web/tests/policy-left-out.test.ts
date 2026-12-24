import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: "custom" });
after(() => server.close());
const { LeftOut } = await server.ssrLoadModule(fileURLToPath(new URL("../../../modules/policy/web/admin/policies.tsx", import.meta.url)));
const reading = { id: "pol_example", status: "verified", finished_at: "2026-11-20T01:00:00.000Z", models: ["example-model"], kept: 4, unread: [], dropped: [] };
const render = (more: object) => renderToStaticMarkup(createElement(LeftOut, { ...reading, ...more }));

test("what was left out of an interpretation is told with its reason, and never as something the original does not say", () => {
  const html = render({
    unread: ["第3条到第5条"],
    dropped: [
      { item: "矿业公司：每年报告", reason: "核对没有通过（原文另有条件或范围）：只限有开采许可的" },
      { item: "矿业公司：每年报告", reason: "核对没有通过（原文另有条件或范围）：只限有开采许可的" },
      { item: "登记费 5 万元", reason: "所引的原文里没有这个数" },
    ],
  });
  assert.match(html, /不等于原文没有写/);
  assert.match(html, /没能解读的部分：第3条到第5条/);
  assert.match(html, /登记费 5 万元<\/span>.*原因：所引的原文里没有这个数/);
  assert.equal(html.match(/每年报告/g)!.length, 1);
  assert.match(html, /example-model/);
  assert.doesNotMatch(render({}), /原文没有写|没能解读/);
  assert.match(render({ status: "failed" }), /读者只看到基本信息/);
});
