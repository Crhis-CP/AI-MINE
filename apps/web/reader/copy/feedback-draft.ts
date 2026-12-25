import { KEYS } from "../lib/local-state.ts";

export interface Draft {
  content: string;
  email: string;
  pageUrl: string;
  submission?: { key: string; signature: string };
}

function parseDraft(value: unknown): Draft | null {
  if (typeof value !== "object" || !value || Array.isArray(value)) return null;
  const d = value as Partial<Draft>;
  const submission =
    typeof d.submission?.key === "string" && /^[0-9a-f-]{36}$/i.test(d.submission.key) && typeof d.submission?.signature === "string"
      ? { key: d.submission.key, signature: d.submission.signature }
      : undefined;
  return { content: String(d.content ?? ""), email: String(d.email ?? ""), pageUrl: String(d.pageUrl ?? ""), submission };
}

export function readDraft(): Draft | null {
  try {
    return parseDraft(JSON.parse(localStorage.getItem(KEYS.feedbackDraft) ?? "null"));
  } catch {
    return null;
  }
}

/** Whether this browser keeps the draft now. */
export function writeDraft(draft: Draft | null): boolean {
  try {
    if (draft === null) localStorage.removeItem(KEYS.feedbackDraft);
    else localStorage.setItem(KEYS.feedbackDraft, JSON.stringify({ ...draft, savedAt: new Date().toISOString() }));
    return true;
  } catch {
    return false;
  }
}
