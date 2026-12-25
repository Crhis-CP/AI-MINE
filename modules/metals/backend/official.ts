// What the fetchers of several official sources share: one day as a period, and a request that stays on its page.
import { monthDay } from "@amp/contracts/time";
import { type MetalPriceSource, onSourceHost } from "./registry.ts";
import type { PageGetter, Period } from "./types.ts";

export const dayPeriod = (day: string): Period => ({ start: day, end: day, label: `${day.slice(0, 4)}年${monthDay(day)}` });

/** The shared transport does not apply source hosts to each redirect hop, so any redirect is refused altogether here. */
export async function officialPage(source: MetalPriceSource, get: PageGetter, url: string, options: { maxBytes?: number } = {}) {
  if (!onSourceHost(source, url)) throw new Error(`${source.name}地址不在登记的 https 主机上`);
  const response = await get(url, { ...options, maxRedirects: 0, retryDropped: true });
  if (response.url !== url) throw new Error(`${source.name}请求发生跳转`);
  if (response.status !== 200) throw new Error(`${source.name}返回 HTTP ${response.status}`);
  return response;
}
