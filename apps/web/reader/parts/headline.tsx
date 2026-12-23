// A large headline (TASK-1043), on the event page and at the head of the home page: it breaks only between the pieces
// the server found (story/title.server.ts), so no word is ever split across two lines.
import { Fragment } from "react";
import "../styles/beads.css";

/** A line may also end at a space, a slash or a hyphen: a piece that has one is set as a block of its own to stay whole. */
function HeadlinePiece({ text }: { text: string }) {
  const word = text.trimEnd();
  if (!/[\s/-]/.test(word)) return text;
  return (
    <>
      <span className="inline-block max-w-full">{word}</span>
      {text.slice(word.length)}
    </>
  );
}

/** Goes inside an element of the class `ev-headline`. */
export function Headline({ parts }: { parts: readonly string[] }) {
  return parts.map((part, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one title never move.
    <Fragment key={i}>
      {i > 0 && <wbr />}
      <HeadlinePiece text={part} />
    </Fragment>
  ));
}
