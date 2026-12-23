// The only place the rewritten reader builds an API request. Reads go to the api over loopback like the old pages
// (app/lib/api.server.ts, which this reuses for failure mapping and the response check), so the API sees the same
// headers and a reader's closed tab cancels the read.
import { data } from "react-router";
import { apiBaseFor } from "../../api-target.ts";
import { contractResult, loadOr404 } from "../../app/lib/api.server.ts";
import { apiFetch } from "../../app/lib/http.ts";

type Query = Record<string, string | number | null | undefined>;

/**
 * One public read, checked against its response schema. A missing record answers the page with 404, one taken down with
 * 410 and any other failure with 503 (loadOr404); `upstream` carries the API's cache deadline into the page's own
 * (readerPageHeaders).
 */
export async function readSite<T>(
  request: Request,
  path: string,
  schema: { parse(value: unknown): T },
  query: Query = {},
  /** How long the read may take; a side read (the policy matches of a search) gives up sooner than the page. */
  timeoutMs = 15_000,
): Promise<{ body: T; upstream: Headers }> {
  const read = await loadOr404(
    async () => {
      const result = await apiFetch(path, {
        params: { query },
        headers: { accept: "application/json", "x-amp-ssr": "1" },
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]),
        baseUrl: apiBaseFor(),
      });
      return result.status === 410 ? null : { body: await contractResult(result, schema), upstream: result.headers };
    },
    { signal: request.signal },
  );
  if (!read) throw data({ message: "withdrawn" }, { status: 410 });
  return read;
}
