// Which reader pages the public host serves (DEC-79): the old ones compiled from app/, or the rewrite in reader/.
// One process setting, READER_IMPL, read once when the web process starts; server.ts imports only the chosen build.
// No imports, so the server, the tests and the checks read the same few lines.

export type ReaderImpl = "old" | "new";

/**
 * What the public host serves when READER_IMPL is unset. Changing this line is the reader cutover (plan 3.10);
 * apps/web/tests/reader-routes.test.ts refuses "new" until the rewrite has every page the release and smoke checks open.
 */
export const DEFAULT_READER_IMPL: ReaderImpl = "old";

/** The build directory under apps/web/build of each implementation. */
export const READER_BUILD = { old: "public", new: "reader" } as const satisfies Record<ReaderImpl, string>;

/**
 * READER_IMPL as set. Unset or empty means the default: docker-compose passes an unset variable as an empty string.
 * Null when the value cannot be read; server.ts then says so in its start log and serves the default.
 */
export function readerImplSetting(env: Readonly<Record<string, string | undefined>> = process.env): ReaderImpl | null {
  const raw = env.READER_IMPL?.trim();
  if (!raw) return DEFAULT_READER_IMPL;
  return raw === "old" || raw === "new" ? raw : null;
}

// ── Page by page (TASK-0790/0791): the old reader stays the default and only the pages listed below come from the
// rewrite. Each switched page is one release of its own; `.env` READER_IMPL=old sends every page back to the old
// reader without a release, READER_IMPL=new serves the whole rewrite (the Owner preview).

/** The pages that can be switched one at a time: the addresses each answers, with or without /en and a final slash. */
export const READER_PAGES = {
  // The article page and its original reading (/items/:id/original) are one page: they switch together, so the
  // 中文/原文 switch never crosses builds (TASK-0901).
  item: /^\/(?:en\/)?items\/[^/]+(?:\/original)?\/?$/,
  // 精选 and 全部动态 switch together (TASK-0908): the phone's scope switch between them never crosses builds.
  home: /^\/(?:en\/?)?$/,
  all: /^\/(?:en\/)?all\/?$/,
  // 法规政策动态 (TASK-0924): the home and its lists only; reports and documents switch with their own pages.
  policies: /^\/(?:en\/)?policies\/?$/,
  // 金属价格 (TASK-0941): one address; what is chosen on it is in the query.
  metals: /^\/(?:en\/)?metals\/?$/,
  // Agent 接入 (TASK-1011): one page of its own, no list or reading page links into another build.
  agent: /^\/(?:en\/)?agent\/?$/,
  // 关于 (TASK-0943).
  about: /^\/(?:en\/)?about\/?$/,
  // 收藏 (TASK-0944): one address; the kind shown is in the query.
  starred: /^\/(?:en\/)?starred\/?$/,
  // 分类 (TASK-0945): the directory only; a topic's own page (/topics/:slug) is not rewritten yet.
  topics: /^\/(?:en\/)?topics\/?$/,
} as const satisfies Record<string, RegExp>;
export type ReaderPage = keyof typeof READER_PAGES;

/**
 * The pages the public host serves from the rewrite while READER_IMPL is unset. Adding a page here is that page's
 * cutover; apps/web/tests/reader-routes.test.ts refuses a page the rewrite does not route.
 */
export const NEW_READER_PAGES: readonly ReaderPage[] = ["item", "home", "all", "agent", "metals", "about", "starred", "topics"];

/** The page an address belongs to, or null. A single-fetch data address (`.data`, `/_.data`) belongs to its page. */
export function readerPageOf(pathname: string): ReaderPage | null {
  const page = pathname.replace(/\/_\.data$/, "/").replace(/\.data$/, "");
  for (const [name, pattern] of Object.entries(READER_PAGES)) if (pattern.test(page)) return name as ReaderPage;
  return null;
}

/**
 * Which build answers an address under a READER_IMPL setting: unset serves NEW_READER_PAGES from the rewrite and
 * everything else from the old reader; "old" and "new" serve everything from one build.
 */
export function readerBuildFor(pathname: string, setting: ReaderImpl | "pages", pages: readonly ReaderPage[] = NEW_READER_PAGES): ReaderImpl {
  if (setting !== "pages") return setting;
  const page = readerPageOf(pathname);
  return page && pages.includes(page) ? "new" : "old";
}

/**
 * READER_IMPL as set, page by page: unset or empty is "pages" (the default build plus NEW_READER_PAGES), "old" and
 * "new" are whole-site. Null when the value cannot be read; server.ts then says so and serves the unset behaviour.
 */
export function readerRouting(env: Readonly<Record<string, string | undefined>> = process.env): ReaderImpl | "pages" | null {
  const raw = env.READER_IMPL?.trim();
  if (!raw) return DEFAULT_READER_IMPL === "new" ? "new" : "pages";
  return raw === "old" || raw === "new" ? raw : null;
}

/**
 * The address a browser running one build must load as a whole document instead of navigating to inside the page:
 * an address the other build answers. In-page refreshes of the address being shown never leave (a reader on a page
 * READER_IMPL=old sent back would otherwise reload forever). The client only knows NEW_READER_PAGES, so under a
 * whole-site value a cross-build press is one ordinary full page load that the server answers as configured.
 */
export function leavesBuild(build: ReaderImpl, from: string, to: string): boolean {
  if (from === to) return false;
  return readerBuildFor(to, "pages") !== build;
}
