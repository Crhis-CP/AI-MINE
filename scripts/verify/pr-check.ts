// The two rules a pull request itself must meet (AGENTS.md「上线保险」). Both are tripwires against haste, not a
// security boundary: whoever writes the description can write any link.
//   1. A change to a high-risk path names its independent review in the description: "- 独立审查：<link>".
//   2. A migration that is already on main is never edited or deleted; it may have run in production.
//   node scripts/verify/pr-check.ts      reads $GITHUB_EVENT_PATH; node: modules only, so it runs before npm ci
import { readFileSync } from "node:fs";
import path from "node:path";
import { git, tryGit } from "./lib.ts";

const MIGRATIONS = ["database/migrations/**", "modules/*/migrations/**"];
/** What an independent review reads before it is merged, by what it can do. */
export const HIGH_RISK: Record<string, string[]> = {
  "production data and the schema": [
    "database/**",
    "modules/*/migrations/**",
    "scripts/migrations/**",
    "scripts/db-roles/**",
    "scripts/{migrate,db-roles}.ts",
    "packages/backend/src/operations/{backup,retention}.ts",
  ],
  "who may do what": [
    "packages/backend/src/admin/{auth,http}.ts",
    "packages/backend/src/admin/account*.ts",
    "packages/backend/src/identity/*.ts",
    "apps/api/src/routes/{admin,admin-auth,ingest}.ts",
    "apps/web/{host-policy,request-guard}.ts",
    "scripts/accounts/**",
  ],
  "what runs on the server": [
    "deploy/**",
    ".github/**",
    "Dockerfile",
    ".dockerignore",
    "docker-compose*.yml",
    "package.json",
    "apps/*/package.json",
    "package-lock.json",
    ".npmrc",
    "scripts/{apply-release-controls,register-release-notes}.ts",
  ],
  "what is spent": [
    "industry/usage-controls.json",
    "industry/prompts/**",
    "industry/selection.ts",
    "packages/backend/src/providers/**",
    "packages/backend/src/operations/usage-protection.ts",
  ],
  "the checks and the rules": ["scripts/verify/*.ts", "scripts/verify/tests/{workflow,pins,run,structure,compose}.test.ts", "biome.jsonc", "AGENTS.md"],
};

/** A leading dot (.github, deploy/.env.example) is no wildcard match for matchesGlob: it is read as an ordinary name. */
const plain = (name: string) => name.replace(/(^|\/)\./g, "$1");
export const inside = (file: string, patterns: string[]) => patterns.some((pattern) => path.matchesGlob(plain(file), plain(pattern)));

/** The link on the review line, or null: a comment or review on this repository, where everyone can read the conclusion. */
export function reviewLink(body: string): string | null {
  const [, rest = ""] = body.replace(/<!--[\s\S]*?-->/g, "").match(/^\s*[-*]?\s*\**独立审查\**\s*[：:](.*)$/m) ?? [];
  return rest.match(/https:\/\/github\.com\/crhis-cp\/ai-mine\/(?:pull|issues)\/\d+#[^\s)>]+/i)?.[0] ?? null;
}

/** `changed`: lines of `git diff --name-status --no-renames`. `body`: null on main, where the pull request was checked. */
export function prProblems(changed: string[], body: string | null): string[] {
  const files = changed.filter(Boolean).map((line) => ({ status: line[0]!, file: line.slice(line.indexOf("\t") + 1) }));
  const problems = files
    .filter(({ status, file }) => status !== "A" && inside(file, MIGRATIONS))
    .map(({ file }) => `${file}: a migration that is on main is never changed or deleted; add a new one`);
  const risky = files.map(({ file }) => file).filter((file) => inside(file, Object.values(HIGH_RISK).flat()));
  if (body !== null && risky.length && !reviewLink(body))
    problems.push(
      `高风险路径（${risky.slice(0, 5).join("、")}${risky.length > 5 ? ` 等 ${risky.length} 个` : ""}）要先有独立审查：在 PR 描述里写一行“- 独立审查：<写着审查结论的那条评论的链接>”`,
    );
  return problems;
}

/** What the commit (or, without `head`, the working tree) changes since it left `base`. */
export const changedSince = (base: string, head?: string): string[] =>
  git(["-c", "core.quotePath=false", "diff", "--name-status", "--no-renames", base, ...(head ? [head] : [])]).split("\n");

if (import.meta.main) {
  const { GITHUB_EVENT_PATH: file, GITHUB_REF: ref } = process.env;
  const event = file ? JSON.parse(readFileSync(file, "utf8")) : {};
  const base = tryGit(["merge-base", "origin/main", "HEAD"]);
  if (!base) throw new Error("origin/main is not here to compare with");
  // A run started by hand on a branch has no description to read: a high-risk change is then not passed.
  const body = event.pull_request ? (event.pull_request.body ?? "") : ref === "refs/heads/main" ? null : "";
  const problems = prProblems(changedSince(base, "HEAD"), body);
  for (const problem of problems) console.log(`::error::${problem}`);
  console.log(problems.length ? `${problems.length} problems` : "migrations kept; high-risk paths reviewed or untouched");
  process.exit(problems.length ? 1 : 0);
}
