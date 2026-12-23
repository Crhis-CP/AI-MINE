/**
 * The words of one original file of an exam paper (TASK-1060), read as the site reads it: what a quoted sentence has to
 * be found in. Null where a program cannot tell without a recognition of the file that nobody has bought yet.
 */
import * as cheerio from "cheerio";
import { decodeOriginal } from "../../core/extraction-parse.ts";
import { type FileRecognition, readFile } from "../reading/file.ts";
import { readPage } from "../reading/html.ts";
import { fileKind } from "../reading/kind.ts";

const MOST_PAGES = 1_000;
export async function originalText(bytes: Buffer, recognition: FileRecognition | null = null): Promise<string | null> {
  const kind = fileKind(bytes, null);
  if (kind === "page") {
    const $ = cheerio.load(decodeOriginal(bytes, "text/html; charset=utf-8"));
    return readPage($, $("body")[0]!, { url: "https://original.invalid/" })
      .blocks.map((block) => block.text)
      .join("\n");
  }
  const reading = await readFile(kind, bytes, "", MOST_PAGES, recognition);
  return reading.blocks.length ? reading.blocks.map((block) => block.text).join("\n") : null;
}
