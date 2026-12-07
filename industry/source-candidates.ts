// The shape of a candidate file for the source pipeline (docs/04-architecture/source-pipeline.md): one JSON file per
// country, imported into the production table with scripts/source-candidates.ts. The files themselves stay out of the
// repository (DEC-79: the source catalogue lives in the production database); only this format and its checks are here.
// A candidate needs only a list URL, a name, where it publishes from and who publishes it; feed, kind/config and identity
// fields are optional hints.
import { PUBLISHER_DEFAULTS, type CandidatePublisher } from "./source-pipeline.ts";

export interface SourceCandidateEntry {
  url: string;
  name: string;
  /** ISO 3166-2 code: the country (AR) or one of its provinces (AR-A). */
  region: string;
  publisher: CandidatePublisher;
  language: string;
  /** A feed the reviewer found; tried before anything else. */
  feed?: string;
  /** A complete collector configuration the reviewer wrote (web_list or json_list); tried first. */
  kind?: "rss" | "web_list" | "json_list";
  config?: Record<string, unknown>;
  tier?: "T1" | "T1_5" | "T2";
  first_party?: boolean;
  owner_entity_id?: string;
  /** Where the reviewer found it (research row, issue comment). */
  ref?: string;
  note?: string;
}
export interface CandidateFile {
  country: string;
  candidates: SourceCandidateEntry[];
}

const KEYS = new Set(["url", "name", "region", "publisher", "language", "feed", "kind", "config", "tier", "first_party", "owner_entity_id", "ref", "note"]);

/** Lower-case host (with any port) without www, path without trailing slash; the identity of a candidate. */
export function normalizeCandidateUrl(value: string): string {
  const url = new URL(value.trim());
  url.hash = "";
  const host = url.host.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.replace(/\/+$/, "");
  return `${host}${path}${url.search}`;
}

/** Every problem of the catalogue, as readable lines; empty when it is valid. */
export function catalogueProblems(files: readonly CandidateFile[]): string[] {
  const problems: string[] = [],
    seen = new Map<string, string>();
  for (const file of files) {
    if (!/^[A-Z]{2}$/.test(file.country)) problems.push(`${file.country}: country must be an ISO 3166-1 code`);
    file.candidates.forEach((c, i) => {
      const at = `${file.country}#${i + 1} ${c.name ?? ""}`;
      for (const key of Object.keys(c)) if (!KEYS.has(key)) problems.push(`${at}: unknown field ${key}`);
      if (!c.name?.trim() || c.name.length > 200) problems.push(`${at}: name required (≤200)`);
      if (!c.region?.startsWith(file.country) || !/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(c.region))
        problems.push(`${at}: region must be ${file.country} or ${file.country}-<code>`);
      if (!(c.publisher in PUBLISHER_DEFAULTS)) problems.push(`${at}: publisher must be one of ${Object.keys(PUBLISHER_DEFAULTS).join(", ")}`);
      if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(c.language ?? "")) problems.push(`${at}: language must be a BCP 47 tag`);
      for (const field of ["url", "feed"] as const) {
        if (field === "feed" && c.feed === undefined) continue;
        try {
          if (!/^https?:$/.test(new URL(c[field]!).protocol)) throw new Error();
        } catch {
          problems.push(`${at}: ${field} must be an http(s) URL`);
        }
      }
      if ((c.kind === undefined) !== (c.config === undefined)) problems.push(`${at}: kind and config go together`);
      try {
        const key = normalizeCandidateUrl(c.url);
        if (seen.has(key)) problems.push(`${at}: same URL as ${seen.get(key)}`);
        seen.set(key, at);
      } catch {
        /* reported above */
      }
    });
  }
  return problems;
}
