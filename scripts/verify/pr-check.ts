// The two rules a pull request itself must meet (AGENTS.md「上线保险」). Both are tripwires against haste, not a
// security boundary: whoever writes the description can write any link.
//   1. A change to a high-risk path names its independent review in the description: "- 独立审查：<link>".
//   2. A migration that is already on main is never edited or deleted; it may have run in production.
//   node scripts/verify/pr-check.ts      reads $GITHUB_EVENT_PATH; node: modules only, so it runs before npm ci
import { readFileSync } from "node:fs";
import path from "node:path";
import { tryGit } from "./lib.ts";

const MIGRATIONS = ["database/migrations/**", "modules/*/migrations/**"];
/** Production data, access and what installs itself on the server. */
export const HIGH_RISK = [
  ...MIGRATIONS,
  "database/roles/**",
  "database/migration-inventory.json",
  "deploy/**",
  ".github/workflows/**",
  "Dockerfile",
  "docker-compose.yml",
  "scripts/{migrate,apply-release-controls,register-release-notes}.ts",
  "scripts/migrations/**",
  "scripts/accounts/**",
  "packages/backend/src/admin/{auth,http}.ts",
  "packages/backend/src/admin/account*.ts",
  "apps/api/src/routes/admin-auth.ts",
  "apps/web/{host-policy,request-guard}.ts",
];

const inside = (file: string, patterns: string[]) => patterns.some((pattern) => path.matchesGlob(file, pattern));

/** The link on the review line, or null. The template's own comment and an unfilled line do not count. */
export function reviewLink(body: string): string | null {
  const [, rest = ""] = body.replace(/<!--[\s\S]*?-->/g, "").match(/^\s*[-*]?\s*\**独立审查\**\s*[：:](.*)$/m) ?? [];
  return rest.match(/https:\/\/[^\s)>]+/)?.[0] ?? null;
}

/** `changed`: lines of `git diff --name-status --no-renames`. `body`: null outside a pull request. */
export function prProblems(changed: string[], body: string | null): string[] {
  const files = changed.filter(Boolean).map((line) => ({ status: line[0]!, file: line.slice(line.indexOf("\t") + 1) }));
  const problems = files
    .filter(({ status, file }) => status !== "A" && inside(file, MIGRATIONS))
    .map(({ file }) => `${file}: a migration that is on main is never changed or deleted; add a new one`);
  const risky = files.map(({ file }) => file).filter((file) => inside(file, HIGH_RISK));
  if (body !== null && risky.length && !reviewLink(body))
    problems.push(
      `高风险路径（${risky.slice(0, 5).join("、")}${risky.length > 5 ? ` 等 ${risky.length} 个` : ""}）要先有独立审查：在 PR 描述里写一行“- 独立审查：<审查结论的链接>”`,
    );
  return problems;
}

/** What the commit (or, without `head`, the working tree) changes since it left `base`. */
export const changedSince = (base: string, head?: string): string[] =>
  (tryGit(["diff", "--name-status", "--no-renames", base, ...(head ? [head] : [])]) ?? "").split("\n");

if (import.meta.main) {
  const event = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")) : {};
  const pull = event.pull_request as { body?: string | null } | undefined;
  const base = tryGit(["merge-base", "origin/main", "HEAD"]);
  if (!base) throw new Error("origin/main is not here to compare with");
  const problems = prProblems(changedSince(base, "HEAD"), pull ? (pull.body ?? "") : null);
  for (const problem of problems) console.log(`::error::${problem}`);
  console.log(problems.length ? `${problems.length} problems` : "migrations kept; high-risk paths reviewed or untouched");
  process.exit(problems.length ? 1 : 0);
}
