// Stage `docs`: every relative link in a tracked Markdown file leads somewhere and every code fence is closed, and
// the entry documents an agent reads first (AGENTS.md, CLAUDE.md, the system map) name only paths that exist.
// November 2026: the rule file named nine directories, branches and modules that were not there, and a reader
// could not tell which lines to trust.
//
// A path is a back-quoted token that starts with a top-level directory of the repository, or names a file at
// its root. Tokens with a placeholder (`tests/<file>.test.ts`), commands and URLs are
// not paths. `*` is a wildcard: something must match. A path followed by “（未建）” is planned: it must not
// exist yet, so the mark comes off in the change that creates it.
import { existsSync, globSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "./lib.ts";

export const ENTRY_DOCUMENTS = ["AGENTS.md", "CLAUDE.md", "docs/ARCHITECTURE.md", "docs/SECURITY.md"];
const PLANNED = "（未建）";

/** The back-quoted tokens of `text` that claim to be repository paths, with the line each is on. */
export function pathClaims(text: string, topLevel: ReadonlySet<string>): Array<{ line: number; path: string; planned: boolean }> {
  const out: Array<{ line: number; path: string; planned: boolean }> = [];
  let fenced = false;
  for (const [i, line] of text.split("\n").entries()) {
    if (line.startsWith("```")) fenced = !fenced;
    if (fenced) continue;
    for (const m of line.matchAll(/`([^`\n]+)`/g)) {
      const token = m[1]!.replace(/\/$/, "");
      if (/[\s<>…]/.test(token) || token.startsWith("/") || token.includes("://")) continue;
      // A single word is a path only when it names something at the root; anything with a slash claims to be a path.
      if (!token.includes("/") && !topLevel.has(token)) continue;
      out.push({ line: i + 1, path: token, planned: line.slice(m.index! + m[0].length).startsWith(PLANNED) });
    }
  }
  return out;
}

/** Every claim of the entry documents that the repository does not bear out. */
export function checkEntryPaths(root = ROOT, documents = ENTRY_DOCUMENTS): string[] {
  const topLevel = new Set(readdirSync(root));
  const problems: string[] = [];
  for (const doc of documents) {
    if (!existsSync(path.join(root, doc))) {
      problems.push(`${doc}: the entry document is missing`);
      continue;
    }
    for (const claim of pathClaims(readFileSync(path.join(root, doc), "utf8"), topLevel)) {
      const exists = claim.path.includes("*") ? globSync(claim.path, { cwd: root }).length > 0 : existsSync(path.join(root, claim.path));
      if (claim.planned && exists) problems.push(`${doc}:${claim.line}: ${claim.path} exists now: remove “${PLANNED}”`);
      if (!claim.planned && !exists) problems.push(`${doc}:${claim.line}: ${claim.path} does not exist`);
    }
  }
  return problems;
}

/** Relative links that lead nowhere and code fences left open, in the Markdown files among `files`. */
export function checkMarkdown(root: string, files: readonly string[]): string[] {
  const problems: string[] = [];
  for (const file of files.filter((name) => name.endsWith(".md") && existsSync(path.join(root, name)))) {
    const text = readFileSync(path.join(root, file), "utf8");
    if ((text.match(/^\s*```/gm)?.length ?? 0) % 2) problems.push(`${file}: a code fence is not closed`);
    const prose = text.replace(/^\s*```[\s\S]*?^\s*```/gm, "").replace(/`[^`\n]*`/g, "");
    for (const [, link, attribute] of prose.matchAll(/\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)|(?:src|href)="([^"]+)"/g)) {
      const target = (link ?? attribute)!;
      const local = decodeURI(target.split("#")[0]!);
      // An address, or a page of the site ("/privacy" in the terms), is not a file.
      if (!local || /^[a-z][a-z\d+.-]*:|^\//i.test(local)) continue;
      if (!existsSync(path.join(root, path.dirname(file), local))) problems.push(`${file}: ${target} does not exist`);
    }
  }
  return problems;
}
