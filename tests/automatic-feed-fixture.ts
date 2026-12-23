// SELF_AUTHORED protocol fixtures, not recorded news or model-quality/production evidence.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { Reply, stub } from "./setup.ts";
import { scoreAxes } from "./score-axes.ts";

export const FEED_CASES = [
  { marker: "AUTO_PASS", title: "合成铜矿选矿试验公告", label: "PASS" },
  { marker: "AUTO_BLOCK", title: "合成独立煤矿生产公告", label: "BLOCK" },
  { marker: "AUTO_UNKNOWN", title: "合成矿企活动信息待核实", label: "UNKNOWN" },
] as const;
/** When the fixture's news came out: long ago, yet inside the twelve months a source's first import takes. */
export const FEED_PUBLISHED_AT = new Date(new Date().setUTCHours(0, 0, 0, 0) - 180 * 86400_000);
export const authoredTitle = (marker: string) => `合成模型处理标题 ${marker}`;
export const authoredSummary = (marker: string) => `合成模型导读 ${marker}：仅用于验证自动处理接口，不代表真实新闻或质量评价。`;

/** Real loopback HTTP at both boundaries; the worker still parses RSS and invokes its model adapter. */
export interface FeedCase {
  marker: string;
  title: string;
  label: "PASS" | "BLOCK" | "UNKNOWN";
  body?: string;
  score?: number;
}
export async function automaticFeedFixture(
  options: { samples?: readonly FeedCase[]; publishedAt?: string; translate?: (marker: string, text: string) => Promise<unknown> } = {},
) {
  const samples: readonly FeedCase[] = options.samples ?? FEED_CASES;
  const feedRequests: string[] = [];
  // A path of its own: a freed port can be handed out again, and the same address would be the same source.
  const feedPath = `/${randomUUID()}/feed.xml`;
  const calls: { marker: string; step: string; user: string }[] = [];
  const feed = createServer((req, res) => {
    if (req.url === "/robots.txt") {
      res.setHeader("content-type", "text/plain");
      return res.end("User-agent: *\nAllow: /\n");
    }
    feedRequests.push(req.url ?? "");
    if (req.url !== feedPath) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader("content-type", "application/rss+xml; charset=utf-8");
    res.end(
      '<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>' +
        samples
          .map(({ marker, title, body: supplied }) => {
            const body = supplied ?? `${marker}：${title}。这段材料是自编采集夹具，只验证接口、正文保存和范围状态的传播，不是生产内容。`.repeat(6);
            return (
              `<item><title>${title} ${marker}</title><link>https://example.invalid/${marker}</link>` +
              `<pubDate>${options.publishedAt ?? FEED_PUBLISHED_AT.toUTCString()}</pubDate><content:encoded><![CDATA[<p>${body}</p>]]></content:encoded></item>`
            );
          })
          .join("") +
        "</channel></rss>",
    );
  });
  feed.listen(0, "127.0.0.1");
  await once(feed, "listening");
  const closeFeed = () =>
    new Promise<void>((resolve) => {
      feed.closeAllConnections();
      feed.close(() => resolve());
    });
  try {
    // TASK-0711: consecutive blocks may come as one batch; each block gets the answer it would get alone.
    const translateRequest = async (marker: string, input: { text?: string; texts?: string[] }) => {
      if (!Array.isArray(input.texts)) return options.translate?.(marker, input.text ?? "");
      const answers = await Promise.all(input.texts.map((text) => options.translate?.(marker, text)));
      return { texts: answers.map((answer) => (answer as { text: string }).text) };
    };
    const provider = await stub(async (_hit, req) => {
      const body = JSON.parse(req.body) as { messages: { role: string; content: string }[] };
      const system = body.messages.find((m) => m.role === "system")?.content ?? "";
      const user = body.messages.at(-1)!.content;
      const sample = samples.find(({ marker }) => user.includes(marker));
      const step = system.includes("矿业新闻译者")
        ? "translate"
        : system.includes("范围预筛")
          ? "prefilter"
          : system.includes("事件注意力评分器")
            ? "score"
            : system.includes("资料结构化助手")
              ? "structure"
              : system.includes("内容理解编辑")
                ? "understand"
                : system.includes("新闻事件编辑")
                  ? "group"
                  : !system
                    ? "summarize"
                    : "unexpected";
      calls.push({ marker: sample?.marker ?? "missing", step, user });
      if (!sample || step === "unexpected" || req.url !== "/v1/chat/completions") return new Reply(400, { error: "unexpected fixture request" });
      const result =
        step === "translate"
          ? await translateRequest(sample.marker, JSON.parse(user) as { text?: string; texts?: string[] })
          : step === "prefilter"
            ? { label: sample.label, reason: "合成预筛结果，不评价模型分类质量" }
            : step === "score"
              ? scoreAxes(sample.score ?? 30)
              : step === "structure"
                ? { category: null, tags: [], subjects: [], scope: "single", fact: null }
                : step === "group"
                  ? {
                      query: "合成独立项目消息",
                      queryScope: "single",
                      selection: { addsValue: true, reason: "不同合成项目的独立消息" },
                      decisions: [...user.matchAll(/【候选 (C\d+)】/g)].map((match) => ({
                        id: match[1],
                        relation: "UNRELATED",
                        confidence: 1,
                        note: "合成材料来自不同项目",
                      })),
                    }
                  : step === "understand"
                    ? {
                        itemType: "policy_regulation",
                        authorRole: "principal",
                        tags: [],
                        editorialJudgment: "合成判断",
                        titleZh: authoredTitle(sample.marker),
                        summaryZh: authoredSummary(sample.marker),
                      }
                    : `title_zh: ${authoredTitle(sample.marker)}\nsummary_zh: ${authoredSummary(sample.marker)}`;
      return {
        id: `fixture-${calls.length}`,
        choices: [{ message: { content: typeof result === "string" ? result : JSON.stringify(result) } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      };
    });
    return {
      feedUrl: `http://127.0.0.1:${(feed.address() as { port: number }).port}${feedPath}`,
      providerUrl: provider.url,
      feedRequests,
      calls,
      async close() {
        await provider.close();
        await closeFeed();
      },
    };
  } catch (error) {
    await closeFeed();
    throw error;
  }
}
