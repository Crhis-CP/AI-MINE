import pdfjs from "pdfjs-dist/package.json" with { type: "json" };

/**
 * Names the reading of an original (pipeline/reading), so a changed reading is stored beside the earlier one. A reading
 * that used recognised files adds which ones after this name. It lives in core/ because the readers of cached text
 * (provision-store.ts) need only the name.
 */
export const EXTRACTION_RECIPE = `policy-reading-2/decode-strict-1/pdfjs-${pdfjs.version}`;
