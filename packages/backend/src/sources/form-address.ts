// Pages an official site hands out only for a posted form: a gazette's index and its notices (Mendoza), an annex wrapped
// as base64 in JSON (the Argentine national gazette). Such a page has no address of its own, yet its identity, its
// permission, the archive and every recheck need one. So the form's address with the fields as its query stands for the
// page, `https://host/form?field=value`, and reading that address posts the fields to the form.
import { decodeBody, type GuardedFetchOptions, type GuardedResponse } from "../lib/http-fetch.ts";
import { SourceForms } from "./config-keys.ts";

type Get = (url: string, options: GuardedFetchOptions) => Promise<GuardedResponse>;

/** The forms of a source. Followed as a link, an address of theirs gives a reader nothing. */
export const formUrls = (config: Record<string, unknown>): string[] =>
  config.forms === undefined ? [] : SourceForms.parse(config.forms).map(({ url }) => url);

/** `get` as this source needs it: the address of one of its forms is posted, any other is read as before. */
export function throughForms(config: Record<string, unknown>, get: Get): Get {
  if (config.forms === undefined) return get;
  const forms = SourceForms.parse(config.forms);
  return async (url, options) => {
    const at = url.indexOf("?");
    const form = at < 0 ? undefined : forms.find((entry) => entry.url === url.slice(0, at));
    if (!form) return get(url, options);
    const answer = await get(form.url, {
      ...options,
      method: "POST",
      headers: { ...options.headers, "content-type": "application/x-www-form-urlencoded" },
      body: url.slice(at + 1),
      // Base64 takes four characters for three bytes; the file itself is held to the caller's limit below.
      ...(form.file && options.maxBytes ? { maxBytes: Math.ceil((options.maxBytes * 4) / 3) + 1024 } : {}),
    });
    // The page is the one asked for unless the form led elsewhere; some forms answer 201 Created with it.
    const page = { ...answer, url: answer.url === form.url ? url : answer.url, status: answer.status === 201 ? 200 : answer.status };
    return form.file && page.status === 200 ? unwrapped(page, form.file, options.maxBytes) : page;
  };
}

/** The file a JSON answer carries as base64; an answer without it is a failed read, not an empty file. */
function unwrapped(answer: GuardedResponse, file: { field: string; mediaType: string }, maxBytes = Number.POSITIVE_INFINITY): GuardedResponse {
  let value: unknown;
  try {
    value = (JSON.parse(answer.text()) as Record<string, unknown> | null)?.[file.field];
  } catch {
    /* No JSON, no file. */
  }
  const body = Buffer.from(typeof value === "string" ? value : "", "base64");
  if (body.length > maxBytes) throw new Error(`Response too large from ${new URL(answer.url).hostname}`);
  return {
    ...answer,
    status: body.length ? 200 : 502,
    headers: new Headers({ "content-type": file.mediaType }),
    body,
    text: () => decodeBody(body, file.mediaType),
  };
}
