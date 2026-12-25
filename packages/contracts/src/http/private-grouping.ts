import { z } from "zod";

/** A scoring nomination is separate from a completed current-material identity/value decision. */
export const NewsGroupingDiagnostic = z
  .strictObject({
    materialRevision: z.number().int().positive(),
    inputRevision: z.number().int().positive().nullable(),
    status: z.enum(["pending", "complete", "failed"]),
    selectionCandidate: z.boolean().nullable(),
    addsValue: z.boolean().nullable(),
    reason: z.string().nullable(),
    receiptId: z.number().int().positive().nullable(),
    error: z.string().nullable(),
  })
  .refine(
    (value) => value.status !== "complete" || (value.inputRevision === value.materialRevision && value.addsValue !== null && !!value.reason?.trim()),
    "A completed grouping decision requires current material identity and an explicit value judgement",
  );

export type NewsGroupingDiagnostic = z.infer<typeof NewsGroupingDiagnostic>;
export const schemas = { NewsGroupingDiagnostic };
