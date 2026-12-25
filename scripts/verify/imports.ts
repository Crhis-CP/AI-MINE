// The modules a source file loads, read from its text. Biome keeps one form of quotes, so a pattern is enough: static
// imports and re-exports, `import(…)` (types too) and `require(…)`, without a `?raw`-style suffix. A comment
// inside the braces is stepped over, whatever it says.
const LOADS =
  /(?:^|[;}])[ \t]*(?:import|export)\b(?![ \t]*\()(?:(?:\/\/[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/|[^"'`;=/])*?\bfrom)?\s*"([^"\n]+)"|(?<![`.\w])(?:import|require)\(\s*(?:\/\*.*?\*\/\s*)?["`]([^"`$?\n]+)/gm;

export const importsOf = (text: string): string[] => [...new Set([...text.matchAll(LOADS)].map((m) => (m[1] ?? m[2])!.replace(/[?#].*$/, "")))];
