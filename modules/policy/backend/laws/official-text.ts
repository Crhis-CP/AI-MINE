import { load } from "cheerio";
import { decodePolicyOriginal } from "../core/encoding.ts";

/** 官方网页或转出来的文字，核对引文用；编码声明互相打架的老网页按西欧编码读。 */
export function officialText(bytes: Uint8Array, type: string | null): string {
  let text: string;
  try {
    text = decodePolicyOriginal(bytes, type).text;
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes);
  }
  if (!/<(?:html|body|p|div|br)\b/i.test(text)) return text;
  const $ = load(text);
  $("script,style,noscript").remove();
  return $.root().text();
}
