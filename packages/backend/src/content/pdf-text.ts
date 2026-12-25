import { fork } from "node:child_process";

export const PDF_TEXT_LIMITS = { bytes: 6 * 1024 * 1024, pages: 100, itemsPerPage: 20_000, characters: 1_000_000, timeoutMs: 15_000, memoryMb: 192 } as const;
export class PdfPasswordRequired extends Error {}
/** What the reader (pdf-text-reader.ts) says: the text, or the name of what went wrong. */
export type PdfTextSaid = { text: string } | { error: string };
let reading: Promise<unknown> = Promise.resolve();

/** One at a time, each in a process of its own: a file that takes too much memory or time ends that process, never this one. */
export function readPdfText(bytes: Uint8Array): Promise<string> {
  const next = reading.then(async () => {
    if (bytes.byteLength > PDF_TEXT_LIMITS.bytes || ![37, 80, 68, 70, 45].every((value, i) => bytes[i] === value))
      throw new Error("PDF格式或文件容量不符合读取要求");
    const reader = fork(new URL("./pdf-text-reader.ts", import.meta.url), {
      env: {},
      execArgv: [`--max-old-space-size=${PDF_TEXT_LIMITS.memoryMb}`],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<string>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("PDF文字读取超时")), PDF_TEXT_LIMITS.timeoutMs);
        reader.once("message", (said: PdfTextSaid) => {
          if ("text" in said) return said.text.length > PDF_TEXT_LIMITS.characters ? reject(new Error("PDF文字结果不符合读取要求")) : resolve(said.text);
          if (said.error === "PasswordException") reject(new PdfPasswordRequired("PDF需要密码，不能直接读取"));
          else reject(new Error(said.error === "PdfCapacity" ? "PDF超过本地文字读取容量" : "PDF文字读取未完成"));
        });
        // Not once: a reader that could not be started says so, and then again when the file is sent to it.
        reader.on("error", () => reject(new Error("PDF文字读取未完成")));
        reader.once("exit", () => reject(new Error("PDF文字读取进程已退出")));
        reader.send(bytes);
      });
    } finally {
      clearTimeout(timer);
      reader.kill("SIGKILL");
    }
  });
  reading = next.catch(() => undefined);
  return next;
}
