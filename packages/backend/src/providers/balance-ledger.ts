// The provider's own bill, as far as it can be read (TASK-0782). DeepSeek offers no bill or usage API, only the balance
// (api.deepseek.com/user/balance), so its bill is read off the balance itself: every drop between two half-hourly
// readings is money the platform took, every rise is a top-up. Summed per Beijing day, the drops are what the platform
// charged that day; the daily reconciliation compares them with our own receipts so a wrong price, a call we did not
// record or a charge we do not know of shows the next morning. Read-only towards the provider; no model call.
import { createHash } from "node:crypto";
import { addDays, beijingDate, beijingMidnight } from "@amp/contracts/time";
import { sql } from "../db.ts";

export const LEDGER_SETTING = "models.balance_ledger";
/** Days of ledger kept: a month of comparisons and some slack. */
export const LEDGER_DAYS = 45;
/** A day is compared only when no two readings that cover it are further apart than this. */
export const LEDGER_MAX_GAP_MS = 2 * 3600_000;

/** One Beijing day of an account, in fen (0.01 yuan) so sums never drift. */
export interface LedgerDay {
  /** Fen the balance went down between readings that day. */
  spentFen: number;
  /** Fen it went up: top-ups and grants. A drop inside the same half hour as a top-up is hidden by it. */
  toppedFen: number;
  readings: number;
  /** The longest time between two readings counted for the day, the one before the first reading included; null when the first reading of the day had none before it. */
  maxGapMs: number | null;
  /** The day's last reading. */
  lastAt: string;
}
export interface AccountLedger {
  fen: number;
  at: string;
  days: Record<string, LedgerDay>;
}
/** By service, then by account: a short hash of the key (never the key), so several keys of one provider stay apart. */
export type Ledger = Record<string, Record<string, AccountLedger>>;

/** A stable name for an account that does not reveal its key. */
export function accountId(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 12);
}

/**
 * One more reading of an account. The change since the previous reading is put on the day of this reading. A reading
 * older than the previous one is ignored (a late answer never rewinds the ledger). Pure.
 */
export function addReading(prev: AccountLedger | undefined, yuan: number, at: Date): AccountLedger {
  const fen = Math.round(yuan * 100);
  const iso = at.toISOString();
  if (prev && Date.parse(prev.at) >= at.getTime()) return prev;
  const day = beijingDate(at);
  const days = { ...(prev?.days ?? {}) };
  const today = days[day];
  const delta = prev ? fen - prev.fen : 0;
  const gap = prev ? at.getTime() - Date.parse(prev.at) : null;
  days[day] = {
    spentFen: (today?.spentFen ?? 0) + Math.max(0, -delta),
    toppedFen: (today?.toppedFen ?? 0) + Math.max(0, delta),
    readings: (today?.readings ?? 0) + 1,
    // The first reading of a day decides whether the day has a start; later readings only widen the gap.
    maxGapMs: today ? (today.maxGapMs === null || gap === null ? null : Math.max(today.maxGapMs, gap)) : gap,
    lastAt: iso,
  };
  const oldest = addDays(day, -LEDGER_DAYS);
  for (const d of Object.keys(days)) if (d < oldest) delete days[d];
  return { fen, at: iso, days };
}

export interface PlatformBill {
  /** Yuan the platform took that day over all accounts of the service; null when the readings do not cover the day. */
  spent: number | null;
  /** Yuan put on the accounts that day (top-ups, grants). */
  topped: number;
  /** Why the day is not compared, in the Owner's words; null when it is. */
  gap: string | null;
}

/**
 * The day as the platform billed it, from the ledger of one service. A day counts only when every account has readings
 * no more than two hours apart from the evening before to late that evening; otherwise money taken outside the readings
 * would be put on the wrong day, and no number is better than a wrong one.
 */
export function platformBill(accounts: Record<string, AccountLedger> | undefined, day: string): PlatformBill {
  const list = Object.values(accounts ?? {});
  let spent = 0,
    topped = 0;
  let gap: string | null = null;
  let counted = 0;
  const lateEvening = beijingMidnight(addDays(day, 1)).getTime() - LEDGER_MAX_GAP_MS;
  // An account not read since before the day before was retired (its key no longer in use); one still read is counted.
  const retiredBefore = beijingMidnight(addDays(day, -1)).getTime();
  for (const account of list) {
    if (Date.parse(account.at) < retiredBefore) continue;
    counted++;
    const d = account.days[day];
    if (!d) {
      gap = "那天没有余额读数";
      continue;
    }
    spent += d.spentFen;
    topped += d.toppedFen;
    if (d.maxGapMs === null || d.maxGapMs > LEDGER_MAX_GAP_MS || Date.parse(d.lastAt) < lateEvening) gap ??= "余额读数有超过两小时的空档";
  }
  if (!counted) gap = "那天没有余额读数";
  return { spent: gap ? null : spent / 100, topped: topped / 100, gap };
}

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
