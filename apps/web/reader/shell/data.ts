// What the layout reads once per document for the shell (TASK-0793): the filing numbers and the product-update
// version (site metadata), and the content versions the page was read at, for the content guard. A part that could
// not be read is left out, never invented: no numbers, no unread mark, and the guard re-reads the page once.
import { useRouteLoaderData } from "react-router";
import type { SiteFilings } from "@amp/contracts/http/public";

export type ServedVersion = { version: string; withdrawalVersion: string } | null;
export type ShellData = { filings: SiteFilings; changelogVersion: string | null; contentVersion: ServedVersion };

export const NO_FILINGS: SiteFilings = { icp: null, publicSecurity: null, newsLicense: null };
const EMPTY: ShellData = { filings: NO_FILINGS, changelogVersion: null, contentVersion: null };

/** The layout's id stays "public-layout" (scripts/verify/web-split.ts recognises a public build by it). */
export function useShellData(): ShellData {
  return useRouteLoaderData<ShellData>("public-layout") ?? EMPTY;
}

export function hasFilings(filings: SiteFilings): boolean {
  return !!(filings.icp || filings.publicSecurity || filings.newsLicense);
}
