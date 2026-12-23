// The full text as the whole page shares it (TASK-1071): how it is being read, how much of it is here, and the way from a
// quotation anywhere on the page to the words around it, and back.
import { createContext, type ReactNode, useContext, useState } from "react";
import { scrollBehavior } from "../../app/lib/motion.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { counterpart, type LawText, locate, type TextLanguage } from "./text-model.ts";
import { type Stream, useStreams } from "./text-read.ts";

export const TEXT_SECTION = "law-text";
export const blockId = (id: string) => `${TEXT_SECTION}-${id}`;

export interface Quoted {
  quote: string | null;
  quote_language: string;
  clause: string | null;
}
/** A language by its number, two of them side by side, or what changed since an earlier copy. */
export type TextView = "both" | "changes" | (string & {});
/** Where a quotation led: to a block, or nowhere when its words are not in the text as it stands here. */
export interface Found {
  block: string | null;
  quote: string | null;
  from: HTMLElement;
}

interface FullText {
  text: LawText;
  view: TextView;
  /** The two languages that can stand side by side. */
  pair: readonly [TextLanguage, TextLanguage] | null;
  open: (view: TextView) => void;
  streamOf: (id: string) => Stream;
  read: (language: TextLanguage) => Promise<Stream>;
  found: Found | null;
  show: (quoted: Quoted, from: HTMLElement) => Promise<void>;
  back: () => void;
}
const Context = createContext<FullText | null>(null);
/** Null on a page whose document has no text here. */
export const useFullText = (): FullText | null => useContext(Context);

const base = (language: string) => language.split("-")[0]!.toLowerCase();

export function FullTextProvider({ text, children }: { text: LawText | null; children: ReactNode }) {
  const [view, open] = useEntryState<TextView>("text-view", text?.compare ? "changes" : (text?.shown ?? ""));
  const { streamOf, read } = useStreams(text);
  const [found, setFound] = useState<Found | null>(null);
  if (!text) return <Context value={null}>{children}</Context>;
  const { languages } = text;
  const first = languages.find((one) => counterpart(one, languages));
  const second = first && counterpart(first, languages);
  const show = async (quoted: Quoted, from: HTMLElement) => {
    setFound(null);
    // The words are the original's; a translation has the same blocks under the same numbers.
    const original = languages.find(({ kind, language }) => kind !== "ai_translation" && base(language) === base(quoted.quote_language)) ?? languages[0]!;
    if (streamOf(original.id).next !== null || !streamOf(original.id).rows.length)
      document.getElementById(TEXT_SECTION)?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    const block = locate((await read(original)).rows, quoted);
    const shown = view === "both" ? first : languages.find(({ id }) => id === view);
    const there = block && shown && (await read(shown)).rows.some(({ block_id }) => block_id === block);
    if (!there) open(original.id);
    setFound({ block, quote: quoted.quote, from });
  };
  const value: FullText = {
    text,
    view,
    pair: first && second ? [first, second] : null,
    open: (next) => {
      setFound(null);
      open(next);
    },
    streamOf,
    read,
    found,
    show,
    back: () => {
      if (!found) return;
      found.from.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
      found.from.focus({ preventScroll: true });
      setFound(null);
    },
  };
  return <Context value={value}>{children}</Context>;
}
