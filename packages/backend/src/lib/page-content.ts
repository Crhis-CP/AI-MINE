// HTTP 200 can be a publisher's error page, including behind a paid browser renderer.
import { Parser } from "htmlparser2";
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
 * Building the tree takes time by the square of its depth, and finding the article reads each word once for every
 * level it lies under: 12 KB of "<div>a", 2,000 deep, took minutes. Both are counted while the tags stream by, before
 * a tree is built. An act of 4,500 sections or a table of 5,000 rows stays well inside.
 */
const MAX_DEPTH = 256;
const MAX_NODES = 300_000;
const MAX_LEVELS_READ = 4_000_000;

function assertReadableSize(html: string): void {
  let depth = 0,
    nodes = 0,
    levels = 0;
  const node = (under: number) => {
    levels += under;
    if (under > MAX_DEPTH || ++nodes > MAX_NODES || levels > MAX_LEVELS_READ) throw new UnavailablePageError("nested too deep or too large to be read");
  };
  // The parser the tree is built with: what it closes by itself is closed here too.
  new Parser({
    onopentagname: () => node(++depth),
    ontext: () => node(0),
    onclosetag: () => depth--,
  }).end(html);
}

/** The page, parsed once, after its title, main heading and opening text passed the boundary check. */
export function contentDocument(html: string) {
  assertReadableSize(html);
  const { document } = parseHTML(html);
  const body = document.querySelector("body");
  assertPageContent(document.querySelector("title")?.textContent ?? "", body ? leadText(body as unknown as PageNode) : stripTags(html));
  assertPageContent(document.querySelector("h1")?.textContent ?? "", "");
  return document;
}
