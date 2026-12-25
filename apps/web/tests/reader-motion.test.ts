// The site moves in one language (docs/DESIGN.md, 动效). How long things take and how they move is written down twice,
// for the styles (styles/motion.css) and for the scripts (lib/motion.ts); every page uses those. A page that makes up its
// own is found here, with the way it is done elsewhere.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { EASE, TIME } from "../reader/lib/motion.ts";

const root = path.join(import.meta.dirname, "../reader");
const files = readdirSync(root, { recursive: true })
  .map((name) => String(name).replaceAll("\\", "/"))
  .filter((name) => /\.(tsx?|css)$/.test(name))
  // Notes are not code.
  .map((name) => ({
    name,
    text: readFileSync(path.join(root, name), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, (note) => note.replace(/[^\n]/g, " ")),
  }));
/** Pages still written the old way, before the site had one language of movement. The list only gets shorter. */
const OLD = [
  "changelog/AggregationFlow.tsx",
  "changelog/MajorNotice.tsx",
  "changelog/Showcase202611.tsx",
  "changelog/blocks/CountryLatest.tsx",
  "changelog/changelog-flow.css",
  "changelog/player/Film.tsx",
  "copy/CopyPage.tsx",
  "lists/Filters.tsx",
  "lists/IntentLink.tsx",
  "lists/PhoneBar.tsx",
  "lists/ReadingGroup.tsx",
  "lists/Sheet.tsx",
  "lists/Tabs.tsx",
  "lists/ThemeSwitch.tsx",
  "lists/Timeline.tsx",
  "lists/parts.tsx",
  "report/Halftone.tsx",
  "report/ReportNav.tsx",
  "report/ReportPaper.tsx",
  "routes/changelog.tsx",
  "routes/feedback.tsx",
  "routes/hot.tsx",
  "routes/more.tsx",
];
const pages = files.filter(({ name }) => !OLD.includes(name));
const read = (name: string) => files.find((file) => file.name === name)!.text;

/** Every line that says `what`, but in the files that are the one place for it. */
function saying(what: RegExp, but: string[] = [], kind = /./): string[] {
  return pages
    .filter(({ name }) => kind.test(name) && !but.includes(name))
    .flatMap(({ name, text }) => text.split("\n").flatMap((line, i) => (what.test(line) ? [`${name}:${i + 1} ${line.trim().slice(0, 140)}`] : [])));
}

test("the list of pages still written the old way names only pages there are", () => {
  assert.deepEqual(
    OLD.filter((name) => !files.some((file) => file.name === name)),
    [],
  );
});

test("the styles and the scripts say the same lengths and the same curve", () => {
  const styles = read("styles/motion.css");
  for (const [name, length] of Object.entries(TIME)) assert.match(styles, new RegExp(`--${name}: ${length}ms;`), name);
  assert.ok(read("styles/ios.css").includes(`--ease-ios: ${EASE};`));
});

test("no page has a curve or a length of its own", () => {
  // The line at the top while a page is awaited slows down as it goes: nothing else is waited for that way. The place the
  // reader was taken to stays pointed out for longer than a movement.
  const own = ["lib/motion.ts", "styles/motion.css", "styles/ios.css", "shell/Chrome.tsx", "lib/scroll.ts"];
  assert.deepEqual(saying(/cubic-bezier\(/, own), [], "use --ease-ios, or EASE from lib/motion.ts");
  assert.deepEqual(
    saying(/\bduration: ?\d|\bduration-(\d|\[\d)|\bdelay-(\d|\[\d)|\bease-(in|out|linear)\b/, own, /\.tsx?$/),
    [],
    "use TIME from lib/motion.ts, or duration-[var(--quick)]",
  );
  assert.deepEqual(saying(/\b(transition|animation)(-duration)?:.*[1-9]\d*m?s\b/, own), [], "use --quick, --leave, --move or --sheet");
});

/** What each opening tag in `text` says between its name and its end; a `>` inside braces is not its end. */
function tags(text: string, names: string): Array<[tag: string, said: string]> {
  return [...text.matchAll(new RegExp(`<(${names})\\b`, "g"))].map((found) => {
    let [depth, end] = [0, found.index];
    for (; end < text.length && !(text[end] === ">" && !depth); end++) depth += { "{": 1, "}": -1 }[text[end]!] ?? 0;
    return [found[1]!, text.slice(found.index, end)];
  });
}

test("what is pressed answers in the one way: a page does not say how its links and buttons change", () => {
  // `transition-colors` on one of them would take the answer to a press away with it (styles/motion.css, 1).
  const own = /\btransition(-\w+)?\b/;
  const example = "<button onClick={() => { a({ b: 1 }); }} className={`x transition-colors`}>";
  assert.ok(own.test(tags(example, "button")[0]![1]));
  const pressed = pages
    .filter(({ name }) => name.endsWith(".tsx"))
    .flatMap(({ name, text }) =>
      tags(text, "a|button|summary|label|Link|IntentLink")
        .filter(([, said]) => own.test(said))
        .map(([tag]) => `${name} <${tag}>`),
    );
  assert.deepEqual(pressed, [], "leave it to the base styles, or use `press`, `press-row`");
});

test("one way to go from page to page, and one to go to a place on it", () => {
  assert.deepEqual(
    saying(/import .*\b(Nav)?Link\b.* from "react-router"/, ["parts/link.tsx"]),
    [],
    "use Link from parts/link.tsx: it stays lit until its page is there",
  );
  assert.deepEqual(saying(/viewTransition/), [], "pages come in by lib/way.ts");
  assert.deepEqual(saying(/startViewTransition/, ["shell/ThemeToggle.tsx"]), []);
  assert.deepEqual(
    saying(/window\.scrollTo\(.*smooth|scrollIntoView\(.*smooth|\bscroll-behavior|\bscroll-smooth\b/, ["lib/scroll.ts"]),
    [],
    "use goTo from lib/scroll.ts",
  );
});

test("whoever asks for less motion gets none: every movement by script asks first", () => {
  // Each of these either asks still() itself or goes through a helper of lib/motion.ts that does.
  const unasked = pages.filter(({ text }) => /\.animate\(/.test(text) && !/\b(still|lessMotion)\(\)|\bopenTo\(/.test(text)).map(({ name }) => name);
  assert.deepEqual(unasked, []);
  const sideways = pages.filter(({ text }) => /"smooth"/.test(text) && !/\bstill\(\)/.test(text)).map(({ name }) => name);
  assert.deepEqual(sideways, []);
});
