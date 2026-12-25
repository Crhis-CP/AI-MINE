// The quoted text of the cards that quote a post, in one read for all of them, on the server and in the browser alike.
import type { QuotedText } from "../item/body.ts";
import { batches } from "../saved/list.ts";
import type { Card } from "./card.tsx";
import type { SiteQuotes } from "./quote.ts";

/** By the card's report. `read` asks for a hundred ids at most; a failed read, told to `failed`, leaves its cards without their quotes. */
export async function quotesOf(cards: Card[], read: (ids: string) => Promise<SiteQuotes>, failed = () => {}): Promise<Record<string, QuotedText>> {
  const ids = cards.filter((card) => card.item.social_post?.quoted).map((card) => card.item.id);
  const answers = await Promise.all(
    batches(ids).map((some) =>
      read(some.join(",")).catch(() => {
        failed();
        return { items: [] };
      }),
    ),
  );
  const quoted: Record<string, QuotedText> = {};
  for (const { id, x } of answers.flatMap(({ items }) => items)) if (x?.quoted) quoted[id] = { text: x.quoted.text, translation: x.quoted.translation ?? null };
  return quoted;
}
