// The process that takes one PDF apart (pdf-text.ts starts it, sends the file, and ends it).
import { fileURLToPath } from "node:url";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDF_TEXT_LIMITS, type PdfTextSaid } from "./pdf-text.ts";

const capacity = () => {
  throw Object.assign(new Error("PDF capacity exceeded"), { name: "PdfCapacity" });
};
const entry = import.meta.resolve("pdfjs-dist/legacy/build/pdf.mjs");

async function textOf(data: Uint8Array): Promise<string> {
  const task = getDocument({
    data,
    stopAtErrors: true,
    useWorkerFetch: false,
    disableAutoFetch: true,
    disableStream: true,
    enableXfa: false,
    verbosity: 0,
    cMapUrl: fileURLToPath(new URL("../../cmaps/", entry)),
    standardFontDataUrl: fileURLToPath(new URL("../../standard_fonts/", entry)),
    wasmUrl: fileURLToPath(new URL("../../wasm/", entry)),
  });
  const document = await task.promise;
  if (document.numPages > PDF_TEXT_LIMITS.pages) capacity();
  const pages: string[] = [];
  let length = 0;
  for (let number = 1; number <= document.numPages; number++) {
    const page = await document.getPage(number);
    const { items } = await page.getTextContent();
    if (items.length > PDF_TEXT_LIMITS.itemsPerPage) capacity();
    const text = items
      .flatMap((item) => ("str" in item ? [item.str + (item.hasEOL ? "\n" : " ")] : []))
      .join("")
      .trim();
    length += text.length + 2;
    if (length > PDF_TEXT_LIMITS.characters) capacity();
    pages.push(text);
    page.cleanup();
  }
  return pages.join("\n\n").trim();
}

process.once("message", (file: Uint8Array) =>
  textOf(Uint8Array.from(file))
    .then((text): PdfTextSaid => ({ text }))
    .catch((error: Error): PdfTextSaid => ({ error: error.name }))
    .then((said) => process.send!(said)),
);
process.once("disconnect", () => process.exit());
