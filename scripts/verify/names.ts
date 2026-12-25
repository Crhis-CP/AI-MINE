// The names, brand colours and ring loader of the project this site grew from appear nowhere but in the licence notices
// we must keep (Owner 2026-12-04). Read by tests/names.test.ts for the repository and by the build-web stage for what
// readers download. Text is read as written and with its \uXXXX escapes decoded.
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "./lib.ts";

const NAMES = /aihot|ai hot|khazix|卡兹克|#176b75|#2ce2e8|RingMark/gi;
const NOTICES = ["LICENSES/THIRD-PARTY-MIT.txt", "NOTICE", "scripts/verify/names.ts"];

/** Where one of them appears in these files (paths from the repository's root) or in the paths themselves. */
export function foreignNames(files: readonly string[], root = ROOT): string[] {
  return files
    .filter((file) => !NOTICES.includes(file))
    .flatMap((file) => {
      const written = `${file}\n${readFileSync(path.join(root, file), "utf8")}`;
      const decoded = written.replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
      return [...new Set([...written.matchAll(NAMES), ...decoded.matchAll(NAMES)].map(([name]) => `${file}: "${name}"`))];
    });
}
