// What the first visit to a reader page downloads (TASK-0715, architecture audit R7/R8): the scripts and style sheets a
// page links before it can run, compressed, stay under a ceiling; page-specific styles, the phone search layer and the
// schema library stay out of that first download. Reads the build output: run after `npm run build -w @amp/web`.
// Sizes are gzip -9 of each file, which tracks but does not equal what the edge sends.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { test } from "node:test";

type Route = { id: string; parentId?: string; path?: string; module: string; imports?: string[]; css?: string[] };
type Manifest = { entry: { module: string; imports: string[] }; routes: Record<string, Route> };
type Weight = { jsRaw: number; jsGzip: number; cssRaw: number; cssGzip: number; files: string[] };

const BUILD = path.join(import.meta.dirname, "../build");

/**
 * Ceilings: what each page weighed on 2026-12-25, when the pages of one design and one language of movement came
 * together, plus about 3%. The style sheet has its own, so the page styles moved out cannot drift back inside the
 * scripts' headroom. The pages of the reader before weighed 230 to 252 KB.
 */
const CEILINGS = {
  "routes/home": { label: "/", total: 252_000 },
  "routes/all": { label: "/all", total: 225_000 },
  item: { label: "/items/:id", total: 221_000 },
  "routes/story": { label: "/story/:id", total: 220_000 },
  "routes/starred": { label: "/starred", total: 214_000 },
  "routes/metals": { label: "/metals", total: 197_000 },
  "routes/laws": { label: "/policies", total: 241_000 },
  "routes/law": { label: "/policies/:id", total: 243_000 },
  topic: { label: "/topics/:slug", total: 215_000 },
  "routes/hot": { label: "/hot", total: 203_000 },
  "daily-detail": { label: "/daily/:key", total: 212_000 },
  "routes/changelog": { label: "/changelog", total: 224_000 },
} as const;
const CSS_CEILING = 30_000;

type Group = "reader" | "private";
const client = (group: Group) => path.join(BUILD, group, "client");
function manifest(group: Group): Manifest {
  const assets = path.join(client(group), "assets");
  assert.ok(existsSync(assets), `no ${group} build: run npm run build --workspace @amp/web first`);
  const files = readdirSync(assets).filter((file) => /^manifest-[\w-]+\.js$/.test(file));
  assert.equal(files.length, 1, `${group}: one route manifest`);
  const text = readFileSync(path.join(assets, files[0]!), "utf8");
  const prefix = "window.__reactRouterManifest=";
  assert.ok(text.startsWith(prefix) && text.endsWith(";"), `${group}: manifest wrapper`);
  return JSON.parse(text.slice(prefix.length, -1)) as Manifest;
}

/** The entry, then every route from the root down to `id`, with the modules and sheets each one links. */
function firstLoad(built: Manifest, id: string, read: (file: string) => Buffer): Weight {
  const chain: Route[] = [];
  for (let route: Route | undefined = built.routes[id]; route; route = route.parentId ? built.routes[route.parentId] : undefined) chain.unshift(route);
  assert.ok(chain.length, `route ${id} is in the manifest`);
  const js = new Set([built.entry.module, ...built.entry.imports]);
  const css = new Set<string>();
  for (const route of chain) {
    js.add(route.module);
    for (const file of route.imports ?? []) js.add(file);
    for (const file of route.css ?? []) css.add(file);
  }
  const weigh = (files: Set<string>) =>
    [...files].reduce(
      ([raw, gzip], file) => {
        const bytes = read(file);
        return [raw + bytes.length, gzip + gzipSync(bytes, { level: 9 }).length];
      },
      [0, 0],
    );
  const [jsRaw, jsGzip] = weigh(js);
  const [cssRaw, cssGzip] = weigh(css);
  return { jsRaw, jsGzip, cssRaw, cssGzip, files: [...js, ...css] };
}

const read = (file: string) => readFileSync(path.join(client("reader"), file));

test("the pages stay under their first-load ceilings", (t) => {
  const built = manifest("reader");
  for (const [id, { label, total }] of Object.entries(CEILINGS)) {
    const weight = firstLoad(built, id, read);
    t.diagnostic(
      `${label}: scripts ${weight.jsRaw} B (gzip ${weight.jsGzip}), styles ${weight.cssRaw} B (gzip ${weight.cssGzip}), ` +
        `total gzip ${weight.jsGzip + weight.cssGzip} of ${total}, ${weight.files.length} files`,
    );
    assert.ok(weight.jsGzip + weight.cssGzip <= total, `${label}: ${weight.jsGzip + weight.cssGzip} gzip bytes exceed ${total}`);
    assert.ok(weight.cssGzip <= CSS_CEILING, `${label}: styles ${weight.cssGzip} gzip bytes exceed ${CSS_CEILING}`);
  }
});

test("no page carries the schema library or the search layer: each comes when it is first needed", () => {
  const built = manifest("reader");
  // "invalid_union" is one of the library's own issue codes.
  const later = (file: string) => /\/panel-[\w-]+\.js$/.test(file) || read(file).includes("invalid_union");
  assert.ok(
    readdirSync(path.join(client("reader"), "assets")).some((file) => later(`/assets/${file}`)),
    "they are in the build",
  );
  for (const id of Object.keys(built.routes)) assert.deepEqual(firstLoad(built, id, read).files.filter(later), [], `${id}: see reader/lib/shapes.ts`);
});

test("no reader page downloads the table of API routes, which only the server uses", () => {
  const assets = path.join(client("reader"), "assets");
  const carrying = readdirSync(assets).filter((file) => file.endsWith(".js") && readFileSync(path.join(assets, file), "utf8").includes("operationId"));
  assert.deepEqual(carrying, [], "see `routes` in packages/contracts/src/http/public.ts");
});

test("a browser gets of the country list only what it reads", () => {
  const { jurisdictions, ...notes } = JSON.parse(readFileSync(path.join(BUILD, "../../../industry/jurisdictions/data.json"), "utf8"));
  const kept = ["id", "kind", "name_zh", "name_en", "parent", "news_scope", "policy_scope"];
  const left = [...new Set([...Object.keys(notes), ...jurisdictions.flatMap(Object.keys)])].filter((field) => !kept.includes(field));
  const assets = path.join(client("reader"), "assets");
  const code = readdirSync(assets).flatMap((file) => (file.endsWith(".js") ? [readFileSync(path.join(assets, file), "utf8")] : []));
  assert.ok(left.includes("scope_basis") && code.some((text) => text.includes("policy_scope")));
  const read = left.filter((field) => code.some((text) => new RegExp(`\\b${field}\\b`).test(text)));
  assert.deepEqual(read, [], "a field browser code reads is to be kept in COUNTRY_FIELDS (vite.config.ts)");
});

test("the laws', the events' and the changelog's styles travel with their pages; admin styles stay in the admin build", () => {
  const built = manifest("reader");
  const sheets = (id: string) => firstLoad(built, id, read).files.filter((file) => file.endsWith(".css"));
  // The admin build is served under /admin/, so its manifest names files with that prefix.
  const text = (group: Group, file: string) => readFileSync(path.join(client(group), file.replace(/^\/admin\//, "/")), "utf8");
  const [root] = built.routes.root!.css ?? [];
  assert.ok(root, "the reader's root links its sheet");
  const site = text("reader", root);
  const OWN = { "routes/law": ".law-block", "routes/story": ".ev-changes", "routes/changelog": ".flow-screen" };
  for (const marker of [...Object.values(OWN), ".admin-night"]) assert.ok(!site.includes(marker), `the site's sheet carries ${marker}`);
  for (const [id, marker] of Object.entries(OWN)) {
    const own = sheets(id).filter((file) => file !== root);
    assert.ok(
      own.some((file) => text("reader", file).includes(marker)),
      `${id} brings its own sheet`,
    );
  }
  for (const id of ["routes/all", "item", "routes/hot", "routes/about"]) assert.deepEqual(sheets(id), [root], `${id} links only the site's sheet`);

  const [adminRoot] = manifest("private").routes.root!.css ?? [];
  assert.ok(adminRoot, "the admin root links its sheet");
  const adminSheet = text("private", adminRoot);
  assert.ok(adminSheet.includes(".admin-night{"), "admin sheet keeps the night-and-gold look");
  for (const marker of [".law-block", ".flow-screen"]) assert.ok(!adminSheet.includes(marker), `admin sheet carries ${marker}`);
});

test("the changelog film's player and Three.js load only on press: no page links them, and they stay small", () => {
  // TASK-0367 (Owner 2026-11-21: the film is opened, “点开能看”). Measured: the player chunk 139299 gzip
  // bytes.
  const built = manifest("reader");
  const assets = readdirSync(path.join(client("reader"), "assets"));
  const players = assets.filter((file) => file.endsWith(".js") && read(`/assets/${file}`).includes("WebGLRenderer"));
  assert.equal(players.length, 1, "Three.js sits in one chunk");
  const player = `/assets/${players[0]}`;
  for (const id of Object.keys(built.routes)) assert.ok(!firstLoad(built, id, read).files.includes(player), `${id} links the player in its first load`);
  const referrers = assets.filter((file) => file.endsWith(".js") && `/assets/${file}` !== player && read(`/assets/${file}`).includes(players[0]!));
  assert.deepEqual(
    referrers.map((file) => file.replace(/-[\w-]+\.js$/, "")),
    ["changelog"],
    "only the changelog page can ask for it",
  );
  assert.ok(gzipSync(read(player), { level: 9 }).length <= 180_000, "the player stays within 180 KB compressed");
  // The server's render never holds it.
  for (const group of ["reader", "private"])
    for (const file of readdirSync(path.join(BUILD, group, "server"), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".js")))
      assert.ok(!readFileSync(path.join(BUILD, group, "server", file), "utf8").includes("WebGLRenderer"), `${group} server ${file}`);
});
