import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

type Manifest = { routes: Record<string, { path?: string; module: string }> };

/** What only the admin may hold: its own pages and the contract of its API. */
const ADMIN_MODULE = /^admin\/|\/contracts\/src\/http\/private\.ts$/;

/**
 * The reader's build holds nothing of the admin: no page, no module, no API address, no file name. Reads the build
 * output, without evaluating a generated browser script. Missing proof fails closed.
 */
export function checkWebSplit(root: string): string[] {
  const problems: string[] = [];
  try {
    const client = (group: string) => path.join(root, "apps/web/build", group, "client");
    const files = (group: string) =>
      readdirSync(client(group), { recursive: true })
        .map(String)
        .filter((file) => /\.(?:js|css|map|json|html)$/.test(file));
    const read = (group: string, file: string) => readFileSync(path.join(client(group), file), "utf8");
    const paths = (group: string): Array<[id: string, path: string]> => {
      const matches = files(group).filter((file) => /^assets\/manifest-[^/]+\.js$/.test(file));
      if (matches.length !== 1) throw new Error(`${group}: expected one route manifest`);
      const text = read(group, matches[0]!);
      if (!text.startsWith("window.__reactRouterManifest=") || !text.endsWith(";")) throw new Error(`${group}: invalid manifest wrapper`);
      const { routes } = JSON.parse(text.slice("window.__reactRouterManifest=".length, -1)) as Manifest;
      const found = Object.entries(routes).flatMap(([id, route]): Array<[string, string]> => (route.path ? [[id, route.path]] : []));
      if (!found.length) throw new Error(`${group}: a manifest without pages`);
      return found;
    };
    const modules: unknown = JSON.parse(readFileSync(path.join(root, "apps/web/build/reader/modules.json"), "utf8"));
    if (!Array.isArray(modules) || !modules.length) throw new Error("missing reader client module graph");

    for (const [id, address] of paths("private")) if (!/^admin(?:\/|$)/i.test(address)) problems.push(`private manifest includes a reader path ${id}`);
    for (const [id, address] of paths("reader"))
      if (/^(?:en\?\/)?(?:admin|sources)(?:\/|$)/i.test(address)) problems.push(`reader manifest exposes private path ${id}`);
    for (const id of modules.map(String)) if (ADMIN_MODULE.test(id)) problems.push(`reader module graph includes ${id}`);
    const readerFiles = files("reader");
    const privateOnly = files("private").filter((file) => !readerFiles.includes(file));
    for (const file of readerFiles) {
      const text = read("reader", file);
      if (/\/api\/(?:admin|auth)\//.test(text) || privateOnly.some((asset) => text.includes(`/${asset}`)))
        problems.push(`reader asset contains a private API address or asset name: ${file}`);
    }
  } catch (error) {
    problems.push(`web split proof unavailable: ${String(error)}`);
  }
  return problems;
}
