/** What a file is, from its bytes: servers and file names are often wrong about it (TASK-1062). */
export type FileKind = "page" | "pdf" | "word" | "slides" | "image" | "sheet" | "archive" | "unknown";

const starts = (body: Buffer, ...signatures: string[]) => signatures.some((hex) => body.subarray(0, hex.length / 2).toString("hex") === hex);
const has = (body: Buffer, name: string, encoding: "latin1" | "utf16le") => body.includes(Buffer.from(name, encoding));

export function fileKind(bytes: Uint8Array, mediaType: string | null): FileKind {
  const body = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (starts(body, "255044462d")) return "pdf";
  // JPEG, PNG, GIF, TIFF (both byte orders), BMP, WebP.
  if (starts(body, "ffd8ff", "89504e470d0a1a0a", "474946383761", "474946383961", "49492a00", "4d4d002a")) return "image";
  if (starts(body, "424d") && body.length > 14 && body.readUInt32LE(2) === body.length) return "image";
  if (starts(body, "52494646") && body.subarray(8, 12).toString("latin1") === "WEBP") return "image";
  // The older Office files name their main stream in the directory of the container, the newer ones are ZIP archives.
  if (starts(body, "d0cf11e0a1b11ae1")) {
    if (has(body, "WordDocument", "utf16le")) return "word";
    if (has(body, "PowerPoint Document", "utf16le")) return "slides";
    return has(body, "Workbook", "utf16le") || has(body, "Book", "utf16le") ? "sheet" : "unknown";
  }
  if (starts(body, "504b0304")) {
    if (has(body, "word/document", "latin1")) return "word";
    if (has(body, "ppt/presentation", "latin1")) return "slides";
    return has(body, "xl/workbook", "latin1") ? "sheet" : "archive";
  }
  if (starts(body, "7b5c727466")) return "word";
  if (starts(body, "377abcaf271c", "526172211a07", "1f8b")) return "archive";
  if (/html|xml/iu.test(mediaType ?? "")) return "page";
  return /^\s*(?:<!doctype html|<html|<\?xml|<!--)/iu.test(
    body
      .subarray(0, 1000)
      .toString("latin1")
      .replace(/^\u00ef\u00bb\u00bf/u, ""),
  )
    ? "page"
    : "unknown";
}
