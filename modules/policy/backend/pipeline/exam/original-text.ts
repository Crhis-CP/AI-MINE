/**
 * The words of one original file of an exam paper (TASK-1060), as plainly as they can be had without a model: enough to
 * find a quoted sentence in it. Null where no program here reads the file: a picture, a scan, an old Word file.
 */
import { decodeOriginal } from "../../core/extraction-parse.ts";
import * as cheerio from "cheerio";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export async function originalText(bytes: Buffer): Promise<string | null> {
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") {
    const task = getDocument({
      data: Uint8Array.from(bytes),
      useWorkerFetch: false,
      disableAutoFetch: true,
      disableStream: true,
      enableXfa: false,
      verbosity: 0,
    });
    try {
      const document = await task.promise;
      let text = "";
      for (let number = 1; number <= document.numPages; number++) {
        const page = await document.getPage(number);
        for (const item of (await page.getTextContent()).items) if ("str" in item) text += item.str + (item.hasEOL ? "\n" : "");
        text += "\n";
        page.cleanup();
      }
      return text.trim() ? text : null;
    } finally {
      await task.destroy();
    }
  }
  if (!/^\s*(?:<!doctype html|<html|<!--)/iu.test(bytes.subarray(0, 1000).toString("latin1"))) return null;
  const $ = cheerio.load(decodeOriginal(bytes, "text/html; charset=utf-8"));
  $("script,style,noscript,template").remove();
  return $("body").text();
}
