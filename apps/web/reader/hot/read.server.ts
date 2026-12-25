// The ranking as its page needs it. It is the site's web form only (AC-OUT-22), so it is read from the site's own answer.
import { z } from "zod";
import { readSite } from "../lib/api.server.ts";

const Hot = z.object({
  computedAt: z.string().nullable(),
  windowHours: z.number(),
  entries: z.array(
    z.object({
      rank: z.number(),
      story: z.object({ publicId: z.string(), title: z.string() }),
      heat: z.number(),
      trend: z.enum(["up", "down", "flat", "new", "unknown"]),
      trendPct: z.number().nullable(),
      badges: z.array(z.enum(["surge", "new", "rising"])),
      participantCount: z.number(),
      sourceCount: z.number(),
      sourceNames: z.array(z.string()),
      spark: z.array(z.number().nullable()),
      summary: z.string().nullable(),
      latest: z.string().nullable(),
    }),
  ),
});
export type HotEntry = z.infer<typeof Hot>["entries"][number];

export const readRanking = async (request: Request) => (await readSite(request, "/api/site/hot", Hot)).body;
