import { z } from "zod";

// Existing Problem JSON, including the optional retry header companion.
export const Problem = z.strictObject({
  type: z.string(),
  title: z.string(),
  status: z.number(),
  detail: z.string(),
  code: z.string(),
  requestId: z.string(),
  retryAfter: z.number().optional(),
});
export type ProblemBody = z.infer<typeof Problem>;

/** How /api/v3 words a problem. Kept here because the site's freshness read answers with it too (public.ts). */
export const V3Problem = z.strictObject({
  code: z.string(),
  message: z.string(),
  request_id: z.string(),
  retry_after_seconds: z.int().positive().optional(),
});

export const ProblemResponse = {
  description: "Problem response",
  content: { "application/problem+json": { schema: Problem } },
};
