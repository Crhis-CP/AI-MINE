/**
 * 底账和数据库里的同一份文件。先按官方网址认（转载网址也算）；网址都对不上再按文号认，
 * 只对出一份才算，对出好几份就不合并、报出来。
 */
import { normalizeUrl } from "@amp/backend/lib/url";
import type { LawDocument } from "@amp/industry/laws";
import type { LawListed } from "@amp/contracts/http/laws";
import { foldLaw } from "./search.ts";
import { lawLabel } from "./shape.ts";

export interface Matches {
  /** 底账编号 → 库里的编号；第一个是正主，页面用它读全文。 */
  policies: ReadonlyMap<string, readonly string[]>;
  /** 只按文号认、对出好几份的。 */
  unclear: readonly { document: string; policies: readonly string[] }[];
}

export const urlKey = (url: string) => normalizeUrl(url) ?? url;
/** 中国的文号全国不重复；阿根廷各机关的“决议 90/2026”会重号，还要公布日相同。 */
const numberKey = (place: string, label: string, number: string | null, published: string | null) =>
  number ? [place, foldLaw(label), /\p{Script=Han}/u.test(number) ? "" : published].join("|") : null;

export function matchRegister(
  documents: readonly LawDocument[],
  library: readonly Pick<LawListed, "id" | "url" | "place" | "label" | "number" | "published">[],
): Matches {
  const byUrl = Map.groupBy(library, (row) => urlKey(row.url));
  const byNumber = Map.groupBy(library, (row) => numberKey(row.place.code, row.label, row.number, row.published));
  const policies = new Map<string, string[]>(),
    unclear: { document: string; policies: string[] }[] = [];
  for (const document of documents) {
    const same = [document.url, ...(document.aliases ?? [])].flatMap((url) => byUrl.get(urlKey(url)) ?? []);
    const label = lawLabel(document.instrument, document.number, document.title);
    const key = numberKey(document.place, label, document.number, document.dates.published);
    const alike = same.length || !key ? [] : (byNumber.get(key) ?? []);
    const found = [...new Set((same.length ? same : alike).map((row) => row.id))];
    if (same.length || found.length === 1) policies.set(document.id, found);
    else if (found.length) unclear.push({ document: document.id, policies: found });
  }
  return { policies, unclear };
}
