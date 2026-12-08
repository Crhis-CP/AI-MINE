import { z } from "zod";
import { ProblemResponse } from "./common.ts";

// 运维总览 (TASK-0775): the admin's first page. One read that answers "is the site doing its job, and does anything
// need me": what is wrong right now (the same findings the alerts send to Feishu, so they are seen even when sending is
// off), how long the model money lasts, whether the worker is alive, and what reached readers today and on each of the
// last days. Counts and plain words only: no error text, no key, no address.
const count = z.int().nonnegative();
const Day = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
const At = z.iso.datetime({ offset: true });

/** One thing wrong right now, as the alerts word it: now = readers affected, today = money or only the Owner can act, digest = follow-up. */
export const OpsProblem = z.strictObject({
  key: z.string(),
  level: z.enum(["now", "today", "digest"]),
  title: z.string(),
  impact: z.string().nullable(),
  heals: z.string().nullable(),
  action: z.string().nullable(),
  since: At.nullable(),
});

export const OpsOverview = z.strictObject({
  generated_at: At,
  /** Beijing date of "today" below. */
  today: Day,
  /**
   * The worker's last completed alert check (every ten minutes). checked is false when there is none within thirty
   * minutes or it could not be read; items is then empty and says nothing about health. checked_at: when it finished.
   */
  problems: z.strictObject({ checked: z.boolean(), checked_at: At.nullable(), items: z.array(OpsProblem).max(200) }),
  /** Each part below is null when it could not be read; the rest of the page still stands. */
  balance: z
    .strictObject({
      /** Average yuan a day over the last seven Beijing days with spend; null without any spend on record. */
      daily_spend: z.number().nonnegative().nullable(),
      /** Each provider whose balance can be read (DeepSeek today); empty before the first reading. */
      accounts: z
        .array(
          z.strictObject({
            service: z.string(),
            name: z.string(),
            yuan: z.number(),
            at: At,
            /** Older than three hours: the last known figure, not what the account holds now. */
            stale: z.boolean(),
            /** Whole days a fresh reading lasts at the recent daily spend; null when stale or without spend. */
            days: count.nullable(),
            /** Of the balance, money given by the provider and money topped up (TASK-1000); null when the provider does not split it. */
            granted: z.number().nullable(),
            topped_up: z.number().nullable(),
          }),
        )
        .max(20),
    })
    .nullable(),
  /** Each process role's last heartbeat; alive while it beat within three minutes. */
  processes: z
    .array(z.strictObject({ role: z.string(), alive: z.boolean(), at: At, release: z.string().nullable() }))
    .max(20)
    .nullable(),
  /** Beijing midnight until now, counted like the daily reconciliation; null when it could not be read. */
  flow_today: z.strictObject({ collected: count, public: count, selected: count }).nullable(),
  /** The daily reconciliation's stored days, oldest first (up to 30): what each complete day brought. */
  days: z
    .array(
      z.strictObject({
        day: Day,
        collected: count,
        public: count,
        selected: count,
        sources_enabled: count,
        sources_with_new: count,
      }),
    )
    .max(30)
    .nullable(),
  /**
   * 模型花费 (TASK-1000): each provider whose balance is read (DeepSeek), its last 14 Beijing days, oldest first. platform:
   * what the provider charged, measured from its balance going down between readings (every 30 minutes); null on a day
   * without a comparable reading; complete when the day is over and no reading followed a gap. ledger: what we recorded for
   * the calls to its models (tokens × the registered price), with the calls and tokens. null when it could not be read.
   */
  model_spend: z
    .array(
      z.strictObject({
        service: z.string(),
        name: z.string(),
        days: z
          .array(
            z.strictObject({
              day: Day,
              platform: z.strictObject({ spent: z.number().nonnegative(), topped_up: z.number().nonnegative(), complete: z.boolean() }).nullable(),
              ledger: z.strictObject({
                spent: z.number().nonnegative(),
                calls: count,
                cache_hit_tokens: count,
                cache_miss_tokens: count,
                output_tokens: count,
              }),
            }),
          )
          .max(31),
      }),
    )
    .max(20)
    .nullable(),
  /**
   * 信源 (TASK-0776): the news sources running now and where adding new ones stands; null when it could not be read.
   * Sources with problems right now are the problems items whose key starts with "sources." (the worker's check).
   */
  sources: z
    .strictObject({
      /** Enabled news sources by use: editorial (judged and shown), hot_signal (heat only), isolated (collected only: trials). */
      uses: z.strictObject({ editorial: count, hot_signal: count, isolated: count }),
      /** Of the editorial and hot-signal ones, by the last fetches: ok, failing (failed several times in a row), other (degraded, paused, not fetched yet). */
      health: z.strictObject({ ok: count, failing: count, other: count }),
      /** Per country (the jurisdiction's country code; null when a source has none), most running first. */
      countries: z
        .array(
          z.strictObject({
            country: z.string().nullable(),
            name: z.string(),
            running: count,
            ok: count,
            failing: count,
            /** Isolated sources: collected only, waiting to show they deliver. */
            trial: count,
            /** Candidates waiting to be probed, and candidates whose probe did not pass (retried later). */
            pending: count,
            parked: count,
          }),
        )
        .max(300),
      /** The automatic source pipeline (TASK-0770). mode: off (nothing probed), trial (probe and run trials, promote nothing), on. */
      pipeline: z.strictObject({
        mode: z.enum(["off", "trial", "on"]),
        states: z.strictObject({ pending: count, trial: count, promoted: count, parked: count, rejected: count, released: count, retired: count }),
        /** Why candidates are parked, in plain words, most first. */
        parked_reasons: z.array(z.strictObject({ label: z.string(), count })).max(30),
        promoted_week: count,
        rejected_week: count,
      }),
    })
    .nullable(),
});
export type OpsOverview = z.infer<typeof OpsOverview>;
export type OpsProblem = z.infer<typeof OpsProblem>;
export const opsOverviewSchemas = { OpsOverview, OpsProblem };
export const opsOverviewRoutes = {
  adminOpsOverview: {
    method: "GET" as const,
    url: "/api/admin/overview",
    schema: { operationId: "adminOpsOverview", response: { 200: OpsOverview, 401: ProblemResponse, 403: ProblemResponse, 503: ProblemResponse } },
  },
};
