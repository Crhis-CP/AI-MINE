// A page's search and share tags (TASK-0901), as the old pages write them (app/lib/seo.ts pageMeta, breadcrumbLd):
// each language is its own page (canonical) and both versions point at each other (hreflang), Chinese standing for
// every other language. The site address comes from the loader (SITE_URL on the server), never from the browser, so
// a page reads the same after a client navigation. apps/web/tests/reader-item-copy.test.ts holds this to the old helper
// while the old reader exists.
import type { MetaDescriptor } from "react-router";
import { SITE } from "@amp/industry/site";
import { LOGO_PATH } from "../../app/lib/icons.ts";
import { basePath, type Locale, localizedPath } from "../i18n/locale.ts";

/** The English interface's description in search results (TASK-0590), as in app/lib/seo.ts. */
export const SITE_DESCRIPTION_EN =
  "AI-MINE follows global metal mining: companies and projects, markets and technology, laws and policies by country, and metal prices, with story timelines and daily, weekly and monthly reports.";

/** The home page's title in English, the old phrase book's for SITE.homeTitle (reader-feed-copy.test.ts holds it there). */
export const HOME_TITLE_EN = "AI-MINE (AI Mining Policy) — Global mining news, policy and metal prices";

/** The address crawlers read. Server only: loaders pass it to the page. */
export function siteAddress(): string {
  return (process.env.SITE_URL || SITE.defaultUrl).replace(/\/+$/, "");
}

/** "<title> · AI-MINE": the site's name is the same in both languages. */
export function titled(title: string): string {
  return `${title} · ${SITE.webName}`;
}

export type PageMeta = {
  /** The site address, from the loader. */
  base: string;
  locale: Locale;
  title: string;
  /** The title as it is, without the site's name after it (the home page's title already names the site). */
  rawTitle?: boolean;
  description?: string | null;
  /** The page's Chinese address; the English one is derived. */
  path: string;
  image?: string;
  type?: "website" | "article";
  noindex?: boolean;
  jsonLd?: unknown;
};

export function pageMeta(input: PageMeta): MetaDescriptor[] {
  const { base, locale } = input;
  const english = locale === "en";
  const zhPath = basePath(input.path);
  const zhUrl = `${base}${zhPath}`;
  const enUrl = `${base}${localizedPath(zhPath, "en")}`;
  const description = input.description || (english ? SITE_DESCRIPTION_EN : SITE.description);
  const url = english ? enUrl : zhUrl;
  const image = input.image ? (input.image.startsWith("http") ? input.image : `${base}${input.image}`) : `${base}/og/site.png`;
  const tags: MetaDescriptor[] = [
    { title: input.rawTitle ? input.title : titled(input.title) },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: url },
    { property: "og:site_name", content: SITE.webName },
    { property: "og:type", content: input.type ?? "website" },
    { property: "og:title", content: input.title },
    { property: "og:description", content: description },
    { property: "og:url", content: url },
    { property: "og:image", content: image },
    { property: "og:image:width", content: "1200" },
    { property: "og:image:height", content: "630" },
    { property: "og:locale", content: english ? "en_US" : SITE.locale.replace("-", "_") },
    { property: "og:locale:alternate", content: english ? SITE.locale.replace("-", "_") : "en_US" },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: input.title },
    { name: "twitter:description", content: description },
    { name: "twitter:image", content: image },
  ];
  if (input.noindex) tags.push({ name: "robots", content: "noindex, follow" });
  else
    tags.push(
      { tagName: "link", rel: "alternate", hrefLang: SITE.locale, href: zhUrl },
      { tagName: "link", rel: "alternate", hrefLang: "en", href: enUrl },
      { tagName: "link", rel: "alternate", hrefLang: "x-default", href: zhUrl },
    );
  if (input.jsonLd) tags.push({ "script:ld+json": input.jsonLd });
  return tags;
}

export function breadcrumbLd(base: string, items: Array<{ name: string; path: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: `${base}${it.path}` })),
  };
}

/** The publisher, on the home page. */
export function organizationLd(base: string) {
  const founder = SITE.organization.founder;
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: SITE.webName,
    alternateName: SITE.organization.name,
    url: base,
    logo: `${base}${LOGO_PATH}`,
    ...(founder
      ? {
          founder: {
            "@type": "Person",
            name: founder.name,
            ...(founder.description ? { description: founder.description } : {}),
            ...(founder.url ? { sameAs: [founder.url] } : {}),
          },
        }
      : {}),
  };
}

/** The site's name for search results, on the home page (the Chinese name as its alternate). */
export function websiteLd(base: string) {
  return { "@context": "https://schema.org", "@type": "WebSite", name: SITE.webName, alternateName: SITE.name, url: `${base}/` };
}
