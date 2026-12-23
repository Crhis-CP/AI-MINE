import { z } from "zod";
import { CATEGORY_FILTER_KEYS } from "../taxonomy.ts";
import { isValidDate, isoWeekRange } from "../time.ts";
import { ProblemResponse } from "./common.ts";

const integer = (max: number, fallback: string) =>
  z
    .string()
    .regex(/^\d+$/)
    .refine((v) => Number(v) >= 1 && Number(v) <= max)
    .default(fallback);
const list = { window: z.enum(["24h", "7d"]).default("24h"), category: z.enum(CATEGORY_FILTER_KEYS).optional(), limit: integer(30, "10") };
export const AgentLatestQuery = z.strictObject({ ...list, mode: z.enum(["selected", "all"]).default("selected") });
export const AgentSearchQuery = z.strictObject({
  ...list,
  window: z.enum(["24h", "7d"]).default("7d"),
  q: z
    .string()
    .trim()
    .refine((s) => [...s].length >= 2 && [...s].length <= 200),
});
/**
 * Metal codes for agent addresses: ASCII so a copied address stays readable (no %E9%93%9C), mapped one-to-one to the
 * site's mineral tags (industry/taxonomy MINERAL_TAGS; tests/agent-brief.test.ts keeps the lists equal). The codes are
 * a list of their own so the public pages, which carry the query schema, do not also carry the names.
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
/** Splits a comma list from an agent address; an absent value is no filter. */
export const agentList = (value: string | undefined): string[] => (value ? value.split(",") : []);
/** A comma list of distinct values, each matching `part`, at most `max` of them. */
const csv = (max: number, part: string, description: string) =>
  z
    .string()
    .regex(new RegExp(`^(?:${part})(?:,(?:${part})){0,${max - 1}}$`))
    .refine((value) => new Set(agentList(value)).size === agentList(value).length)
    .describe(description)
    .optional();
/**
 * The daily brief an outside agent reads on its own schedule (TASK-1010). Every choice is in the address, so the
 * server keeps no subscription: countries are alternatives, metals are alternatives, and both together narrow.
 */
export const AgentBriefQuery = z.strictObject({
  country: csv(AGENT_BRIEF_MAX.country, "[A-Z]{2}", "国家或地区的两位代码，逗号分隔，最多5个，如 AR,CL。"),
  metal: csv(AGENT_BRIEF_MAX.metal, AGENT_METAL_CODES.join("|"), "金属代码，逗号分隔，最多5个，如 cu,li。"),
  mode: z.enum(["selected", "all"]).default("selected"),
  law: z.enum(["0", "1"]).default("1"),
  window: z.enum(["24h", "7d"]).default("24h"),
  limit: integer(30, "10"),
});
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
export const AgentHotQuery = z.strictObject({ limit: integer(10, "10") });
export const AgentStoryQuery = z.strictObject({ limit: integer(50, "20") });
export const AgentStoryParams = z.strictObject({ publicId: z.string().min(1).max(128) });
export const AgentDateParams = z.strictObject({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isValidDate),
});
export const AgentWeekParams = z.strictObject({
  week: z
    .string()
    .regex(/^\d{4}-W\d{2}$/)
    .refine((value) => isoWeekRange(value) !== null),
});
export const AgentMonthParams = z.strictObject({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .refine((value) => isValidDate(`${value}-01`)),
});
export const AgentEmptyQuery = z.strictObject({});
export const AgentMarkdown = z.string();

/* @__NO_SIDE_EFFECTS__ */ // so that pages can leave the route table out: see `routes` in public.ts
function route(operationId: string, path: string, querystring: z.ZodObject = AgentEmptyQuery, params?: z.ZodObject) {
  return {
    method: "GET" as const,
    url: `/api/v1/agent${path}`,
    schema: {
      operationId,
      querystring,
      ...(params ? { params } : {}),
      response: { 200: AgentMarkdown, 304: z.undefined(), 400: ProblemResponse, 404: ProblemResponse, 429: ProblemResponse, 503: ProblemResponse },
    },
  };
}
/** Markdown is for interactive reading; existing JSON and MCP identities stay compatible. */
export const agentRoutes = {
  agentGuide: route("agentGuide", ""),
  agentLatest: route("agentLatest", "/latest", AgentLatestQuery),
  agentBrief: route("agentBrief", "/brief", AgentBriefQuery),
  agentSearch: route("agentSearch", "/search", AgentSearchQuery),
  agentHot: route("agentHot", "/hot", AgentHotQuery),
  agentStory: route("agentStory", "/stories/:publicId", AgentStoryQuery, AgentStoryParams),
  agentDaily: route("agentDaily", "/daily"),
  agentDailyDate: route("agentDailyDate", "/daily/:date", AgentEmptyQuery, AgentDateParams),
  agentWeekly: route("agentWeekly", "/weekly"),
  agentWeeklyWeek: route("agentWeeklyWeek", "/weekly/:week", AgentEmptyQuery, AgentWeekParams),
  agentMonthly: route("agentMonthly", "/monthly"),
  agentMonthlyMonth: route("agentMonthlyMonth", "/monthly/:month", AgentEmptyQuery, AgentMonthParams),
};
export const agentSchemas = { AgentMarkdown };
