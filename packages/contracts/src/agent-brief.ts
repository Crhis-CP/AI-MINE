// What an outside agent may ask of its daily brief, as plain values: the page that builds the address uses them without
// the schemas (http/agent.ts), which would bring the schema library into its first download.

/**
 * Metal codes for agent addresses: ASCII so a copied address stays readable (no %E9%93%9C), mapped one-to-one to the
 * site's mineral tags (industry/taxonomy MINERAL_TAGS; tests/agent-brief.test.ts keeps the lists equal).
 */
export const AGENT_METAL_CODES = [
  "cu",
  "au",
  "ag",
  "zn",
  "pb",
  "li",
  "ni",
  "co",
  "mo",
  "iron-ore",
  "fe",
  "bauxite",
  "al",
  "ree",
  "w",
  "sb",
  "sn",
  "mn",
  "cr",
  "pgm",
] as const;
export type AgentMetal = (typeof AGENT_METAL_CODES)[number];
export const AGENT_METALS: Record<AgentMetal, string> = {
  cu: "铜",
  au: "金",
  ag: "银",
  zn: "锌",
  pb: "铅",
  li: "锂",
  ni: "镍",
  co: "钴",
  mo: "钼",
  "iron-ore": "铁矿石",
  fe: "铁",
  bauxite: "铝土矿",
  al: "铝",
  ree: "稀土",
  w: "钨",
  sb: "锑",
  sn: "锡",
  mn: "锰",
  cr: "铬",
  pgm: "铂族金属",
};
export const AGENT_BRIEF_MAX = { country: 5, metal: 5 } as const;
/** The address of a brief with only the choices that differ from the defaults; the page, the guide and tests build it here. */
export function briefPath(q: { countries?: readonly string[]; metals?: readonly string[]; mode?: "selected" | "all"; law?: boolean; window?: "24h" | "7d" }) {
  const parts: string[] = [];
  if (q.countries?.length) parts.push(`country=${q.countries.join(",")}`);
  if (q.metals?.length) parts.push(`metal=${q.metals.join(",")}`);
  if (q.mode === "all") parts.push("mode=all");
  if (q.law === false) parts.push("law=0");
  if (q.window === "7d") parts.push("window=7d");
  return `/api/v1/agent/brief${parts.length ? `?${parts.join("&")}` : ""}`;
}
