import type { XPostData } from "../content/materials.ts";

/** An acquired long article joins the original post, without changing the stored post itself. */
export function withXArticle(post: XPostData | null, article: { title?: string; text?: string } | null): XPostData | null {
  if (!post || !article?.text?.trim()) return post;
  return { ...post, text: [post.text.trim(), article.title ? `【X 长文】${article.title}` : "【X 长文】", article.text].filter(Boolean).join("\n\n") };
}

/** Shared evidence for scoring and structure; quotations never become the author's own words. */
export function postEvidenceText(post: XPostData): string {
  const quoted = post.quoted?.text ? `\n\n[引用 ${post.quoted.handle ? `@${post.quoted.handle}` : "原帖"}]：${post.quoted.text}` : "";
  return `${post.text.trim()}${quoted}`.trim();
}

/** The existing prefilter coercion, shared by live parsing and persisted-response verification. */
export const normalizedUppercase = (value: unknown): string =>
  String(value ?? "")
    .trim()
    .toUpperCase();

/** Source text needs letters or numbers; punctuation/spacing is not article material. */
export function usableSourceText(...texts: Array<string | null | undefined>): string {
  return texts.find((text) => text && /[\p{L}\p{N}]/u.test(text)) ?? "";
}

export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export const isEmptyOrLinkOnly = (text: string) => !text.replace(/https?:\/\/\S+/giu, "").trim();

/** Only explicit posts have this copy; a fetched article supplies material for the normal writer. */
export function originalPostCopy(post: { text?: unknown } | null | undefined, url: string, article?: { text?: string } | null) {
  if (!post || article?.text?.trim()) return null;
  const text = String(post.text ?? "");
  return isEmptyOrLinkOnly(text) ? { title: collapseWhitespace(text) || url, summary: text.trim() ? text : null } : null;
}

export function truncate(s: string, max: number, ellipsis = "…"): string {
  const chars = [...s];
  if (chars.length <= max) return s;
  return (
    chars
      .slice(0, Math.max(0, max - ellipsis.length))
      .join("")
      .trimEnd() + ellipsis
  );
}

/** The blocks of these tags out of a page, each with all it holds; one that never ends stays. The page is gone over once. */
export function dropBlocks(html: string, tags: string[]): string {
  const opening = new RegExp(`<(${tags.join("|")})`, "gi");
  const unended = new Set<string>();
  let out = "",
    from = 0;
  for (let start = opening.exec(html); start; start = opening.exec(html)) {
    const tag = start[1]!.toLowerCase();
    if (unended.has(tag)) continue;
    const end = new RegExp(`</${tag}>`, "gi");
    end.lastIndex = opening.lastIndex;
    if (!end.exec(html)) {
      unended.add(tag);
      continue;
    }
    out += `${html.slice(from, start.index)} `;
    from = opening.lastIndex = end.lastIndex;
  }
  return out + html.slice(from);
}

/** A space for every tag. Past the last ">" there is none, and looking for one would go over the rest again at every "<". */
export function dropTags(html: string): string {
  const end = html.lastIndexOf(">") + 1;
  return html.slice(0, end).replace(/<[^>]+>/g, " ") + html.slice(end);
}

export function stripTags(html: string): string {
  const lines = dropBlocks(html, ["script", "style", "noscript"])
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|blockquote|pre|tr)>/gi, "\n");
  return collapseWhitespace(
    dropTags(lines)
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'"),
  );
}

export function escapeXml(s: string): string {
  return (
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;")
      // XML 1.0 forbids most control characters.
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
  );
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
