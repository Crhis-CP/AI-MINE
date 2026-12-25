// RSS routes. Unknown query parameters are accepted and never change content; country and metal (TASK-1012) narrow
// the three item feeds (/feed.xml, /feed/all.xml, /feed/full.xml) with the daily brief's codes, and a value outside
// them is a 400 rather than an unfiltered feed. An empty value is no filter; case and repeated parameters are forgiven.
// The category feeds keep ignoring both, like any other query parameter.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { RSS_CACHE_CONTROL } from "@amp/contracts/http-policy";
import { dailyFeed, policyFeed, isFeedCategory, itemFeed, type FeedFilter, type ItemFeedKind } from "@amp/backend/publication/feeds";
import { isBriefCountry } from "@amp/backend/publication/llms";
import type { AgentMetal } from "@amp/contracts/agent-brief";
import { AgentBriefQuery, agentList } from "@amp/contracts/http/agent";
import { requestNotice } from "@amp/backend/modules";
import { applyPublicHeaders, sendTextWithEtag } from "../http/respond.ts";

async function sendFeed(req: FastifyRequest, reply: FastifyReply, xml: string, cacheControl = RSS_CACHE_CONTROL) {
  applyPublicHeaders(reply, { cors: false });
  return sendTextWithEtag(req, reply, xml, { etagPrefix: "rss", cacheControl, contentType: "application/rss+xml; charset=utf-8" });
}

function feedError(reply: FastifyReply) {
  return reply.code(503).header("Retry-After", "60").header("Cache-Control", "no-store").type("text/plain; charset=utf-8").send("Feed temporarily unavailable");
}

const FeedFilterQuery = AgentBriefQuery.pick({ country: true, metal: true });
/** undefined: a country or metal that is not one of the brief's codes. */
function feedFilter(req: FastifyRequest): FeedFilter | null | undefined {
  const raw = req.query as Record<string, unknown>;
  const value = (v: unknown, upper: boolean) => {
    const text = (Array.isArray(v) ? v.join(",") : typeof v === "string" ? v : "").replace(/\s+/g, "");
    return text ? (upper ? text.toUpperCase() : text.toLowerCase()) : undefined;
  };
  const country = value(raw.country, true),
    metal = value(raw.metal, false);
  if (country === undefined && metal === undefined) return null;
  const parsed = FeedFilterQuery.safeParse({ country, metal });
  if (!parsed.success) return undefined;
  const countries = agentList(parsed.data.country);
  return countries.every(isBriefCountry) ? { countries, metals: agentList(parsed.data.metal) as AgentMetal[] } : undefined;
}

export function registerFeeds(app: FastifyInstance) {
  // A preflight gets 204 and the allowed methods; feeds send no CORS headers.
  for (const url of [
    "/feed.xml",
    "/feed/full.xml",
    "/feed/all.xml",
    "/feed/daily.xml",
    "/feed/policies.xml",
    "/feed/category/:file",
    "/feed/full/category/:file",
  ]) {
    app.options(url, async (_req, reply) => reply.code(204).header("Allow", "GET, HEAD, OPTIONS").send());
  }
  const item = (kind: ItemFeedKind) => async (req: FastifyRequest, reply: FastifyReply) => {
    const filter = feedFilter(req);
    if (filter === undefined)
      return reply.code(400).header("Cache-Control", "no-store").type("text/plain; charset=utf-8").send("Unknown country or metal code; see /skill.md");
    try {
      const path = kind === "all" ? "/feed/all.xml" : kind === "selected-full" ? "/feed/full.xml" : "/feed.xml";
      const notice = requestNotice("feed", req, path);
      return await sendFeed(req, reply, await itemFeed(kind, null, undefined, notice, filter), notice ? "private, no-store" : RSS_CACHE_CONTROL);
    } catch (error) {
      req.log.error({ err: error }, "feed error");
      return feedError(reply);
    }
  };
  app.get("/feed.xml", item("selected"));
  app.get("/feed/full.xml", item("selected-full"));
  app.get("/feed/all.xml", item("all"));
  app.get("/feed/policies.xml", async (req, reply) => {
    try {
      const notice = requestNotice("feed", req, "/feed/policies.xml");
      return await sendFeed(req, reply, await policyFeed(notice), notice ? "private, no-store" : RSS_CACHE_CONTROL);
    } catch (error) {
      req.log.error({ err: error }, "policy feed error");
      return feedError(reply);
    }
  });
  app.get("/feed/daily.xml", async (req, reply) => {
    try {
      const notice = requestNotice("feed", req, "/feed/daily.xml");
      return await sendFeed(req, reply, await dailyFeed(notice), notice ? "private, no-store" : RSS_CACHE_CONTROL);
    } catch (error) {
      req.log.error({ err: error }, "feed error");
      return feedError(reply);
    }
  });
  for (const full of [false, true]) {
    app.get(full ? "/feed/full/category/:file" : "/feed/category/:file", async (req, reply) => {
      const file = (req.params as { file: string }).file;
      const slug = file.replace(/\.xml$/, "");
      if (!file.endsWith(".xml") || !isFeedCategory(slug)) return reply.code(404).type("text/plain; charset=utf-8").send("Not found");
      try {
        const notice = requestNotice("feed", req, `${full ? "/feed/full/category/" : "/feed/category/"}${slug}.xml`);
        return await sendFeed(
          req,
          reply,
          await itemFeed(full ? "selected-full" : "selected", slug, undefined, notice),
          notice ? "private, no-store" : RSS_CACHE_CONTROL,
        );
      } catch (error) {
        req.log.error({ err: error }, "feed error");
        return feedError(reply);
      }
    });
  }
}
