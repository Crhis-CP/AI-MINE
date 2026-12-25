// The API's use of kept answers (packages/contracts/src/kept-answers.ts): every public reading that is the same for
// everyone who asks at that address.
import type { FastifyInstance, FastifyRequest } from "fastify";
import { type Answer, keptAnswers } from "@amp/contracts/kept-answers";
import { etagMatches } from "@amp/backend/http";
import { serverModules } from "@amp/backend/modules";
import { publicReadVersion } from "@amp/backend/publication/availability";

const KEPT =
  /^(?:\/api\/v[13]\/|\/feed(?:\.xml$|\/)|\/api\/site\/(?:timeline|pool|jurisdictions|news-map|hot|topics|topics\/.+|reports\/.+|stories\/.+|groups\/.+|report-groups\/.+|items\/[^/]+(?:\/original)?)$)/;

export function keepPublicAnswers(app: FastifyInstance) {
  const ask = keptAnswers({ version: () => publicReadVersion(), ms: 15_000, bytes: 16 * 1024 * 1024 });
  const mine = new WeakMap<FastifyRequest, { keep: (answer: Answer | null) => void; seen: string | undefined }>();

  app.addHook("onRequest", async (req, reply) => {
    const url = req.raw.url ?? "";
    if (req.method !== "GET" || !KEPT.test(url.split("?")[0]!)) return;
    // A module that adds a note or an address of its own to an answer may do it for one reader and not for another.
    if (serverModules().some((module) => module.notices || module.storyOrigin)) return;
    const seen = req.headers["if-none-match"];
    const asked = await ask(url);
    if ("keep" in asked) {
      // The whole answer is made, so it can be kept, also when this reader has it already.
      delete req.raw.headers["if-none-match"];
      mine.set(req, { keep: asked.keep, seen });
      reply.raw.once("close", () => asked.keep(null));
      return;
    }
    const { headers, body } = asked.answer;
    reply.headers(headers).header("Age", asked.age);
    return headers.etag && etagMatches(seen, String(headers.etag)) ? reply.code(304).removeHeader("content-type").send() : reply.send(body);
  });

  app.addHook("onSend", async (req, reply, payload) => {
    const own = mine.get(req);
    if (!own) return payload;
    mine.delete(req);
    const body = typeof payload === "string" ? Buffer.from(payload) : payload;
    const headers = reply.getHeaders() as Answer["headers"];
    if (reply.statusCode !== 200 || !Buffer.isBuffer(body) || /private/.test(String(headers["cache-control"]))) {
      own.keep(null);
      return payload;
    }
    own.keep({ body, headers });
    if (!headers.etag || !etagMatches(own.seen, String(headers.etag))) return body;
    reply.code(304).removeHeader("content-type");
    return null;
  });
}
