// The side reads the news lists make on the server beside their v3 list (TASK-0906, TASK-0907), each for a reason of its
// own and each failing on its own with a short deadline: the hotspot board's heat and trend are the site's web form only
// (/api/site/hot, AC-OUT-22); a quoted post's text carries the source's redistribution permission, so v3 lists leave it
// out and the few cards that quote a post read it from the site's reading answer (/api/site/items/:id).
import { z } from "zod";
import type { QuotedText } from "../item/body.ts";
import { readSite } from "../lib/api.server.ts";
import type { Card } from "./card.tsx";
import type { HotEntry } from "./hot.tsx";

/** The site's hotspot answer, as much of it as the board shows. */
const SiteHot = z.object({
  entries: z.array(
    z.object({
      rank: z.number(),
      story: z.object({ publicId: z.string().nullable(), title: z.string() }),
      heat: z.number(),
      trend: z.enum(["up", "down", "flat", "new", "unknown"]),
      representative: z.object({ id: z.string() }).nullable(),
    }),
  ),
});
/** A quoted post's text and translation from the site's reading answer. */
const SiteQuote = z.object({
  x: z
    .object({ quoted: z.object({ text: z.string(), translation: z.string().nullable().optional() }).nullable().optional() })
    .nullable()
    .optional(),
});

/** The board's first five events (the old lists' strip, loadHotStrip); null when the read fails. */
export function readHot(request: Request): Promise<HotEntry[] | null> {
  return readSite(request, "/api/site/hot", SiteHot, {}, 3000).then(
    (read) =>
      read.body.entries.slice(0, 5).map(
        (e): HotEntry => ({
          rank: e.rank,
          title: e.story.title,
          heat: e.heat,
          trend: e.trend,
          storyId: e.story.publicId,
          itemId: e.representative?.id ?? null,
        }),
      ),
    () => null,
  );
}

/** The quoted text of each card that quotes a post, read alongside; a failed read leaves that card without it. */
export async function readQuotes(request: Request, cards: Card[]): Promise<Record<string, QuotedText>> {
  const quotes = await Promise.all(
    cards
      .filter((card) => card.item.social_post?.quoted)
      .map((card) =>
        readSite(request, `/api/site/items/${encodeURIComponent(card.item.id)}`, SiteQuote, {}, 3000).then(
          (read) => [card.item.id, read.body.x?.quoted ?? null] as const,
          () => [card.item.id, null] as const,
        ),
      ),
  );
  const quoted: Record<string, QuotedText> = {};
  for (const [id, quote] of quotes) if (quote) quoted[id] = { text: quote.text, translation: quote.translation ?? null };
  return quoted;
}
