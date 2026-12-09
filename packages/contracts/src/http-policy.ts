// Outward HTTP behaviour, defined once: CORS, cache lifetimes, redirects and which process owns a path.
// The API server and the web server both read this module.

/** CORS for /api/v1/* and /openapi-v1.json. */
export const PUBLIC_API_CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Accept, If-None-Match, If-Modified-Since",
  "Access-Control-Expose-Headers": "ETag, Last-Modified, Retry-After, X-Request-Id, Link",
  "Access-Control-Max-Age": "86400",
};

/** Cache-Control per v1 operation. */
export const V1_CACHE_CONTROL = {
  items: "public, max-age=60, s-maxage=60, stale-while-revalidate=300",
  hotTopics: "public, max-age=60, s-maxage=60, stale-while-revalidate=60",
  storyByPublicId: "public, max-age=60, s-maxage=60, stale-while-revalidate=60",
  dailies: "public, max-age=60, s-maxage=60, stale-while-revalidate=300",
  latestDaily: "public, max-age=60, s-maxage=60, stale-while-revalidate=300",
  dailyByDate: "public, max-age=300, s-maxage=300, stale-while-revalidate=3600",
  selectedSnapshot: "public, max-age=300, s-maxage=300, stale-while-revalidate=900",
  selectedChanges: "public, max-age=60, s-maxage=60, stale-while-revalidate=60",
} as const;

export const RSS_CACHE_CONTROL = "public, max-age=0, s-maxage=0, must-revalidate";
export const NO_STORE = "no-store";

export interface RedirectRule {
  match: "exact" | "regex" | "prefix";
  path: string;
  status: 301 | 302 | 307 | 308 | 404 | 410;
  /** Relative Location. `$1`… refer to regex groups; `*` appends the remainder for prefix rules. */
  location?: string;
  keepQuery?: boolean;
  headers?: Record<string, string>;
  why?: string;
}

/** Redirects. Locations are always relative, so they stay right behind any proxy. */
export const REDIRECTS: RedirectRule[] = [
  {
    match: "regex",
    path: "^/(all|about|agent|changelog|feedback|starred|more|privacy|terms)/+$",
    status: 301,
    location: "/$1",
    keepQuery: true,
  },
  {
    match: "regex",
    path: "^/(feed|rss|rss\\.xml|atom\\.xml)$",
    status: 301,
    location: "/feed.xml",
    keepQuery: true,
    why: "RSS reader aliases",
  },
  { match: "prefix", path: "/sources", status: 302, location: "/admin/sources*", why: "admin bookmarks" },
];

export interface RedirectDecision {
  status: number;
  location: string | null;
  headers: Record<string, string>;
}

export function resolveRedirect(pathname: string, search: string): RedirectDecision | null {
  for (const rule of REDIRECTS) {
    let location: string | null = null;
    if (rule.match === "exact") {
      if (pathname !== rule.path) continue;
      location = rule.location ?? null;
    } else if (rule.match === "prefix") {
      const inTree = rule.path.endsWith("/") ? pathname.startsWith(rule.path) : pathname === rule.path || pathname.startsWith(`${rule.path}/`);
      if (!inTree) continue;
      location = rule.location ? rule.location.replace("*", pathname.slice(rule.path.length)) : null;
    } else {
      const m = new RegExp(rule.path).exec(pathname);
      if (!m) continue;
      location = rule.location ? rule.location.replace(/\$(\d)/g, (_s, i: string) => m[Number(i)] ?? "") : null;
    }
    if (location && rule.keepQuery && search) location += search;
    return { status: rule.status, location, headers: rule.headers ?? {} };
  }
  return null;
}

/** OAuth discovery probes from MCP clients: a cheap 404, never a rendered page. */
export const OAUTH_PROBE_PATHS = [
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/api/mcp",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-authorization-server/api/mcp",
  "/.well-known/openid-configuration",
  "/.well-known/openid-configuration/api/mcp",
  "/api/mcp/.well-known/oauth-protected-resource",
  "/api/mcp/.well-known/oauth-authorization-server",
  "/api/mcp/.well-known/openid-configuration",
];

/**
 * Paths served by the api process; everything else is the web process. The web server proxies these to
 * the api (a reverse proxy in front may also route them straight to it). Patterns are anchored so page
 * paths such as /feedback never fall into /feed.
 */
export const API_OWNED_PATTERNS: RegExp[] = [
  /^\/api\//,
  /^\/feed(\.xml|\/.*)?$/,
  /^\/(rss|rss\.xml|atom\.xml)$/,
  /^\/openapi-v(?:1|3)\.json$/,
  /^\/(llms\.txt|skill\.md|robots\.txt|sitemap\.xml|manifest\.webmanifest)$/,
  /^\/sitemaps\//,
  /^\/\.well-known\//,
  /^\/(favicon\.ico|icon\.png|icon-(?:96|144|192|maskable)\.png|apple-icon\.png|apple-touch-icon(?:-precomposed)?\.png|logo\.svg)$/,
  /^\/og\//,
  /^\/[0-9a-f]{32}\.txt$/,
];

export function isApiOwned(pathname: string): boolean {
  return API_OWNED_PATTERNS.some((re) => re.test(pathname));
}

/**
 * The network a visitor is on, for counting people rather than connections (TASK-0622). An IPv4 address is kept
 * whole. An IPv6 address is cut to its first 64 bits: phones and laptops change the rest every few hours or on every
 * reconnection (privacy addresses), which made one reader look like a new visitor each time; for the same reason the
 * rate limits of both servers count an IPv6 visitor by its /64, since it can pick any address inside it. An IPv4 address written
 * the IPv6 way (::ffff:203.0.113.7) is the IPv4 address.
 */
export function visitorNetwork(address: string): string {
  const value = address
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "");
  if (!value.includes(":")) return value;
  const [head = "", tail] = value.split("::", 2);
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  // A dotted quad at the end stands for two groups.
  const width = left.length + right.length + ((right.at(-1) ?? left.at(-1) ?? "").includes(".") ? 1 : 0);
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - width)).fill("0"), ...right];
  if (groups.length < 4 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group) && !group.includes("."))) return value;
  // An IPv4 address carried in IPv6 (::ffff:a.b.c.d, also written ::ffff:hhhh:hhhh) is that IPv4 address, however
  // it is spelled: the same reader must not be one visitor by one spelling and another by the other (TASK-0629).
  const dotted = groups.at(-1)!.includes(".") ? groups.at(-1)! : null;
  const full = dotted ? groups.length === 7 : groups.length === 8;
  if (full && groups.slice(0, 5).every((group) => /^0{1,4}$/.test(group)) && groups[5] === "ffff") {
    if (dotted) return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(dotted) ? dotted : value;
    const high = Number.parseInt(groups[6]!, 16),
      low = Number.parseInt(groups[7]!, 16);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

/** What one visitor is counted as by the rate limits of both servers: its network (visitorNetwork). */
export const rateLimitClient = visitorNetwork;
