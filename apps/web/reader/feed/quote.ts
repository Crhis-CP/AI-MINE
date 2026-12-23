// A quoted post's text carries the source's redistribution permission, so the public lists leave it out: the few cards that
// quote a post read it from the site's reading answer (/api/site/items/:id), of which this is the part they show.
import { z } from "zod";

/** The quoted post's text and translation. */
export const SiteQuote = z.object({
  x: z
    .object({ quoted: z.object({ text: z.string(), translation: z.string().nullable().optional() }).nullable().optional() })
    .nullable()
    .optional(),
});
