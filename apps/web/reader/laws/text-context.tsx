// The full text as the whole page shares it (TASK-1071): how it is being read, how much of it is here, and the way from a
// quotation anywhere on the page to the words around it, and back.
import { createContext, type ReactNode, useContext, useRef, useState } from "react";
import { useEntryState } from "../lib/entry-state.ts";
import { goTo, point } from "../lib/scroll.ts";
import { useSay } from "../parts/toast.tsx";
import { counterpart, type LawText, locate, type TextBlock, type TextLanguage } from "./text-model.ts";
import { type Streams, useStreams } from "./text-read.ts";
import { useLawView } from "./view.tsx";

export const TEXT_SECTION = "law-text";
export const blockId = (id: string) => `${TEXT_SECTION}-${id}`;

export interface Quoted {
  quote: string | null;
  quote_language: string;
  clause: string | null;
}
/** A language by its number, two of them side by side, or what changed since an earlier copy. */
export type TextView = "both" | "changes" | (string & {});
/** The block a quotation stands in, and what led there: the link, and the row that holds it, which may be folded since. */
export interface Found {
  block: string;
  quote: string | null;
  from: HTMLElement;
  row: Element;
}
/** What came of looking for a quotation: the page is at it, it is not in the text here, the text could not be read, or the reader went on to something else. */
export type Looked = "found" | "missing" | "unread" | "left";
/** A paragraph the reader is at: which it is, how far on in the text, and how far down the screen it stands. */
export interface Place {
  id: string;
  row: number;
  top: number;
}
/** How the text on the page keeps the reader's place: `place` says where they are, `turn` makes the change and leaves them there. */
interface Keeping {
  place: () => Place | null;
  turn: (change: () => void) => void;
}

interface FullText extends Pick<Streams, "streamOf" | "read"> {
  text: LawText;
  /** How it is asked to be read; `drawn` stands on the page until that is here. */
  view: TextView;
  drawn: TextView;
  /** The two languages that can stand side by side. */
  pair: readonly [TextLanguage, TextLanguage] | null;
  /** `name` is what the reader pressed for it. */
  open: (view: TextView, name: string, keeping: Keeping) => void;
  found: Found | null;
  show: (quoted: Quoted, from: HTMLElement) => Promise<Looked>;
  back: () => void;
}
const Context = createContext<FullText | null>(null);
/** Null on a page whose document has no text here. */
export const useFullText = (): FullText | null => useContext(Context);

const base = (language: string) => language.split("-")[0]!.toLowerCase();
const has = (rows: readonly TextBlock[], id: string) => rows.some(({ block_id }) => block_id === id);
/** Two languages have the same paragraphs, but for some still to be translated: this much further on, one will not come any more. */
const PAST = 50;

export function FullTextProvider({ text, children }: { text: LawText | null; children: ReactNode }) {
  const { words } = useLawView();
  const say = useSay();
  const [drawn, setDrawn] = useEntryState<TextView>("text-view", text?.compare ? "changes" : (text?.shown ?? ""));
  const [asked, setAsked] = useState<TextView | null>(null);
  const { streamOf, read, reach } = useStreams(text);
  const [found, setFound] = useState<Found | null>(null);
  /** What the reader asked for last; whatever was still being read for something before it changes nothing any more. */
  const last = useRef(0);
  if (!text) return <Context value={null}>{children}</Context>;
  const { languages } = text;
  const first = languages.find((one) => counterpart(one, languages));
  const second = first && counterpart(first, languages);
  const open = async (next: TextView, name: string, keeping: Keeping) => {
    const mine = ++last.current;
    setFound(null);
    setAsked(next);
    const at = keeping.place();
    const wanted = next === "both" ? [first!, second!] : languages.filter(({ id }) => id === next);
    const rows = await Promise.all(
      wanted.map((language) => reach(language, (rows) => (at ? has(rows, at.id) || rows.length > at.row + PAST : rows.length > 0))),
    );
    if (mine !== last.current) return;
    if (rows.includes(null)) {
      setAsked(null);
      say(words.viewUnread(name), { alert: true, action: { label: words.retry, act: () => void open(next, name, keeping) } });
      return;
    }
    keeping.turn(() => {
      setDrawn(next);
      setAsked(null);
    });
  };
  const show = async (quoted: Quoted, from: HTMLElement): Promise<Looked> => {
    const mine = ++last.current;
    setAsked(null);
    // The words are the original's; a translation has the same blocks under the same numbers.
    const original = languages.find(({ kind, language }) => kind !== "ai_translation" && base(language) === base(quoted.quote_language)) ?? languages[0]!;
    // The words are enough to stop at; an article's number says something only once all of the text is here.
    const rows = await reach(original, (rows) => locate(rows, { ...quoted, clause: null }) !== null);
    if (mine !== last.current) return "left";
    const block = rows && locate(rows, quoted);
    if (!block) return rows ? "missing" : "unread";
    const shown = drawn === "both" ? first : languages.find(({ id }) => id === drawn);
    const there = shown && (await reach(shown, (rows) => has(rows, block)));
    if (mine !== last.current) return "left";
    if (!there || !has(there, block)) setDrawn(original.id);
    setFound({ block, quote: quoted.quote, from, row: from.closest("li, section")! });
    return "found";
  };
  const value: FullText = {
    text,
    view: asked ?? drawn,
    drawn,
    pair: first && second ? [first, second] : null,
    open: (...asked) => void open(...asked),
    streamOf,
    read,
    found,
    show,
    back: () => {
      if (!found) return;
      const { from, row } = found;
      const at = from.isConnected ? from.closest("figure")! : row;
      setFound(null);
      goTo(at, { center: true });
      point(at);
      from.focus({ preventScroll: true });
    },
  };
  return <Context value={value}>{children}</Context>;
}
