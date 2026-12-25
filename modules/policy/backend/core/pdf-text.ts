// Whether a policy PDF can be read from its text layer, page by page (DEC-79, plan 2.13). Pure and deterministic: no
// model, no rendering, no I/O. pipeline/reading/pdf.ts reads each page's text layer and image placements and classifies
// the pages here: the text of a text page is used as it is, a scan is recognised, a mixed page is both.

/**
 * Visible characters a page's text layer needs to count as text. 20 is a guess that nothing has tested yet: of the 161
 * PDF pages among the policy exam's originals none has between 1 and 99 characters.
 */
export const PDF_TEXT_MIN_CHARS = 20;

/**
 * Share of a page's area covered by images at which a page with a sound text layer counts as `mixed` (review D10): its
 * text is used and the page is recognised as well, because a table, map or annex reproduced as an image carries content
 * the text layer does not have; a letterhead, seal, logo or signature covers a few percent of a page. Unmeasured: none
 * of the policy exam's originals has such a page. It also takes in a text page over a full-page background or watermark
 * image, and a scanned page that carries an OCR text layer; what is recognised there beside the text layer is only what
 * the layer lacks, so the error costs a recognition and no wrong text.
 */
export const PDF_IMAGE_AREA_MIXED = 0.25;

/** `text`: read from the text layer. `scan`: nothing on it is read as text. `mixed`: text read, and the page recognised as well. */
export type PdfPageKind = "text" | "scan" | "mixed";

export interface PdfPageFacts {
  /** Characters of the page's text layer other than white space, as `pdfTextCounts` counts them. */
  textChars: number;
  /** U+FFFD replacement characters on the text layer, the mark of a lost font mapping (`pdfTextCounts`). */
  replacementChars: number;
  /**
   * Share of the page's area covered by images: for each image painted on the page, the area its unit square takes under
   * the transformation in effect (|a·d − b·c|), summed over the images and divided by the page's area. Overlapping images
   * count twice; every value at or above PDF_IMAGE_AREA_MIXED has the same effect.
   */
  imageArea: number;
}

const count = (value: number, name: string) => {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a whole number of characters, got ${value}`);
};

/** White space a page's count leaves out. No-break spaces (U+00A0, U+2007, U+202F), U+1680 and U+FEFF count as characters, though JavaScript's \s would remove them. */
const PAGE_WHITE_SPACE = /[\t\n\v\f\r \u0085\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]/u;

/** The text counts of one page: code points other than white space, and the U+FFFD among them. */
export function pdfTextCounts(text: string): Pick<PdfPageFacts, "textChars" | "replacementChars"> {
  let textChars = 0,
    replacementChars = 0;
  for (const char of text) {
    if (PAGE_WHITE_SPACE.test(char)) continue;
    textChars++;
    if (char === "\uFFFD") replacementChars++;
  }
  return { textChars, replacementChars };
}

/**
 * What one page is. A broken text layer (any U+FFFD), or one with fewer than PDF_TEXT_MIN_CHARS visible characters, is a scan,
 * whatever images the page paints. A sound text layer is text, or mixed when images cover at least
 * PDF_IMAGE_AREA_MIXED of the page; smaller images (seals, letterheads) are a note for the reader, not a gap.
 */
export function pdfPageKind(page: PdfPageFacts): PdfPageKind {
  count(page.textChars, "textChars");
  count(page.replacementChars, "replacementChars");
  if (!Number.isFinite(page.imageArea) || page.imageArea < 0) throw new RangeError(`imageArea must be a share of the page area, got ${page.imageArea}`);
  if (page.replacementChars > 0 || page.textChars < PDF_TEXT_MIN_CHARS) return "scan";
  return page.imageArea >= PDF_IMAGE_AREA_MIXED ? "mixed" : "text";
}
