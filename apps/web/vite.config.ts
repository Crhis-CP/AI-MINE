import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { request as httpRequest } from "node:http";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import { isApiOwned, resolveRedirect } from "@amp/contracts/http-policy";
import { assertWebEnvironment } from "./runtime-env.ts";
import { apiBaseFor, apiForwardHeaders } from "./api-target.ts";
import { privateWebHostname, webHostPolicy } from "./host-policy.ts";

/** Development stand-in for the production web server: the shared redirect table and api-owned path routing. */
export function devEdge(env: Readonly<Record<string, string | undefined>> = process.env): Plugin {
  return {
    name: "amp-dev-edge",
    configureServer(server) {
      assertWebEnvironment(env);
      const hostPolicy = webHostPolicy(env);
      server.middlewares.use((req, res, next) => {
        const group = hostPolicy(req, res);
        if (!group) return;
        if (group !== (env.WEB_ROUTE_GROUP === "private" ? "private" : "public")) {
          res.writeHead(404, { "Cache-Control": "private, no-store" });
          return res.end("Not found");
        }
        const raw = req.url ?? "/";
        const qi = raw.indexOf("?");
        const pathname = qi >= 0 ? raw.slice(0, qi) : raw;
        const search = qi >= 0 ? raw.slice(qi) : "";
        if (
          pathname.startsWith("/@") ||
          pathname.startsWith("/node_modules/") ||
          // A source file; the admin's pages share its folder's name but have no extension.
          /^\/(?:reader|admin|shared)\/.*\.\w+$/.test(pathname) ||
          pathname.startsWith("/__")
        )
          return next();
        const decision = resolveRedirect(pathname, search);
        if (decision) {
          for (const [k, v] of Object.entries(decision.headers)) res.setHeader(k, v);
          if (decision.location) res.setHeader("Location", decision.location);
          res.statusCode = decision.status;
          return res.end();
        }
        if (!isApiOwned(pathname)) return next();
        const target = new URL(apiBaseFor(env));
        const headers = apiForwardHeaders(raw, req.headers);
        const upstream = httpRequest({ hostname: target.hostname, port: target.port, path: raw, method: req.method, headers }, (up) => {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
        });
        upstream.on("error", () => {
          res.statusCode = 502;
          res.end("api unavailable");
        });
        req.pipe(upstream);
      });
    },
  };
}

const group = process.env.WEB_ROUTE_GROUP || "reader";
const buildGraph: Plugin = {
  name: "amp-build-graph",
  writeBundle(_, bundle) {
    if (this.environment.name !== "client") return;
    const modules = [...new Set(Object.values(bundle).flatMap((output) => (output.type === "chunk" ? Object.keys(output.modules) : [])))]
      .map((id) => path.relative(import.meta.dirname, id).replaceAll("\\", "/"))
      .sort();
    mkdirSync(`build/${group}`, { recursive: true });
    writeFileSync(`build/${group}/modules.json`, JSON.stringify(modules));
  },
};

/** What browser code reads of the country list; the workbook's own notes stay on the server (tests/page-budget.test.ts). */
const COUNTRY_FIELDS = ["id", "kind", "name_zh", "name_en", "parent", "news_scope", "policy_scope"];
const COUNTRY_LIST = path.resolve(import.meta.dirname, "../../industry/jurisdictions/data.json");
const countryList: Plugin = {
  name: "amp-country-list-client",
  enforce: "pre",
  applyToEnvironment: (environment) => environment.name === "client",
  transform(code, id) {
    if (path.resolve(id) !== COUNTRY_LIST) return;
    return { code: JSON.stringify({ jurisdictions: JSON.parse(code).jurisdictions }, ["jurisdictions", ...COUNTRY_FIELDS]), map: null };
  },
};

export default defineConfig({
  plugins: [
    {
      name: "amp-private-asset-base",
      enforce: "pre",
      config(_config, { command }) {
        if (command === "build" && group === "private") return { base: "/admin/" };
      },
    },
    devEdge(),
    tailwindcss(),
    reactRouter(),
    buildGraph,
    countryList,
    {
      name: "amp-csp-zod-client",
      enforce: "pre",
      applyToEnvironment: (environment) => environment.name === "client",
      resolveId(source) {
        if (/^zod$/.test(source)) return path.resolve(import.meta.dirname, "shared/zod.client.ts");
      },
    },
  ],
  server: { port: 3000, strictPort: true, allowedHosts: [privateWebHostname(), new URL(process.env.SITE_URL || "http://localhost:3000").hostname] },
  build: {
    // The libraries in the build are not in the image's node_modules: their licences go with the build (.vite/license.md).
    license: true,
    rolldownOptions: {
      output: {
        // Framework code stays one stable chunk across releases. Everything but these splits by itself: a hand-made
        // chunk of the code four or more pages share put parts of pages into every page and made each of them 7 to 13 KB
        // heavier (measured 2026-12-25).
        codeSplitting: {
          groups: [
            {
              name: "framework",
              test: /node_modules[\\/](?:react|react-dom|scheduler|react-router|@react-router|cookie|set-cookie-parser|turbo-stream)[\\/]/,
              priority: 30,
            },
            // What stands round every page of the reader, with all it needs, in one piece: every page loads all of it, and
            // as two dozen small chunks it was 7 KB heavier.
            { name: "frame", test: /apps[\\/]web[\\/]reader[\\/]shell[\\/]/, priority: 15 },
          ],
        },
      },
    },
  },
});
