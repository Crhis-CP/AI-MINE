import { version } from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * Names the deterministic extraction of domain/extraction.ts, so a changed reading is stored beside the earlier one. It
 * lives in core/ because the readers of cached text (provision-store.ts) need only this name, not the old extraction.
 */
export const EXTRACTION_RECIPE = `html-policy-2/xml-policy-2/decode-strict-1/pdfjs-${version}`;
