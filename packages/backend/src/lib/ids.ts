import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";

const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";

/** 25 lowercase letters and digits, a letter first: matches ^[a-zA-Z0-9_-]{1,80}$. */
export function newArticleId(): string {
  let id = LETTERS[randomInt(26)]!;
  while (id.length < 25) id += LETTERS[randomInt(36)];
  return id;
}

export function newUuid(): string {
  return randomUUID();
}

export function newShortId(bytes = 9): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function shortHash(value: string, length = 16): string {
  return sha256(value).slice(0, length);
}

/** Stable JSON (sorted keys) for hashing request identities and payloads. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    return v;
  });
}
