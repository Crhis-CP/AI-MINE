import { randomBytes, timingSafeEqual } from "node:crypto";
import { visitorNetwork } from "@amp/contracts/http-policy";
import { identitySql as sql, type Db } from "../db.ts";
import { sha256, newShortId } from "../lib/ids.ts";
import { accountNotice } from "./account-notices.ts";

export class AccountRateLimited extends Error {
  readonly statusCode = 429;
  readonly retryAfterSeconds = 900;
  constructor() {
    super("尝试次数过多，请15分钟后再试。");
  }
}
class AccountLoginVerification extends Error {
  readonly statusCode = 400;
  constructor() {
    super("登录验证已失效，请刷新登录页后重试。");
  }
}
export const loginAccountHash = (name: string) => sha256(`login:${name.trim().toLowerCase()}`);
/** One line at home or in a server hall is often given 65,536 networks of IPv6: at the door they count as one. */
const sourceHash = (source: string) => sha256(`source:${visitorNetwork(source).replace(/^([^:]+:[^:]+:[^:]+):[^:]+::\/64$/, "$1::/48")}`);
/** What the whole world together may try on one account in 15 minutes; past it, only a browser that was signed in here before or a one-use password still waiting. */
const TRIES_ON_ACCOUNT = 100;
let noticedAt = 0;
/**
 * Counters are checked before expensive password derivation. A login is refused to whoever keeps trying. Tries on the
 * account from elsewhere, like heavy traffic, only make everyone wait a little, until there are so many that a password
 * could be guessed; even then whoever is `known`, a browser that was signed in here before or the account with a one-use
 * password still waiting, is let through. Answers whether the account is past that line.
 */
export async function consumeAccountAttempt(kind: "login" | "nonce" | "password_change", account: string, source: string, known = false) {
  const accountHash = loginAccountHash(account),
    originHash = sourceHash(source);
  const login = kind === "login";
  const result = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('account-rate'))`;
    const seconds = kind === "nonce" ? 60 : 900;
    const [counts] = await tx<{ account: number; source: number; both: number; total: number }[]>`
   SELECT count(*) FILTER(WHERE account_hash=${accountHash})::int AS account,count(*) FILTER(WHERE source_hash=${originHash})::int AS source,
    count(*) FILTER(WHERE account_hash=${accountHash} AND source_hash=${originHash})::int AS both,count(*)::int AS total FROM identity.auth_attempts
   WHERE kind=${kind} AND at>now()-make_interval(secs=>${seconds})`;
    const refused = login
      ? counts!.both >= 5 || counts!.source >= 20 || (!known && counts!.account >= TRIES_ON_ACCOUNT)
      : kind === "nonce"
        ? counts!.source >= 30
        : counts!.account >= 5;
    if (refused) return null;
    await tx`INSERT INTO identity.auth_attempts(id,kind,account_hash,source_hash) VALUES(${newShortId(16)},${kind},${accountHash},${originHash})`;
    await tx`DELETE FROM identity.auth_attempts WHERE at<now()-interval '1 day'`;
    if (!login) return { busy: false, delay: 0, past: false };
    return {
      busy: counts!.total >= 30 || counts!.account >= 10,
      past: counts!.account >= TRIES_ON_ACCOUNT,
      delay: Math.max(Math.min(2500, Math.max(0, counts!.total - 29) * 50), Math.min(5000, Math.max(0, counts!.account - 4) * 500)),
    };
  });
  if (!result) throw new AccountRateLimited();
  // Said once an hour while it goes on, whatever names are tried.
  if (result.busy && Date.now() - noticedAt > 3600_000) {
    noticedAt = Date.now();
    await accountNotice("login_traffic", null);
  }
  if (result.delay) await new Promise((resolve) => setTimeout(resolve, result.delay));
  return result.past;
}
export async function issueLoginNonce(source: string) {
  await consumeAccountAttempt("nonce", "", source);
  const token = randomBytes(32).toString("base64url"),
    expires = new Date(Date.now() + 5 * 60_000);
  await sql`INSERT INTO identity.login_nonces(token_hash,source_hash,expires_at) VALUES(${sha256(token)},${sourceHash(source)},${expires})`;
  await sql`DELETE FROM identity.login_nonces WHERE expires_at<now()-interval '1 day'`;
  return { token, expires_at: expires.toISOString() };
}
/** The HttpOnly cookie is the ticket. The visitor address is not checked: the CDN may use a different address for the page and the submit. */
export async function consumeLoginNonce(value: string, cookie: string | undefined, _source: string) {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(value) || !cookie || !timingSafeEqual(Buffer.from(sha256(value), "hex"), Buffer.from(sha256(cookie), "hex")))
    throw new AccountLoginVerification();
  const rows =
    await sql`UPDATE identity.login_nonces SET used_at=now() WHERE token_hash=${sha256(value)} AND used_at IS NULL AND expires_at>now() RETURNING token_hash`;
  if (rows.length !== 1) throw new AccountLoginVerification();
}
/** With `source`, only what was tried from there: a login that succeeds forgives nobody else. */
export async function clearAccountLoginAttempts(db: Db, loginName: string, source?: string) {
  await db`DELETE FROM identity.auth_attempts WHERE account_hash=${loginAccountHash(loginName)}
    AND (${source === undefined} OR source_hash=${sourceHash(source ?? "")})`;
}
