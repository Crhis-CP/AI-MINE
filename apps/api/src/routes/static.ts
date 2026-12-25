import { loadSiteInformation } from "@amp/backend/publication/site-information";
// Discovery and static files: sitemap, llms.txt, robots, security.txt, the web manifest, the OpenAPI
// document, icons and the IndexNow key.
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { SITE } from "@amp/industry/site";
import { CATEGORY_KEYS } from "@amp/contracts/taxonomy";
import { REPO_ROOT, config } from "@amp/backend/config";
import { applyPublicHeaders, sendTextWithEtag } from "../http/respond.ts";
import { sitemapXml, SitemapPageNotFound } from "@amp/backend/publication/sitemap";
import { agentSkill } from "@amp/backend/publication/agent";
import { llmsTxt, loadLlmsAvailability } from "@amp/backend/publication/llms";

const REF = path.join(REPO_ROOT, "reference");
const BRAND = path.join(REPO_ROOT, "industry/brand");

const TYPES: Record<string, string> = {
  ".json": "application/json; charset=UTF-8",
  ".txt": "text/plain; charset=UTF-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

const fileCache = new Map<string, { body: Buffer; etag: string; mtime: number }>();

async function loadFile(file: string) {
  const s = await stat(file);
  const cached = fileCache.get(file);
  if (cached && cached.mtime === s.mtimeMs) return cached;
  const body = await readFile(file);
  const entry = { body, etag: `W/"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`, mtime: s.mtimeMs };
  fileCache.set(file, entry);
  return entry;
}

async function sendFile(req: FastifyRequest, reply: FastifyReply, file: string, opts: { type?: string; cacheControl: string }) {
  let entry: Awaited<ReturnType<typeof loadFile>>;
  try {
    entry = await loadFile(file);
  } catch {
    return reply.code(404).type("text/plain; charset=utf-8").send("Not found");
  }
  reply.header("Content-Type", opts.type ?? TYPES[path.extname(file)] ?? "application/octet-stream");
  reply.header("Cache-Control", opts.cacheControl);
  reply.header("ETag", entry.etag);
  if (req.headers["if-none-match"] === entry.etag) return reply.code(304).send();
  return reply.send(entry.body);
}

function robotsTxt(): string {
  return [
    "User-agent: *",
    "Allow: /api/v3/",
    "Allow: /api/v1/",
    "Allow: /api/mcp",
    "Disallow: /api/",
    "Disallow: /admin/",
    "Disallow: /starred",
    "Disallow: /feedback",
    "",
    `Sitemap: ${config.siteUrl}/sitemap.xml`,
    "",
  ].join("\n");
}

function manifest() {
  return {
    name: `${SITE.webName} — ${SITE.tagline}`,
    short_name: SITE.webName,
    description: SITE.description,
    lang: SITE.locale,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f4f1eb",
    theme_color: "#f4f1eb",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon.png", sizes: "512x512", type: "image/png" },
      // A full square with the mark inside the safe zone, for launchers that cut icons to their own shape.
      { src: "/icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}

/** Icon files in industry/brand/ (made by scripts/brand-icons.ts), each served at the site root under its own name. */
const ICON_FILES = ["favicon.ico", "icon.png", "icon-192.png", "icon-144.png", "icon-96.png", "icon-maskable.png", "apple-icon.png", "logo.svg"];
/** The addresses Safari and link previews try for a touch icon without reading the page: the same file as apple-icon.png. */
const TOUCH_ICON_ALIASES = ["apple-touch-icon.png", "apple-touch-icon-precomposed.png"];

/** The OpenAPI document with this deployment's name, address and categories. */
let openApi: string | null = null;
async function openApiJson(): Promise<string> {
  if (openApi) return openApi;
  const raw = (await readFile(path.join(REF, "public-v1.openapi.json"), "utf8"))
    .replaceAll("{{siteName}}", SITE.name)
    .replaceAll("{{siteUrl}}", config.siteUrl)
    .replaceAll("{{categoryList}}", CATEGORY_KEYS.join(", "));
  const doc = JSON.parse(raw) as { paths: Record<string, unknown>; components?: { parameters?: Record<string, { schema?: { enum?: string[] } }> } };
  // Categories follow the industry pack.
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const o = node as Record<string, unknown>;
    for (const key of ["enum", "examples"]) if (Array.isArray(o[key]) && (o[key] as unknown[]).includes("{{categories}}")) o[key] = [...CATEGORY_KEYS];
    for (const v of Object.values(o)) walk(v);
  };
  walk(doc);
  openApi = JSON.stringify(doc, null, 2);
  return openApi;
}

export function registerStatic(app: FastifyInstance) {
  app.get("/openapi-v3.json", (req, reply) => {
    applyPublicHeaders(reply);
    return sendFile(req, reply, path.join(REF, "contracts/v3.openapi.json"), { cacheControl: "public, max-age=0, must-revalidate" });
  });
  const sendSitemap = async (req: FastifyRequest, reply: FastifyReply, page?: number) => {
    try {
      const xml = await sitemapXml(page);
      return sendTextWithEtag(req, reply, xml, {
        etagPrefix: "sitemap",
        cacheControl: "public, max-age=0, must-revalidate",
        contentType: "application/xml",
      });
    } catch (error) {
      if (error instanceof SitemapPageNotFound) return reply.code(404).header("Cache-Control", "no-store").send("Not found");
      req.log.error({ err: error }, "sitemap unavailable");
      return reply.code(503).header("Retry-After", "300").header("Cache-Control", "no-store").send("Sitemap temporarily unavailable");
    }
  };
  app.get("/sitemap.xml", (req, reply) => sendSitemap(req, reply));
  app.get("/sitemaps/:file", (req, reply) => {
    const file = (req.params as { file: string }).file;
    if (!/^[1-9][0-9]*\.xml$/.test(file)) return reply.code(404).send("Not found");
    return sendSitemap(req, reply, Number(file.slice(0, -4)));
  });

  app.get("/llms.txt", async (req, reply) => {
    const [availability, information] = await Promise.all([loadLlmsAvailability(), loadSiteInformation()]);
    const text = llmsTxt({ ...availability, contactEmail: information.contactEmail });
    applyPublicHeaders(reply, { cors: false });
    return sendTextWithEtag(req, reply, text, {
      etagPrefix: "llms",
      cacheControl: "public, s-maxage=3600, stale-while-revalidate=86400",
      contentType: "text/plain; charset=utf-8",
    });
  });

  // One address an agent can be told to read and follow (TASK-1010); the same text as /api/v1/agent with a SKILL.md header.
  app.get("/skill.md", (req, reply) => {
    applyPublicHeaders(reply, { cors: true });
    return sendTextWithEtag(req, reply, agentSkill(), {
      etagPrefix: "skill",
      cacheControl: "public, max-age=300, must-revalidate",
      contentType: "text/markdown; charset=utf-8",
    });
  });

  app.get("/robots.txt", (req, reply) =>
    sendTextWithEtag(req, reply, robotsTxt(), { etagPrefix: "robots", cacheControl: "public, max-age=3600", contentType: "text/plain; charset=utf-8" }),
  );

  app.get("/.well-known/security.txt", async (req, reply) => {
    const { contactEmail } = await loadSiteInformation();
    if (!contactEmail) return reply.code(404).type("text/plain; charset=utf-8").send("Not found");
    const expires = new Date(Date.now() + 180 * 86400_000).toISOString();
    const text = `Contact: mailto:${contactEmail}\nExpires: ${expires}\nPreferred-Languages: zh, en\nCanonical: ${config.siteUrl}/.well-known/security.txt\n`;
    return sendTextWithEtag(req, reply, text, {
      etagPrefix: "security",
      cacheControl: "public, max-age=0, must-revalidate",
      contentType: "text/plain; charset=utf-8",
    });
  });

  app.get("/manifest.webmanifest", (req, reply) =>
    sendTextWithEtag(req, reply, JSON.stringify(manifest()), {
      etagPrefix: "manifest",
      cacheControl: "public, max-age=86400",
      contentType: "application/manifest+json",
    }),
  );

  app.get("/openapi-v1.json", async (req, reply) => {
    applyPublicHeaders(reply);
    return sendTextWithEtag(req, reply, await openApiJson(), {
      etagPrefix: "openapi",
      cacheControl: "public, max-age=300, stale-while-revalidate=3600",
      contentType: "application/json; charset=utf-8",
    });
  });

  // IndexNow proves the key by a file at the site root named after it (INDEXNOW_KEY).
  if (config.indexNowKey) {
    app.get(`/${config.indexNowKey}.txt`, (req, reply) =>
      sendTextWithEtag(req, reply, config.indexNowKey!, {
        etagPrefix: "indexnow",
        cacheControl: "public, max-age=3600",
        contentType: "text/plain; charset=utf-8",
      }),
    );
  }

  // Icons from the industry pack (industry/brand/).
  const iconCache = "public, max-age=86400, stale-while-revalidate=604800";
  for (const icon of ICON_FILES) app.get(`/${icon}`, (req, reply) => sendFile(req, reply, path.join(BRAND, icon), { cacheControl: iconCache }));
  for (const alias of TOUCH_ICON_ALIASES)
    app.get(`/${alias}`, (req, reply) => sendFile(req, reply, path.join(BRAND, "apple-icon.png"), { cacheControl: iconCache }));
}
