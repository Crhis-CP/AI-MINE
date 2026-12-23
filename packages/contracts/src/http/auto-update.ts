import { z } from "zod";
import { ProblemResponse } from "./common.ts";

const at = z.iso.datetime({ offset: true });
/** What the server's own updater (deploy/auto_update.py) last said, and the one switch the back office has over it. */
export const AutoUpdate = z.strictObject({
  /** What a person should hear first. Besides the updater's own phases: a pause just lifted, silence, an updater that cannot finish, and a site that may be ill. */
  state: z.enum(["idle", "waiting", "downloading", "installing", "observing", "rolling_back", "blocked", "paused", "resumed", "silent", "stuck", "trouble"]),
  message: z.string(),
  release: z.string().nullable(),
  candidate: z.strictObject({ release: z.string(), install_after: at }).nullable(),
  last: z
    .strictObject({ release: z.string(), outcome: z.enum(["installed", "rolled_back", "aborted", "handover"]), reason: z.string().nullable(), at })
    .nullable(),
  note: z.string().nullable(),
  updated_at: at,
  pause: z.strictObject({ reason: z.string(), at }).nullable(),
});
/** null: this deployment has no updater. */
export const AutoUpdateResponse = z.strictObject({ update: AutoUpdate.nullable() });
export const AutoUpdateActionRequest = z.strictObject({ action: z.enum(["pause", "resume"]), reason: z.string().trim().min(1).max(500) });
/** Only what was stored: nothing is read back that could fail after the switch has been set. */
export const AutoUpdateActionResponse = z.strictObject({ paused: z.boolean() });

export const autoUpdateSchemas = { AutoUpdate, AutoUpdateResponse, AutoUpdateActionRequest, AutoUpdateActionResponse };
export const autoUpdateRoutes = {
  autoUpdate: {
    method: "GET" as const,
    url: "/api/admin/auto-update",
    schema: { operationId: "autoUpdate", response: { 200: AutoUpdateResponse, 401: ProblemResponse, 403: ProblemResponse, 503: ProblemResponse } },
  },
  autoUpdateAction: {
    method: "POST" as const,
    url: "/api/admin/auto-update/actions",
    schema: {
      operationId: "autoUpdateAction",
      body: AutoUpdateActionRequest,
      response: { 200: AutoUpdateActionResponse, 400: ProblemResponse, 401: ProblemResponse, 403: ProblemResponse, 503: ProblemResponse },
    },
  },
};
