// HTTP 200 can be a publisher's error page, including behind a paid browser renderer.
import { parseHTML } from "linkedom";
import { collapseWhitespace, stripTags } from "./text.ts";

export class UnavailablePageError extends Error {
  constructor(reason: string) {
    super(`Unavailable page: ${reason}`);
  }
}

/** Match page-level error labels and observed interstitial templates, never keywords in prose. */
export function assertPageContent(title: string, text: string): void {
  const label = collapseWhitespace(title).split(/\s+[|—–-]\s+/)[0]!;
  if (
    /^(?:(?:error\s*)?(?:401|403|404|410|429|500|502|503|504)(?:\s*:?\s*(?:page )?(?:not found|forbidden|unauthorized|gone|too many requests|internal server error|bad gateway|service unavailable|gateway time-?out))?|(?:page )?not found|access denied|just a moment\.{0,3}|attention required!?|security verification)$/i.test(
      label,
    )
  ) {
    throw new UnavailablePageError(title);
  }
  const lead = collapseWhitespace(text);
  if (
    /^(?:[\w.-]+\s+)?Performing security verification This website uses a security service to protect against malicious bots\./i.test(lead) ||
    /^We couldn't find the page you were looking for\. This is either because:/i.test(lead)
  ) {
    throw new UnavailablePageError("error or security interstitial instead of content");
  }
}

/** Enough of the page's opening text for the interstitial templates above. */
const LEAD_CHARS = 1000;

type PageNode = { nodeType: number; nodeValue: string | null; localName?: string; childNodes: ArrayLike<PageNode> };

/** The text a page opens with, read from its tree: element boundaries separate words; scripts and styles are no text. */
function leadText(page: PageNode): string {
  const out: string[] = [];
  let chars = 0;
  const read = (node: PageNode) => {
    for (const child of Array.from(node.childNodes)) {
      if (chars >= LEAD_CHARS) break;
      if (child.nodeType === 3) {
        out.push(child.nodeValue ?? "");
        chars += child.nodeValue?.length ?? 0;
      } else if (child.nodeType === 1 && !["script", "style", "noscript", "template"].includes(child.localName ?? "")) {
        out.push(" ");
        read(child);
        out.push(" ");
      }
    }
  };
  read(page);
  return out.join("");
}

/**
 * Finding the article reads the text of every element, and so each word once for every level it lies under: 12 KB of
 * "<div>a", 2,000 deep, took minutes. No page we follow comes near either number.
 */
const MAX_DEPTH = 256;
const MAX_LEVELS_READ = 1_000_000;

function nestedTooDeep(page: PageNode): boolean {
  let read = 0;
  let level = [page];
  for (let depth = 0; level.length; depth++) {
    read += depth * level.length;
    if (depth > MAX_DEPTH || read > MAX_LEVELS_READ) return true;
    level = level.flatMap((node) => Array.from(node.childNodes).filter((child) => child.nodeType === 1));
  }
  return false;
}

/** The page, parsed once, after its title, main heading and opening text passed the boundary check. */
export function contentDocument(html: string) {
  const { document } = parseHTML(html);
  if (nestedTooDeep(document as unknown as PageNode)) throw new UnavailablePageError("nested too deep to be read");
  const body = document.querySelector("body");
  assertPageContent(document.querySelector("title")?.textContent ?? "", body ? leadText(body as unknown as PageNode) : stripTags(html));
  assertPageContent(document.querySelector("h1")?.textContent ?? "", "");
  return document;
}
