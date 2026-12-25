import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ROOT, trackedFiles } from "../lib.ts";
import { scratch, write } from "./helpers.ts";

/** What every reader and agent starts from: a path these name in back quotes is there. */
const ENTRANCES = ["AGENTS.md", "CLAUDE.md", "docs/ARCHITECTURE.md", "docs/SECURITY.md"];
const withoutFences = (text: string) => text.replace(/^\s*```[\s\S]*?^\s*```/gm, "");

function deadPaths(root: string, file: string): string[] {
  return [...withoutFences(readFileSync(path.join(root, file), "utf8")).matchAll(/`([^`\s<>…]+)`/g)]
    .map(([, token]) => token!.replace(/\/$/, ""))
    .filter((token) => !token.startsWith("/") && !token.includes("://") && existsSync(path.join(root, token.split("/")[0]!)) && token.includes("/"))
    .filter((token) => !globSync(token, { cwd: root }).length);
}

function deadLinks(root: string, file: string): string[] {
  const text = readFileSync(path.join(root, file), "utf8");
  if ((text.match(/^\s*```/gm)?.length ?? 0) % 2) return [`${file}: a code fence is not closed`];
  return (
    [
      ...withoutFences(text)
        .replace(/`[^`\n]*`/g, "")
        .matchAll(/\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)|(?:src|href)="([^"]+)"/g),
    ]
      .map(([, link, attribute]) => decodeURI((link ?? attribute)!.split("#")[0]!))
      // An address, or a page of the site ("/privacy" in the terms), is not a file.
      .filter((link) => link && !/^[a-z][a-z\d+.-]*:|^\//i.test(link) && !existsSync(path.join(root, path.dirname(file), link)))
      .map((link) => `${file}: ${link}`)
  );
}

test("the documents name and link only what is there", () => {
  assert.deepEqual(
    ENTRANCES.flatMap((file) => deadPaths(ROOT, file).map((dead) => `${file}: ${dead}`)),
    [],
  );
  const documents = trackedFiles().filter((file) => file.endsWith(".md") && existsSync(path.join(ROOT, file)));
  assert.ok(documents.length > 30);
  assert.deepEqual(
    documents.flatMap((file) => deadLinks(ROOT, file)),
    [],
  );
});

test("a path or a link that leads nowhere is found; commands, placeholders and addresses are not paths", () => {
  const root = scratch();
  write(root, {
    "apps/web/page.md": "",
    "a.md":
      "`apps/web`, `apps/gone`, `apps/<name>`, `npm run check`, `/api/v1`, `apps/*/page.md`\n```\n`apps/ghost`\n```\n[in](apps/web/page.md#x) [out](gone.md) [web](https://example.invalid/x.md)\n",
  });
  assert.deepEqual(deadPaths(root, "a.md"), ["apps/gone"]);
  assert.deepEqual(deadLinks(root, "a.md"), ["a.md: gone.md"]);
});
