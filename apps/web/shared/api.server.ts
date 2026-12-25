// Server-side HTTP client for route loaders. The web process never touches the database;
// SSR reads the api over loopback with keep-alive, one or two requests per page.
import { data, redirect } from "react-router";
import { apiBaseFor } from "../api-target.ts";
import { READER_PAGE_MARK } from "./cache.server.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly retryAfter: number | null;
  constructor(status: number, code: string | null, retryAfter: number | null) {
    super(`api ${status} ${code ?? ""}`);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export async function apiGet<T>(
  path: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string>; responseHeaders?: Headers; baseUrl?: string },
): Promise<T> {
  const res = await fetch(`${init?.baseUrl ?? apiBaseFor()}${path}`, {
    headers: { accept: "application/json", "x-amp-ssr": "1", ...init?.headers },
    signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    let code: string | null = null;
    try {
      code = ((await res.json()) as { code?: string }).code ?? null;
    } catch {
      // not JSON
    }
    const retry = res.headers.get("retry-after");
    throw new ApiError(res.status, code, retry ? Number(retry) : null);
  }
  if (init?.responseHeaders) for (const [name, value] of res.headers) init.responseHeaders.set(name, value);
  return (await res.json()) as T;
}

/** Maps API failures to route responses. A supplied loader owns parsing and any response-header copying. */
export async function loadOr404<T>(
  path: string | (() => Promise<T>),
  opts: { busyRedirect?: string; responseHeaders?: Headers; signal?: AbortSignal } = {},
): Promise<T> {
  try {
    return typeof path === "function" ? await path() : await apiGet<T>(path, { responseHeaders: opts.responseHeaders, signal: opts.signal });
  } catch (error) {
    if (opts.signal?.aborted) throw error;
    if (error instanceof ApiError) {
      // 414: an address longer than any we give out.
      if (error.status === 404 || error.status === 414) throw data({ message: "not_found" }, { status: 404 });
      if (error.status === 503 && opts.busyRedirect) throw redirect(opts.busyRedirect);
      if (error.status === 400) throw data({ message: "bad_request" }, { status: 400 });
    }
    throw data({ message: "unavailable" }, { status: 503 });
  }
}

/**
 * Headers for a reader page: its HTML may sit in a shared cache for a short while (server.ts, pageCache), and never past
 * `refreshAt`, the next scheduled release in the page's scope: a release does not wait behind an older copy.
 */
export function readerPageHeaders(refreshAt: string | null = null): Record<string, string> {
  const release = refreshAt && { "X-Accel-Expires": `@${Math.floor(Date.parse(refreshAt) / 1000) || 0}` };
  return { "Cache-Control": "public", [READER_PAGE_MARK]: "1", ...release };
}

/** Headers for a page whose words change with a release, or whose prices change by the day: browsers and shared caches keep it (server.ts, pageCache). */
export const fiveMinuteHeaders = () => ({ "Cache-Control": "public, max-age=0, s-maxage=300" });

/** Read and validate HTTP responses without losing status, retry timing or response headers. */
export async function contractResult<T>(result: Response, schema: { parse: (value: unknown) => T }): Promise<T> {
  const response = result;
  const payload = await result.json().catch(() => null);
  const body = payload,
    error = payload;
  if (!response.ok) {
    const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : null;
    const retry = response.headers.get("retry-after");
    throw new ApiError(response.status, code, retry ? Number(retry) : null);
  }
  return schema.parse(body);
}
