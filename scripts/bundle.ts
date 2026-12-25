// Puts each server program in one file, for the image (Dockerfile): Node then reads and links a few modules instead of
// about two thousand. <folder> gets apps/dist and the three entries that start from it, to be laid over the sources, which
// stay: scripts, prompts, fonts and the PDF reader are read from there.
//   node scripts/bundle.ts <folder>      after npm run build --workspace @amp/web
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build, type Plugin } from "rolldown";

const ROOT = path.resolve(import.meta.dirname, "..");
const [folder] = process.argv.slice(2);
if (!folder || path.resolve(folder) === ROOT) throw new Error("Name a folder of its own: the entries written there replace the sources'");
const PROGRAMS = { api: "apps/api/src/main.ts", worker: "apps/worker/src/main.ts", web: "apps/web/server.ts" };
/** A module keeps the address of its source, so what it finds beside itself stays where it is. */
const addresses: Plugin = {
  name: "source-addresses",
  transform: {
    filter: { code: /import\.meta\.(url|dirname)/, id: /^(?!\0)(?!.*node_modules)/ },
    handler(code, id) {
      const from = path.relative(path.join(ROOT, "apps/dist"), id).replaceAll("\\", "/");
      return code
        .replaceAll("import.meta.dirname", `import.meta.dirname + ${JSON.stringify(`/${path.posix.dirname(from)}`)}`)
        .replaceAll("import.meta.url", `new URL(${JSON.stringify(from)}, import.meta.url).href`);
    },
  },
};

const { output } = await build({
  cwd: ROOT,
  input: PROGRAMS,
  platform: "node",
  // Two with programs of their own beside them, and one that reads its fonts engine from its folder.
  external: [/^sharp$/, /^pdfjs-dist/, /^satori/],
  // The same parser without its second HTTP client: pages are fetched by lib/http-fetch.ts.
  resolve: { alias: { cheerio: path.join(ROOT, "node_modules/cheerio/dist/browser/index.js") } },
  transform: { define: { "process.env.NODE_ENV": '"production"' } },
  plugins: [addresses],
  logLevel: "warn",
  onLog(level, log, show) {
    // A name read off a whole module that does not have it: the compiler does not see it behind a cast.
    if (log.code === "IMPORT_IS_UNDEFINED") throw new Error(log.message);
    show(level, log);
  },
  checks: { eval: false, ineffectiveDynamicImport: false, moduleLevelDirective: false },
  output: { dir: path.resolve(folder, "apps/dist"), format: "esm", cleanDir: true, comments: false, entryFileNames: "[name].js" },
});
// The image leaves out the libraries that only the pages use, so what is in the files brings its licence.
const libraries = new Set(
  output.flatMap((chunk) => ("moduleIds" in chunk ? chunk.moduleIds.map((id) => /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+/.exec(id)?.[0] ?? "") : [])),
);
const licences = [...libraries].filter(Boolean).flatMap((library) =>
  readdirSync(library, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^licen[cs]e/i.test(entry.name))
    .map(({ name }) => `## ${library.slice(library.lastIndexOf("node_modules/") + 13)}\n\n${readFileSync(path.join(library, name), "utf8").trim()}\n`),
);
writeFileSync(path.resolve(folder, "apps/dist/licences.md"), licences.sort().join("\n"));
for (const [name, entry] of Object.entries(PROGRAMS)) {
  const file = path.resolve(folder, entry);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `import ${JSON.stringify(path.posix.relative(path.posix.dirname(entry), `apps/dist/${name}.js`))};\n`);
}
