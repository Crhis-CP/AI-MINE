// How much money is left in the model account (TASK-0631). Read from the provider's own balance page for accounts that
// offer one, so the Owner hears "about three days left" before the account runs dry instead of after (TASK-0630).
import { sql } from "../db.ts";
import { credential } from "../config.ts";
import { MODELS } from "./llm.ts";
import { registeredModelKey, resolveRegisteredModel } from "./model-registry.ts";
import { type Ledger, LEDGER_SETTING, type PlatformBill, accountId, addReading, platformBill } from "./balance-ledger.ts";

/** Providers whose balance can be read with the same key that pays for the calls. The request is free. */
const READERS: Record<string, { host: string; url: string; read: (json: unknown) => number | null }> = {
  deepseek: { host: "api.deepseek.com", url: "https://api.deepseek.com/user/balance", read: deepseekBalance },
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
}
export type BalanceState = Record<string, BalanceReading>;

/** DeepSeek: {"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":"110.00",...}]}. Only CNY is counted. */
export function deepseekBalance(json: unknown): number | null {
  const infos = (json as { balance_infos?: unknown })?.balance_infos;
  if (!Array.isArray(infos)) return null;
  const cny = infos.filter((i) => i?.currency === "CNY" && /^-?\d+(\.\d+)?$/.test(String(i?.total_balance)));
  return cny.length ? cny.reduce((sum, i) => sum + Number(i.total_balance), 0) : null;
}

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

type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/**
 * Every 30 minutes: ask each provider that offers it how much is left and keep the answer. A provider that does not answer
 * keeps its earlier reading, which goes stale by itself; nothing here stops or changes any processing.
 */
export async function readAccountBalances(options: { fetch?: Fetch; now?: number } = {}): Promise<BalanceState> {
  const ask = options.fetch ?? (fetch as unknown as Fetch);
  const now = options.now ?? Date.now();
  const found: BalanceState = {};
  // Each account's own reading also goes into the ledger the platform's daily bill is read from (TASK-0782).
  const ledger: { service: string; key: string; yuan: number }[] = [];
  for (const [service, keys] of await keysInUse()) {
    let yuan = Number.POSITIVE_INFINITY;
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
          yuan = Math.min(yuan, left);
          ledger.push({ service, key, yuan: left });
        }
      } catch {
        complete = false;
      }
    }
    // A provider is updated only when every account in use answered; otherwise its reading ages and becomes unknown.
    if (complete && keys.size) found[service] = { yuan: Math.round(yuan * 100) / 100, at: new Date(now).toISOString(), accounts: keys.size };
  }
  if (Object.keys(found).length)
    await sql`INSERT INTO settings(key, value) VALUES('models.balance', ${sql.json(found as never)})
      ON CONFLICT(key) DO UPDATE SET value = settings.value || EXCLUDED.value`;
  // The ledger never costs the warning: a failure is logged and the next round reads again.
  await recordReadings(ledger, new Date(now)).catch((error: unknown) =>
    console.warn(
      JSON.stringify({ level: "warn", msg: "balance ledger not updated", error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }),
    ),
  );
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
      return { service, yuan: reading.yuan, at: reading.at, stale, days: !stale && daily && daily > 0 ? Math.floor(reading.yuan / daily) : null };
    })
    .sort((a, b) => a.service.localeCompare(b.service));
}

// The ledger's reads and writes live here, with the balance they come from (TASK-0782); the rules are in balance-ledger.ts.
/** Put the readings of one round into the ledger; one row, updated under a lock so two rounds never interleave. */
export async function recordReadings(readings: ReadonlyArray<{ service: string; key: string; yuan: number }>, at: Date): Promise<void> {
  if (!readings.length) return;
  await sql.begin(async (tx) => {
    await tx`INSERT INTO settings(key, value) VALUES(${LEDGER_SETTING}, '{}'::jsonb) ON CONFLICT(key) DO NOTHING`;
    const [row] = await tx<{ value: Ledger }[]>`SELECT value FROM settings WHERE key = ${LEDGER_SETTING} FOR UPDATE`;
    const ledger: Ledger = row?.value && typeof row.value === "object" ? row.value : {};
    for (const r of readings) {
      const service = ledger[r.service] ?? {};
      ledger[r.service] = service;
      const id = accountId(r.key);
      service[id] = addReading(service[id], r.yuan, at);
    }
    await tx`UPDATE settings SET value = ${tx.json(ledger as never)}, updated_at = now() WHERE key = ${LEDGER_SETTING}`;
  });
}

/** The platform's bill of a day for every service in the ledger. */
export async function platformBills(day: string): Promise<Record<string, PlatformBill>> {
  const [row] = await sql<{ value: Ledger }[]>`SELECT value FROM settings WHERE key = ${LEDGER_SETTING}`;
  const ledger = row?.value && typeof row.value === "object" ? row.value : {};
  return Object.fromEntries(Object.entries(ledger).map(([service, accounts]) => [service, platformBill(accounts, day)]));
}
