// The way back from a page (TASK-0903, TASK-1011): to the page of this site the reader came from, or to its parent when the
// reader started here.
import { useNavigate } from "react-router";

/**
 * Whether the page before this one is one of the site's own: earlier in this document, or, for a page opened from the other
 * reader (a document of its own, reader-impl.ts leavesBuild), the document before it.
 */
export function cameFromSite(): boolean {
  if (window.history.state?.idx > 0) return true;
  try {
    return window.history.length > 1 && !!document.referrer && new URL(document.referrer).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** Back to where the reader came from in this tab, or on to `fallback` when this page is where they started. */
export function useBack(fallback: string): () => void {
  const navigate = useNavigate();
  return () => (cameFromSite() ? window.history.back() : void navigate(fallback));
}
