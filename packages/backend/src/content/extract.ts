import { z } from "zod";
import { requireRuntimeRunning, assertRuntimeControl, type RuntimeControlSnapshot } from "../operations/lane-controls.ts";
// Article body extraction: readable text from the article page, or "unconfirmed" — never a wrong body.
// Jina Reader is the budgeted fallback for pages that only render in a browser.
import { Readability } from "@mozilla/readability";
import { prepareReadableDocument, type PreserveRule } from "./readable-dom.ts";
import { contentDocument, assertPageContent, UnavailablePageError } from "../lib/page-content.ts";
import { sql, type Tx } from "../db.ts";
import { crawlFetch as guardedFetch, crawlStep, withSourceCrawl, crawlFulltextAllowed, crawlExternal } from "../acquisition/crawl.ts";
import { CrawlDeferred, CrawlBlocked } from "../acquisition/pacing.ts";
import { readSourceDateContext, lockSourceCollectionActive, SourceCollectionPaused } from "../sources/store.ts";
import { readCurrentSourcePolicy, lockCurrentSourcePolicies } from "../sources/permission-store.ts";
import { stripTags } from "../lib/text.ts";
import { languageHeaders } from "../lib/http-fetch.ts";
import { jinaRead } from "../providers/jina.ts";
import { BudgetExceededError } from "../providers/receipts.ts";
import { sanitizeBody, trimTrailingChrome } from "./sanitize.ts";
import { contentHash, updateMaterialPresentation } from "./materials.ts";
import { type XPostData, readCurrentBody } from "./bodies.ts";
import { isSignInRedirect } from "../lib/auth-page.ts";
import { readPdfText, PdfPasswordRequired } from "./pdf-text.ts";
import { BODY_READER_RECIPE, bodyReadingKey } from "./body-reading-key.ts";
import { audit, previousAuditedCommand } from "../identity/audit.ts";

export interface ExtractedBody {
  html: string;
  text: string;
  images: Array<{ kind: "image"; url: string; width: number | null; height: number | null }>;
  via: "readability" | "jina" | "pdfjs";
  /** Text-only extraction may supply material without confirming complete source presentation. */
  bodyStatus?: "ok" | "unconfirmed";
}

const MIN_BODY_CHARS = 200;

export function readable(html: string, url: string, rules: { preserve?: PreserveRule[]; reveal?: string[] } = {}): ExtractedBody | null {
  let document: ReturnType<typeof contentDocument>;
  try {
    document = contentDocument(html);
  } catch (error) {
    if (error instanceof UnavailablePageError) return null;
    throw error;
  }
  try {
    const base = document.createElement("base");
    base.setAttribute("href", url);
    document.head?.appendChild(base);
  } catch {
    // no head
  }
  prepareReadableDocument(document, rules.preserve, rules.reveal);
  const article = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0], {
    charThreshold: MIN_BODY_CHARS,
    keepClasses: false,
  }).parse();
  if (!article?.content) return null;
  const clean = trimTrailingChrome(sanitizeBody(article.content, url));
  const text = stripTags(clean);
  if (text.length < MIN_BODY_CHARS) return null;
  try {
    assertPageContent(article.title ?? "", text);
  } catch (error) {
    if (error instanceof UnavailablePageError) return null;
    throw error;
  }
  const images: ExtractedBody["images"] = [];
  for (const m of clean.matchAll(/<img\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)) {
    const w = /\bwidth="(\d+)"/.exec(m[0]);
    const h = /\bheight="(\d+)"/.exec(m[0]);
    images.push({ kind: "image", url: m[1]!.replace(/&amp;/g, "&"), width: w ? Number(w[1]) : null, height: h ? Number(h[1]) : null });
    if (images.length >= 12) break;
  }
  return { html: clean, text, images, via: "readability" };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// Brackets without an address, or never closed, are matched too and left as they are: what has been read is not read again.
const MD_IMAGE = /!\[([^\]]*)(?:\](?:\((https?:[^)\s]{1,4000})\))?|$)/g;
const MD_LINK = /\[([^\]]+)(?:\](?:\((https?:[^)\s]{1,4000})\))?|$)/g;
export function markdownToHtml(md: string): string {
  const inline = (s: string) =>
    esc(s)
      .replace(MD_IMAGE, (as, alt, url) => (url ? `<img src="${url}" alt="${alt}">` : as))
      .replace(MD_LINK, (as, label, url) => (url ? `<a href="${url}">${label}</a>` : as))
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  const blocks = md.split(/\n{2,}/);
  return blocks
    .map((b) => {
      const t = b.trim();
      if (!t) return "";
      if (/^```/.test(t)) return `<pre><code>${esc(t.replace(/^```\w*\n?|```$/g, ""))}</code></pre>`;
      const h = /^(#{1,4})\s+(\S.*)$/.exec(t);
      if (h) return `<h${Math.min(h[1]!.length + 1, 4)}>${inline(h[2]!)}</h${Math.min(h[1]!.length + 1, 4)}>`;
      if (/^[-*]\s/.test(t))
        return `<ul>${t
          .split("\n")
          .map((l) => `<li>${inline(l.replace(/^[-*]\s+/, ""))}</li>`)
          .join("")}</ul>`;
      if (/^>\s?/.test(t)) return `<blockquote><p>${inline(t.replace(/^>\s?/gm, ""))}</p></blockquote>`;
      return `<p>${inline(t).replace(/\n/g, "<br>")}</p>`;
    })
    .join("");
}

export async function extractFromUrl(
  url: string,
  opts: {
    allowJina: boolean;
    subject: string;
    lane?: "news" | "policy";
    runtimeControl?: RuntimeControlSnapshot;
    acceptLanguage?: string;
    preserve?: PreserveRule[];
    reveal?: string[];
  },
): Promise<ExtractedBody | null> {
  // Older programs treat every saved body as complete; they must not consume a partial PDF result.
  const direct = await crawlStep(`${BODY_READER_RECIPE}:${url}`, url, async () => {
    try {
      const res = await guardedFetch(url, { headers: languageHeaders(opts.acceptLanguage), timeoutMs: 20_000, maxBytes: 6 * 1024 * 1024, retryDropped: true });
      if (isSignInRedirect(url, res.url)) return { authenticationRequired: true as const };
      if (res.status === 200 && res.body.subarray(0, 5).toString("ascii") === "%PDF-") {
        const text = await readPdfText(res.body);
        return text.length < MIN_BODY_CHARS
          ? null
          : { html: `<p>${esc(text).replace(/\n/g, "<br>")}</p>`, text, images: [], via: "pdfjs" as const, bodyStatus: "unconfirmed" as const };
      }
      if (res.status === 200 && /html/.test(res.headers.get("content-type") ?? "")) return readable(res.text(), res.url, opts);
    } catch (error) {
      if (error instanceof PdfPasswordRequired) return { authenticationRequired: true as const };
      if (error instanceof CrawlDeferred || error instanceof CrawlBlocked) throw error;
      // Oversized bodies fail the same way on every try. Swallowing this sent the page to the paid
      // reader, which then cooled the whole host. The extract job records it and continues with an unconfirmed body.
      if (error instanceof Error && error.message.startsWith("Response too large")) throw error;
    }
    return null;
  });
  // Keep the refusal in the durable step result: retrying must not buy a reader fallback.
  if (direct && "authenticationRequired" in direct) return null;
  if (direct) return direct;
  if (!opts.allowJina) return null;
  try {
    const page = await crawlExternal(url, "body_fallback", () =>
      jinaRead(url, { purpose: "body_fallback", subject: opts.subject, lane: opts.lane, runtimeControl: opts.runtimeControl }),
    );
    const html = trimTrailingChrome(sanitizeBody(markdownToHtml(page.markdown), url));
    const text = stripTags(html);
    if (text.length < MIN_BODY_CHARS) return null;
    return { html, text, images: [], via: "jina" };
  } catch (error) {
    if (error instanceof BudgetExceededError) return null;
    throw error;
  }
}

/** Pages extraction can fetch: ordinary web pages (WeChat articles arrive whole or not at all; X pages are not fetched). */
export function pageFetchable(url: string, sourceKind: string): boolean {
  if (sourceKind === "mp_account") return false;
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && !/(^|\.)(x\.com|twitter\.com|mp\.weixin\.qq\.com)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

/** Fetches and stores the body of one article. Unconfirmed bodies are recorded as such. */
async function extractArticleBody(
  articleId: string,
  allowJina = process.env.JINA_BODY_FALLBACK !== "false",
  expectedRevision?: number,
): Promise<"ok" | "partial" | "unconfirmed" | "skipped"> {
  const [a] = await sql<{ id: string; source_id: string; url: string; body_status: string; revision: number; original_post: boolean }[]>`
    SELECT id, source_id, url, body_status, revision, x_post IS NOT NULL AS original_post FROM articles WHERE id = ${articleId}`;
  if (!a || a.original_post || a.body_status === "ok" || (expectedRevision !== undefined && a.revision !== expectedRevision)) return "skipped";
  const source = await readSourceDateContext(a.source_id);
  if (!source) return "skipped";
  const control = await requireRuntimeRunning(source.lane, ["collection"]);
  const permission = await readCurrentSourcePolicy(a.source_id);
  const readKey = permission ? bodyReadingKey(a, source.config, permission.permission_version) : null;
  const guardWrite = async (tx: Tx) => {
    await assertRuntimeControl(tx, control);
    if (permission) await lockCurrentSourcePolicies(tx, [{ sourceId: a.source_id, permissionVersion: permission.permission_version }]);
    try {
      await lockSourceCollectionActive(tx, a.source_id);
    } catch (error) {
      if (error instanceof SourceCollectionPaused) throw new CrawlDeferred(new Date(Date.now() + 60_000), `body:${articleId}`, "collection_paused");
      throw error;
    }
  };
  const recordRead = async (tx: Tx, outcome: string) => {
    if (readKey && !(await previousAuditedCommand("worker", "content.body-read", `content:${articleId}`, readKey, tx)))
      await audit("worker", "content.body-read", `content:${articleId}`, "记录实际正文读取尝试", null, { inputRevision: a.revision, outcome }, readKey, tx);
  };
  // No current permission: nothing may be stored, so nothing is fetched (and the paid reader is not asked) either.
  if (!permission) throw new CrawlBlocked("crawl_body_permission_missing");
  if (!(await crawlFulltextAllowed(a.url))) {
    await sql.begin(async (tx) => {
      await guardWrite(tx);
      await tx`UPDATE articles SET body_status='none' WHERE id=${articleId} AND revision=${a.revision} AND body_status='pending' AND x_post IS NULL`;
    });
    return "skipped";
  }
  let got: ExtractedBody | null;
  try {
    got = await extractFromUrl(a.url, {
      allowJina,
      subject: `article:${a.id}`,
      lane: source.lane,
      runtimeControl: control,
      acceptLanguage: source.config.acceptLanguage,
      preserve: source.config.detail?.preserve,
      reveal: source.config.detail?.reveal,
    });
  } catch (error) {
    if (!(error instanceof CrawlDeferred) || error.reason === "source_reader_pending")
      await sql.begin(async (tx) => {
        await guardWrite(tx);
        await recordRead(tx, "unavailable");
      });
    throw error;
  }
  if (!got) {
    await sql.begin(async (tx) => {
      await guardWrite(tx);
      await tx`UPDATE articles SET body_status='unconfirmed',updated_at=now() WHERE id=${articleId} AND revision=${a.revision} AND body_status<>'ok' AND x_post IS NULL`;
      await recordRead(tx, "unconfirmed");
    });
    return "unconfirmed";
  }
  const body = z.object({ html: z.string(), text: z.string(), bodyStatus: z.enum(["ok", "unconfirmed"]).optional() }).parse(got);
  const bodyStatus = body.bodyStatus ?? "ok";
  // The body is new content: a new revision, so an analysis of the body-less input counts as stale.
  const stored = await sql.begin(async (tx) => {
    await guardWrite(tx);
    const [row] = await tx<
      { title: string; excerpt: string | null; content_hash: string | null; x_post: XPostData | null }[]
    >`SELECT title, excerpt, content_hash, x_post FROM articles WHERE id = ${articleId} AND revision=${a.revision} FOR UPDATE`;
    if (!row || row.x_post) return false;
    await recordRead(tx, bodyStatus);
    const hash = contentHash({ title: row.title, bodyText: got.text, excerpt: row.excerpt, xPost: row.x_post });
    if (row.content_hash === hash) {
      await updateMaterialPresentation(articleId, { html: body.html, bodyStatus }, tx);
      return true;
    }
    const [r] = await tx<{ revision: number }[]>`
      UPDATE articles SET body_html = ${body.html}, body_text = ${body.text}, body_status = ${bodyStatus},
        media = CASE WHEN jsonb_array_length(media) = 0 THEN ${tx.json(got.images as never)}::jsonb ELSE media END,
        grouping_status='pending',grouping_input_revision=NULL,grouping_receipt_id=NULL,grouping_error=NULL,
      selection_adds_value=NULL,selection_value_reason=NULL,grouped_at=NULL,
      revision = revision + 1, content_hash = ${hash}, processing_state = 'new', processing_attempts=0, processing_error=NULL, processing_retry_at=NULL, processing_queued_at=NULL, updated_at = now()
      WHERE id = ${articleId} RETURNING revision`;
    await tx`INSERT INTO article_revisions (article_id, revision, content_hash, title, body_text)
             VALUES (${articleId}, ${r!.revision}, ${hash}, ${row.title}, ${body.text})`;
    return true;
  });
  return stored ? (bodyStatus === "ok" ? "ok" : "partial") : "skipped";
}

async function pacedExtractArticleBody(articleId: string, allowJina?: boolean, expectedSessionId?: string, expectedRevision?: number) {
  const material = await readCurrentBody(articleId);
  // Explicit posts already carry their material, even when empty or linking to an unavailable long article.
  if (material?.x_post) return "skipped" as const;
  const source = material ? await readSourceDateContext(material.source_id) : null;
  if (!source || (expectedRevision !== undefined && material?.revision !== expectedRevision)) return "skipped" as const;
  if (!source.enabled || !sourceCollectionEnabled(source.lane))
    throw new CrawlDeferred(new Date(Date.now() + 60_000), `body:${articleId}`, "collection_paused");
  return withSourceCrawl(source, `body:${articleId}:${material!.revision}`, () => extractArticleBody(articleId, allowJina, material!.revision), {
    expectedSessionId,
  });
}
export { pacedExtractArticleBody as extractArticleBody };

import { sourceCollectionEnabled } from "../config.ts";
