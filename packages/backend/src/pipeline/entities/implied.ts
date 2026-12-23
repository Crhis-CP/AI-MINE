// Which countries an article involves without naming them, and why: a mine it names lies there, or a deal it reports
// waits for that country's stock exchange. Pure, and read by nothing yet: a reading for the place roles (TASK-1042),
// which decide whether to take it. A listing alone says nothing: "(TSXV: CTN)" after a name would tie every small
// explorer to Canada, so an exchange counts only where the text says its approval is needed or given.
import { assetsNamed } from "./assets.ts";
import type { LoadedIndex } from "./store.ts";

export interface ImpliedCountry {
  /** ISO 3166-1 alpha-2. */
  country: string;
  /** ISO 3166-2, when the relation gives the province. */
  region: string | null;
  because: { kind: "asset"; assetId: string; sourceUrl: string } | { kind: "exchange_approval"; exchange: string; quote: string };
}

/** Exchanges by the names news gives them. Longer names first: TSX is also the start of TSX Venture. */
const EXCHANGES: ReadonlyArray<{ id: string; country: string; name: string }> = [
  { id: "TSXV", country: "CA", name: "TSX[- ]?V(?:enture(?: Exchange)?)?|多伦多(?:证券交易所)?创业(?:板|交易所)" },
  { id: "TSX", country: "CA", name: "Toronto Stock Exchange|TSX|多伦多证券交易所" },
  { id: "CSE", country: "CA", name: "Canadian Securities Exchange|加拿大证券交易所" },
  { id: "ASX", country: "AU", name: "Australian Securities Exchange|ASX|澳大利亚证券交易所|澳交所" },
  { id: "LSE", country: "GB", name: "London Stock Exchange|伦敦证券交易所|伦交所" },
  { id: "HKEX", country: "HK", name: "Hong Kong Stock Exchange|HKEX|香港联交所|港交所|联交所" },
  { id: "JSE", country: "ZA", name: "Johannesburg Stock Exchange|约翰内斯堡证券交易所|约堡证交所" },
];
const NAMES = EXCHANGES.map((e) => `(?<${e.id}>${e.name})`).join("|");
const WORD = "[A-Za-z0-9]";
// What stands between approval and an exchange may name others who give it (shareholders and the TSXV), never say where
// shares trade: "environmental approval, and its shares trade on ASX" is another body's approval.
const ELSEWHERE_ZH = "(?!上市(?!批准|核准)|挂牌|买卖|公告|披露|环保|环评|政府|部门|法院)";
const ELSEWHERE = "(?!\\b(?:on|in|en|sur|trad\\w*|list\\w*|cotiz\\w*|cot[ée]e?s?|shares?|stock|acci[óo]n|acciones)\\b(?! exchange))";
// 尚待包括 TSX Venture Exchange 在内的常规监管批准; subject to the approval of the TSX Venture Exchange; TSXV approval.
const APPROVAL = [
  new RegExp(
    `(?:尚?[待需须]|有待|取决于|获得?|经)[^。；;\\n]{0,20}?(?<!${WORD})(?:${NAMES})(?!${WORD}|\\s*[:：])(?:${ELSEWHERE_ZH}[^。；;，,\\n]){0,16}?(?:批准|核准|接纳|同意)`,
    "giu",
  ),
  new RegExp(
    `(?:approval|acceptance|aprobaci[óo]n|aceptaci[óo]n|approbation)s?\\s+(?:of|from|by|de|del|du|par|por)\\s+(?:(?:${ELSEWHERE}[^.;\\n]){0,40}?\\s)?(?<!${WORD})(?:${NAMES})(?!${WORD}|\\s*[:：])`,
    "giu",
  ),
  new RegExp(`(?<!${WORD})(?:${NAMES})(?!${WORD}|\\s*[:：])(?:['’]s)?\\s+(?:final\\s+|conditional\\s+)?(?:approval|acceptance)`, "giu"),
];

/** Every country `text` involves through a mine it names or an exchange whose approval it reports, each reason once. */
export function impliedCountries(library: Pick<LoadedIndex, "index" | "relations">, text: string): ImpliedCountry[] {
  const { index, relations } = library;
  const found: ImpliedCountry[] = [];
  for (const assetId of assetsNamed(index, text)) {
    // The mine's own place, or that of the larger one it is a part of.
    let at: string | undefined = assetId;
    for (let steps = 0; at && steps <= index.partOf.size && !relations.some((r) => r.entityId === at && r.kind === "located_in"); steps++)
      at = index.partOf.get(at);
    for (const r of relations) {
      if (r.entityId !== at || r.kind !== "located_in") continue;
      found.push({ country: r.value!.slice(0, 2), region: r.value!.length > 2 ? r.value : null, because: { kind: "asset", assetId, sourceUrl: r.sourceUrl } });
    }
  }
  const seen = new Set<string>();
  for (const pattern of APPROVAL)
    for (const m of text.matchAll(pattern)) {
      const exchange = EXCHANGES.find((e) => m.groups![e.id]);
      if (!exchange || seen.has(exchange.id)) continue;
      seen.add(exchange.id);
      found.push({ country: exchange.country, region: null, because: { kind: "exchange_approval", exchange: exchange.id, quote: m[0] } });
    }
  return found;
}
