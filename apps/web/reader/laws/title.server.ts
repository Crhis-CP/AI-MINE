import { headlineParts } from "../story/title.server.ts";
import { plain } from "../lib/held.ts";

/** A headline in pieces that stay whole: cut where its words end, and never where held.ts holds a number to what it counts. */
export function titleParts(headline: string): string[] {
  const parts: string[] = [];
  let at = 0,
    open = false;
  for (const { length } of headlineParts(plain(headline))) {
    const from = at;
    for (let left = length; left > 0 || headline[at] === "\u2060"; at++) if (headline[at] !== "\u2060") left--;
    const piece = headline.slice(from, at);
    if (open) parts[parts.length - 1] += piece;
    else parts.push(piece);
    open = /[\u2060\u00a0]$/.test(piece);
  }
  return parts;
}
