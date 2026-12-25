// A quoted post's text carries the source's redistribution permission, so the public lists leave it out: the cards that
// quote a post read it from the site's own answer for a set of items (/api/site/items/saved), of which this is the part
// they show.
import { z } from "zod";

/** The quoted posts' texts and translations. */
export const SiteQuotes = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      x: z
        .object({ quoted: z.object({ text: z.string(), translation: z.string().nullable().optional() }).nullable().optional() })
        .nullable()
        .optional(),
    }),
  ),
});
export type SiteQuotes = z.infer<typeof SiteQuotes>;
