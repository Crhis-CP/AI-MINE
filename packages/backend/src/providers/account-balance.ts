// How much money is left in the model account (TASK-0631). Read from the provider's own balance page for accounts that
// offer one, so the Owner hears "about three days left" before the account runs dry instead of after (TASK-0630).
import { addDays, beijingDate, beijingMidnight } from "@amp/contracts/time";
import { sql } from "../db.ts";
import { credential } from "../config.ts";
import { MODELS } from "./llm.ts";
import { registeredModelKey, resolveRegisteredModel } from "./model-registry.ts";

/** One account's money as the provider reports it; granted and topped-up are null when the provider does not split it. */
export interface BalanceParts {
  total: number;
  granted: number | null;
  topped: number | null;
}
/** Providers whose balance can be read with the same key that pays for the calls. The request is free. */
const READERS: Record<string, { host: string; url: string; read: (json: unknown) => BalanceParts | null }> = {
  deepseek: { host: "api.deepseek.com", url: "https://api.deepseek.com/user/balance", read: deepseekBalanceParts },
};

export const BALANCE_SETTING = "models.balance";
/** Warn while what is left pays for fewer days than this at the recent daily spend. */
export const BALANCE_WARN_DAYS = 3;
/** With no spend on record yet, warn below this many yuan. */
export const BALANCE_FLOOR_YUAN = 5;
/** A reading older than this says nothing about now. */
export const BALANCE_FRESH_MS = 3 * 3600_000;

export interface BalanceReading {
  /**
   * Yuan left on the provider's account with the least money among those in use (TASK-0641): one account's money cannot
   * pay for another account's calls, so the accounts are never added up. Older readings (TASK-0631) were a sum.
   */
  yuan: number;
  at: string;
  /** How many accounts (distinct keys) were read; absent in readings from before TASK-0641. */
  accounts?: number;
  /**
   * All accounts added up, and of it the granted and topped-up money (TASK-1000). The sum is what the next reading is
   * compared with to see what the provider charged in between; granted/topped are null when the provider does not split.
   */
  sum?: number;
  granted?: number | null;
  topped?: number | null;
}
export type BalanceState = Record<string, BalanceReading>;

const AMOUNT = /^-?\d+(\.\d+)?$/;
/**
 * DeepSeek: {"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":"110.00","granted_balance":"10.00",
 * "topped_up_balance":"100.00"}]}. Only CNY is counted.
 */
export function deepseekBalanceParts(json: unknown): BalanceParts | null {
  const infos = (json as { balance_infos?: unknown })?.balance_infos;
  if (!Array.isArray(infos)) return null;
  const cny = infos.filter((i) => i?.currency === "CNY" && AMOUNT.test(String(i?.total_balance)));
  if (!cny.length) return null;
  const part = (field: string) => (cny.every((i) => AMOUNT.test(String(i?.[field]))) ? cny.reduce((sum, i) => sum + Number(i[field]), 0) : null);
  return { total: cny.reduce((sum, i) => sum + Number(i.total_balance), 0), granted: part("granted_balance"), topped: part("topped_up_balance") };
}
export const deepseekBalance = (json: unknown): number | null => deepseekBalanceParts(json)?.total ?? null;

const hostOf = (url: string | null | undefined) => {
  try {
    return url ? new URL(url).hostname.toLowerCase() : null;
  } catch {
    return null;
  }
};

/** The distinct keys in use per provider: the models set in the environment and the connections registered in the admin. */
async function keysInUse(): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const add = (base: string | null | undefined, key: string | null | undefined) => {
    const host = hostOf(base);
    const service = Object.keys(READERS).find((s) => READERS[s]!.host === host);
    if (service && key) out.set(service, (out.get(service) ?? new Set()).add(key));
  };
  for (const spec of Object.values(MODELS)) {
    try {
      add(credential("models", spec.baseUrlEnv), credential("models", spec.apiKeyEnv));
    } catch {
      // A preset without credentials is simply not in use.
    }
  }
  const registered = await sql<{ id: string }[]>`SELECT id FROM ai.model_connections WHERE enabled AND passed_revision = revision`.catch(() => []);
  for (const row of registered) {
    try {
      const model = await resolveRegisteredModel(registeredModelKey(row.id));
      if (model) add(model.baseUrl, model.apiKey);
    } catch {
      // Stopped or changed between the two reads.
    }
  }
  return out;
}

/** The key that pays a provider's other services with the models' account, the environment's first; null when none is in use. */
export async function accountKey(service: string): Promise<string | null> {
  return [...((await keysInUse()).get(service) ?? [])][0] ?? null;
}

type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/**
 * Every 30 minutes: ask each provider that offers it how much is left and keep the answer. A provider that does not answer
 * keeps its earlier reading, which goes stale by itself; nothing here stops or changes any processing.
 */
export async function readAccountBalances(options: { fetch?: Fetch; now?: number } = {}): Promise<BalanceState> {
  const ask = options.fetch ?? (fetch as unknown as Fetch);
  const now = options.now ?? Date.now();
  const found: BalanceState = {};
  const [before] = await sql<{ value: BalanceState }[]>`SELECT value FROM settings WHERE key = 'models.balance'`;
  for (const [service, keys] of await keysInUse()) {
    let yuan = Number.POSITIVE_INFINITY;
    let sum = 0;
    let granted: number | null = 0;
    let topped: number | null = 0;
    let complete = true;
    for (const key of keys) {
      try {
        const res = await ask(READERS[service]!.url, {
          headers: { accept: "application/json", authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(10_000),
        });
        const left = res.ok ? READERS[service]!.read(await res.json()) : null;
        if (left === null) complete = false;
        else {
          yuan = Math.min(yuan, left.total);
          sum += left.total;
          granted = granted === null || left.granted === null ? null : granted + left.granted;
          topped = topped === null || left.topped === null ? null : topped + left.topped;
        }
      } catch {
        complete = false;
      }
    }
    // A provider is updated only when every account in use answered; otherwise its reading ages and becomes unknown.
    if (complete && keys.size)
      found[service] = {
        yuan: cents(yuan),
        at: new Date(now).toISOString(),
        accounts: keys.size,
        sum: cents(sum),
        granted: granted === null ? null : cents(granted),
        topped: topped === null ? null : cents(topped),
      };
  }
  if (Object.keys(found).length) {
    const days = await recordBalanceDays(before?.value ?? {}, found, now);
    await sql.begin(async (tx) => {
      await tx`INSERT INTO settings(key, value) VALUES('models.balance', ${sql.json(found as never)})
        ON CONFLICT(key) DO UPDATE SET value = settings.value || EXCLUDED.value`;
      await tx`INSERT INTO settings(key, value) VALUES('models.balance_days', ${sql.json(days as never)})
        ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    });
  }
  return found;
}

/** Average yuan a day over the last seven full Beijing days that have any spend on record; null when there is none. */
export async function recentDailySpend(now = Date.now()): Promise<number | null> {
  const day = (offset: number) => new Date(now + 8 * 3600_000 - offset * 86400_000).toISOString().slice(0, 10);
  const rows = await sql<{ amount: string }[]>`
    SELECT (settled_micros + unknown_micros)::text AS amount FROM ai.usage_sums
    WHERE kind = 'day' AND key >= ${day(7)} AND key <= ${day(1)} AND settled_micros + unknown_micros > 0`;
  if (!rows.length) return null;
  return rows.reduce((sum, r) => sum + Number(r.amount), 0) / rows.length / 1_000_000;
}

export interface LowBalance {
  service: string;
  yuan: number;
  /** Accounts the reading covers; 1 for readings from before TASK-0641. */
  accounts: number;
  /** Days the balance lasts at the recent daily spend; null when there is no spend on record. */
  days: number | null;
  daily: number | null;
}

/**
 * The providers about to run dry, from fresh readings, and the providers whose reading is fresh at all (TASK-0641). A
 * stale reading says nothing: an open warning stays open until a fresh reading shows the account was topped up.
 */
export async function lowBalances(now = Date.now()): Promise<{ low: LowBalance[]; fresh: string[] }> {
  const [row] = await sql<{ value: BalanceState }[]>`SELECT value FROM settings WHERE key = 'models.balance'`;
  const daily = await recentDailySpend(now);
  const low: LowBalance[] = [];
  const fresh: string[] = [];
  for (const [service, reading] of Object.entries(row?.value ?? {})) {
    if (!(now - Date.parse(reading.at) < BALANCE_FRESH_MS)) continue;
    fresh.push(service);
    const days = daily && daily > 0 ? reading.yuan / daily : null;
    if (days !== null ? days < BALANCE_WARN_DAYS : reading.yuan < BALANCE_FLOOR_YUAN)
      low.push({ service, yuan: reading.yuan, accounts: reading.accounts ?? 1, days, daily });
  }
  return { low, fresh };
}

export interface AccountDaysLeft {
  service: string;
  /** The yuan of the latest reading, and when it was read. */
  yuan: number;
  at: string;
  /** The reading is older than BALANCE_FRESH_MS: it is the last known figure, not what the account holds now. */
  stale: boolean;
  /** Whole days a fresh reading lasts at the recent daily spend; null without spend on record, and for a stale reading. */
  days: number | null;
  /** Of the reading, granted and topped-up money; null for readings that do not split it (and those from before TASK-1000). */
  granted?: number | null;
  topped_up?: number | null;
}

/**
 * Every account's latest reading, by service name. A reading is never removed (readAccountBalances keeps the earlier one
 * when a provider does not answer), so each entry says whether it is still fresh; no days are estimated from a stale one.
 */
export async function accountDaysLeft(now = Date.now()): Promise<AccountDaysLeft[]> {
  const [row] = await sql<{ value: BalanceState }[]>`SELECT value FROM settings WHERE key = ${BALANCE_SETTING}`;
  const daily = await recentDailySpend(now);
  return Object.entries(row?.value ?? {})
    .map(([service, reading]) => {
      const stale = !(now - Date.parse(reading.at) < BALANCE_FRESH_MS);
      return {
        service,
        yuan: reading.yuan,
        at: reading.at,
        stale,
        days: !stale && daily && daily > 0 ? Math.floor(reading.yuan / daily) : null,
        // Split only for a single account: with several, the balance shown is the poorest one's, not the sum. Readings
        // from before TASK-1000 have no split and carry no such fields.
        ...("granted" in reading || "topped" in reading
          ? {
              granted: (reading.accounts ?? 1) === 1 ? (reading.granted ?? null) : null,
              topped_up: (reading.accounts ?? 1) === 1 ? (reading.topped ?? null) : null,
            }
          : {}),
      };
    })
    .sort((a, b) => a.service.localeCompare(b.service));
}

const cents = (yuan: number) => Math.round(yuan * 100) / 100;

/**
 * 平台扣款 (TASK-1000): what the provider charged each Beijing day, measured from its own balance. Every reading is
 * compared with the one before: the balance going down is money charged, going up is a top-up. Kept 31 days.
 */
export const BALANCE_DAYS_SETTING = "models.balance_days";
const BALANCE_DAYS_KEPT = 31;
/** Two readings further apart than this leave a gap: what was charged in between still counts, but the day is not complete. */
const READING_GAP_MS = 2 * 3600_000;
/**
 * A reading taken this soon after Beijing midnight still closes the day before: the half-hourly job runs a few seconds
 * after :00, so the 23:30–00:00 charge belongs to the day it was made on, where our own record of the calls puts it.
 */
const MIDNIGHT_GRACE_MS = 5 * 60_000;
export interface BalanceDay {
  /** Yuan charged (the balance going down) and topped up (going up) between readings, on the day they were made. */
  spent: number;
  topped: number;
  /** Readings compared with the one before on this day; gaps: intervals that touched it and could not be placed on it. */
  readings: number;
  gaps: number;
  /** Epoch ms: where the first interval placed on this day starts and the last one ends, to see that the whole day is covered. */
  from?: number;
  to?: number;
}
export type BalanceDays = Record<string, Record<string, BalanceDay>>;

async function recordBalanceDays(before: BalanceState, now: BalanceState, at: number): Promise<BalanceDays> {
  const [row] = await sql<{ value: BalanceDays }[]>`SELECT value FROM settings WHERE key = 'models.balance_days'`;
  return addBalanceReadings(row?.value ?? {}, before, now, at);
}

const blankDay = (): BalanceDay => ({ spent: 0, topped: 0, readings: 0, gaps: 0 });

/**
 * Pure: the day ledger after comparing each provider's new reading with its previous one. The change between two
 * readings is placed on the Beijing day they were made on (MIDNIGHT_GRACE_MS). An interval that crosses midnight
 * further than that, is longer than READING_GAP_MS, or compares different accounts cannot be split between days: every
 * day it touches is marked with a gap, so none of them is shown as complete.
 */
export function addBalanceReadings(ledger: BalanceDays, before: BalanceState, now: BalanceState, at: number): BalanceDays {
  const oldest = beijingDate(at - (BALANCE_DAYS_KEPT - 1) * 86_400_000);
  const out: BalanceDays = {};
  for (const [service, days] of Object.entries(ledger)) out[service] = Object.fromEntries(Object.entries(days).filter(([d]) => d >= oldest));
  for (const [service, reading] of Object.entries(now)) {
    const prev = before[service];
    const days = out[service] ?? {};
    out[service] = days;
    const entry = (day: string) => {
      const found = days[day] ?? blankDay();
      days[day] = found;
      return found;
    };
    const start = prev ? Date.parse(prev.at) : Number.NaN;
    const startDay = Number.isFinite(start) && start < at ? beijingDate(start) : beijingDate(at);
    const day = beijingDate(Math.max(Number.isFinite(start) ? start : at, at - MIDNIGHT_GRACE_MS));
    const markGaps = () => {
      for (let d = startDay; d <= beijingDate(at); d = addDays(d, 1)) if (d >= oldest) entry(d).gaps++;
    };
    const comparable =
      prev && typeof prev.sum === "number" && typeof reading.sum === "number" && (prev.accounts ?? 1) === (reading.accounts ?? 1) && start < at;
    if (!comparable) {
      markGaps();
      continue;
    }
    const change = cents(prev.sum! - reading.sum!);
    const target = entry(day);
    if (change > 0) target.spent = cents(target.spent + change);
    else if (change < 0) target.topped = cents(target.topped - change);
    target.readings++;
    if (at - start > READING_GAP_MS || startDay !== day) markGaps();
    else {
      target.from = Math.min(target.from ?? start, start);
      target.to = Math.max(target.to ?? at, at);
    }
  }
  return out;
}

/** A past day whose charge is known whole: no gap, and placed intervals that reach from its midnight to the next. */
export function balanceDayComplete(day: string, entry: BalanceDay, today: string): boolean {
  if (day >= today || entry.gaps > 0 || entry.readings === 0 || entry.from === undefined || entry.to === undefined) return false;
  return entry.from <= beijingMidnight(day).getTime() + MIDNIGHT_GRACE_MS && entry.to >= beijingMidnight(addDays(day, 1)).getTime();
}

export interface ModelSpendDay {
  day: string;
  /** From the provider's balance; null on a day with no comparable reading. complete: no gap that day (and the day is over). */
  platform: { spent: number; topped_up: number; complete: boolean } | null;
  /** From our own record of every call to this provider's models: tokens × the registered price. */
  ledger: { spent: number; calls: number; cache_hit_tokens: number; cache_miss_tokens: number; output_tokens: number };
}

/** The model names of a provider's calls in our record (DeepSeek's are deepseek-…). */
const MODEL_PREFIX: Record<string, string> = { deepseek: "deepseek" };
/** What else the same account pays for; these requests name no model. */
const OTHER_SERVICES: Record<string, string[]> = { deepseek: ["deepseek-ocr"] };

/**
 * The last `days` Beijing days of one provider, oldest first: what the provider charged by its balance, next to what we
 * recorded for the calls to its models. Live calls only; replays and imports are not charged again.
 */
export async function modelSpendDays(service: string, days = 14, now = Date.now()): Promise<ModelSpendDay[]> {
  const prefix = MODEL_PREFIX[service];
  const today = beijingDate(now);
  const list = Array.from({ length: days }, (_, i) => beijingDate(now - (days - 1 - i) * 86_400_000));
  const since = new Date(Date.parse(`${list[0]}T00:00:00+08:00`));
  const [ledgerRow] = await sql<{ value: BalanceDays }[]>`SELECT value FROM settings WHERE key = 'models.balance_days'`;
  const rows = prefix
    ? await sql<{ day: string; calls: number; spent: string | null; hit: string | null; miss: string | null; output: string | null }[]>`
        SELECT pg_catalog.to_char(started_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day, count(*)::int AS calls,
          sum(cost) FILTER (WHERE currency = 'CNY' AND cost_basis IN ('actual','estimated'))::text AS spent,
          sum((usage->>'prompt_cache_hit_tokens')::bigint)::text AS hit,
          sum((usage->>'prompt_cache_miss_tokens')::bigint)::text AS miss,
          sum((usage->>'completion_tokens')::bigint)::text AS output
        FROM receipt_attempts
        WHERE origin = 'live' AND started_at >= ${since} AND (model LIKE ${`${prefix}%`} OR service = ANY(${OTHER_SERVICES[service] ?? []}::text[]))
        GROUP BY 1`
    : [];
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const platform = ledgerRow?.value?.[service] ?? {};
  return list.map((day) => {
    const p = platform[day];
    const r = byDay.get(day);
    return {
      day,
      platform: p && p.readings > 0 ? { spent: p.spent, topped_up: p.topped, complete: balanceDayComplete(day, p, today) } : null,
      ledger: {
        spent: cents(Number(r?.spent ?? 0)),
        calls: r?.calls ?? 0,
        cache_hit_tokens: Number(r?.hit ?? 0),
        cache_miss_tokens: Number(r?.miss ?? 0),
        output_tokens: Number(r?.output ?? 0),
      },
    };
  });
}
