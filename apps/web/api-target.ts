// Shared by the two web proxies and SSR loaders; never resolve an incoming path as a target URL.
import type { IncomingHttpHeaders } from "node:http";

type Environment = Readonly<Record<string, string | undefined>>;

export function isPrivateApiPath(raw: string): boolean {
  return /^\/api\/(admin|auth)(?:\/|$)/.test(raw.split("?", 1)[0] ?? "");
}

export function apiBaseFor(env: Environment = process.env): string {
  return env.API_BASE_URL || "http://127.0.0.1:3001";
}

/** Only the inbound Host is authoritative here. Missing Host remains empty, never inferred from a URL. */
export function privateHostHeaders(raw: string, host: string | null | undefined): Record<string, string> {
  return isPrivateApiPath(raw) ? { "x-forwarded-host": host ?? "" } : {};
}

/** The Host the reader asked for, never one they name beside it. Public APIs never receive the administrator's cookie, even when the two sites share an origin. */
export function apiForwardHeaders(raw: string, incoming: IncomingHttpHeaders): IncomingHttpHeaders {
  const headers: IncomingHttpHeaders = { ...incoming, "x-forwarded-host": incoming.host ?? "" };
  if (!isPrivateApiPath(raw)) for (const key of Object.keys(headers)) if (key.toLowerCase() === "cookie") delete headers[key];
  return headers;
}
