/**
 * Which program the policy exam examines (TASK-1061): one hash over everything of this module that makes a reader page
 * or puts it to the questions, with the tables of official sources and names, the prompts, and the versions of the
 * libraries that read a file. A qualification holds for exactly this; a changed line anywhere in it is examined first.
 *
 * Left out is what no paper goes through, because an exam cannot say anything of it: the engine (@amp/backend) and the
 * contracts, which have tests of their own and change every day; and what stores, finds and links the pages of the site
 * (publication/policies-publish.ts, domain/interpretation-runtime.ts, read.ts, relations.ts, laws/read.ts and the views
 * around it). That the site shows of a document what the exam is shown of it is held by tests/policy-exam-chain.test.ts.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promptVersion } from "@amp/backend/editorial/prompts";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { INVIGILATOR_PROMPT } from "./invigilator.ts";

const ROOT = new URL("../../../../../", import.meta.url);
/** The page as it is made for the exam and for the site, and how a sitting is held. */
const EXAMINED = ["modules/policy/backend/exam-page.ts", "modules/policy/backend/pipeline/exam/sitting.ts"];
/** What a model is told of a text that has been read, what it is asked, and what becomes of its replies. */
export const INTERPRETING = ["modules/policy/backend/domain/interpretation-engine.ts", "modules/policy/backend/publication/read-facts.ts"];
/** What a stored page is turned into at every look at it, whichever program made it (read.ts, laws/read.ts). */
const SHOWING = ["modules/policy/backend/laws/from-policy.ts", "modules/policy/backend/reader-copy.ts"];
const PROMPTS = ["policy-triage", "policy-fulltext", "policy-interpret", "policy-verify", INVIGILATOR_PROMPT];
/** `import … from "x"`, `export … from "x"`, `import "x"` and `import("x")`, at the start of a line or after a brace. */
const IMPORTED = /^(?:import|export|\})[^"'`;]*?\bfrom "([^"\n]+)"|^import "([^"\n]+)"|\bimport\("([^"\n]+)"\)/gmu;

const relative = (url: URL) => url.href.slice(ROOT.href.length);
const json = (file: string): unknown => JSON.parse(readFileSync(new URL(file, ROOT), "utf8"));

/** The files that make up a program, by their path in the repository, and the libraries they are written with. */
export function programFiles(starts: readonly string[] = EXAMINED): { files: string[]; libraries: string[] } {
  const files = new Set<string>(),
    libraries = new Set<string>(),
    industry = json("industry/package.json") as { exports: Record<string, string> };
  const open = starts.map((file) => new URL(file, ROOT));
  for (let file = open.pop(); file; file = open.pop()) {
    if (files.has(relative(file))) continue;
    files.add(relative(file));
    if (!file.href.endsWith(".ts")) continue;
    for (const [, named, bare, called] of readFileSync(file, "utf8").matchAll(IMPORTED)) {
      const from = (named ?? bare ?? called)!;
      if (from.startsWith(".")) open.push(new URL(from, file));
      else if (from.startsWith("@amp/industry/")) open.push(new URL(industry.exports[`./${from.slice("@amp/industry/".length)}`]!, new URL("industry/", ROOT)));
      else if (!from.startsWith("@amp/") && !from.startsWith("node:")) libraries.add(from.split("/", from.startsWith("@") ? 2 : 1).join("/"));
    }
  }
  return { files: [...files].sort(), libraries: [...libraries].sort() };
}

function hashOf(name: string, starts: readonly string[], prompts: readonly string[]): string {
  const { files, libraries } = programFiles(starts),
    { packages } = json("package-lock.json") as { packages: Record<string, { version?: string }> };
  return sha256(
    stableJson([
      name,
      files.map((file) => [file, sha256(readFileSync(fileURLToPath(new URL(file, ROOT))))]),
      libraries.map((library) => [library, packages[`node_modules/${library}`]?.version ?? null]),
      promptVersion(...prompts),
    ]),
  );
}
// Read once: the files of a running process do not change under it.
let examined: string | null = null,
  interpreting: string | null = null,
  showing: string | null = null;
export const examinedProgram = () => (examined ??= hashOf("policy-exam-program-1", EXAMINED, PROMPTS));
/**
 * The part of it that interprets. An interpretation is kept with this name, so that it is made again when this has
 * changed and not when a page only says something in other words; its prompts are in the name of its recipe already.
 */
export const interpretingProgram = () => (interpreting ??= hashOf("policy-interpreting-program-1", INTERPRETING, []));
/** The part of it that older pages are shown by as well: where that did not pass, theirs may be wrong too (releases.ts). */
export const showingProgram = () => (showing ??= hashOf("policy-showing-program-1", SHOWING, []));
