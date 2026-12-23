// The full text a document's page opens with (TASK-1071). The text, its translation and the comparison with an earlier
// copy are the site's own reading answers (/api/site/policies/:id, /reading, /compare), under the source's permission to
// show them: public v3 says what a document lays down and never carries its text. Reading them never holds up or breaks
// the page: what could not be read is said in the text's own section.
import { schemas } from "@amp/contracts/http/public";
import type { Locale } from "../i18n/locale.ts";
import { readSite } from "../lib/api.server.ts";
import { changesOf, type LawText, languagesOf, pageOf } from "./text-model.ts";

const SIDE_READ_MS = 5_000;
const FIRST_BLOCKS = 20;

/** Null for what is not there, or no longer; any other failure stays one. */
async function orNull<T>(read: Promise<{ body: T }>): Promise<T | null> {
  try {
    return (await read).body;
  } catch (error) {
    const status = (error as { init?: ResponseInit | null } | null)?.init?.status;
    if (status === 400 || status === 404 || status === 410) return null;
    throw error;
  }
}
const quietly = async <T>(read: Promise<{ body: T }>): Promise<T | null> => read.then(({ body }) => body).catch(() => null);

/** The text of the library's document `policy` as this address asks for it; null: it cannot be read here at all. */
export async function readText(request: Request, policy: string, locale: Locale): Promise<LawText | "unread" | null> {
  const asked = new URL(request.url).searchParams;
  const address = `/api/site/policies/${encodeURIComponent(policy)}`;
  const read = <T>(path: string, schema: { parse(value: unknown): T }, query: Record<string, string | number | null>) =>
    readSite(request, `${address}${path}`, schema, query, SIDE_READ_MS);
  // One language of it, or an earlier copy, as the list of versions and old links name them.
  const wanted = {
    policy_version_id: asked.get("policy_version_id"),
    expression_id: asked.get("expression_id"),
    document_revision_id: asked.get("document_revision_id"),
  };
  const from = asked.get("compare_from");
  try {
    let document = Object.values(wanted).some(Boolean) ? await orNull(read("", schemas.Policy, wanted)) : null;
    const gone = !document && !!wanted.document_revision_id;
    document ??= await orNull(read("", schemas.Policy, {}));
    if (!document) return null;
    const languages = languagesOf(document, locale);
    const shown = languages.find(({ id }) => id === wanted.expression_id) ?? languages[0];
    if (!shown) return null;
    const { selected_policy_version_id, versions, first_public_at, reading } = document;
    const older = versions.some(({ id, current }) => id === selected_policy_version_id && !current)
      ? (first_public_at.beijing_date ?? first_public_at.local_date)
      : null;
    // An earlier copy is read by the place its own document gives, the current one from its start.
    const cursor = older && reading?.expression_id === shown.id ? reading.next_cursor : null;
    const [first, compared] = await Promise.all([
      quietly(read("/reading", schemas.PolicyReadingPage, { expression_id: shown.id, document_revision_id: shown.revision, limit: FIRST_BLOCKS, cursor })),
      older ? null : quietly(read("/compare", schemas.PolicyComparison, { from, to: asked.get("compare_to") })),
    ]);
    const changes = compared && changesOf(compared);
    return {
      policy,
      languages,
      shown: shown.id,
      first: first && pageOf(first),
      older,
      gone,
      // Two copies with the same words are worth a mention only to a reader who asked about them.
      changes: changes?.provisions.length || from ? changes : null,
      compare: !!from,
    };
  } catch {
    return "unread";
  }
}
