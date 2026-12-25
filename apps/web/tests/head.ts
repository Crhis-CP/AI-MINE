// What a page tells search engines, shared links and the cache, read from the HTML the server sends: addresses without
// the site's own origin (https://example.com in tests, web-server.ts).
import type { Web } from "./web-server.ts";

const text = (value: string | undefined) => value?.replaceAll("&amp;", "&").replaceAll("&quot;", '"').replaceAll("&#x27;", "'");
const local = (url: string | undefined) => (url === undefined ? undefined : url.replace("https://example.com", "") || "/");

export async function headOf(web: Web, address: string) {
  const response = await fetch(web.origin + address);
  const html = await response.text();
  const head = html.slice(0, html.indexOf("</head>"));
  const meta = (name: string) => text(head.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`))?.[1]);
  const links = [...head.matchAll(/<link rel="(canonical|alternate)"(?: hrefLang="([^"]+)")? href="([^"]+)"/g)].map((m) => [m[2] ?? m[1]!, local(text(m[3]))!]);
  return {
    status: response.status,
    cache: response.headers.get("cache-control"),
    title: text(head.match(/<title>(.*?)<\/title>/)?.[1]),
    description: meta("description"),
    canonical: links.find(([to]) => to === "canonical")?.[1],
    alternates: Object.fromEntries(links.filter(([to]) => to !== "canonical")) as Record<string, string>,
    robots: meta("robots"),
    shared: { title: meta("og:title"), description: meta("og:description"), url: local(meta("og:url")), image: local(meta("og:image")) },
    data: [...html.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1]!) as Record<string, unknown>),
  };
}
