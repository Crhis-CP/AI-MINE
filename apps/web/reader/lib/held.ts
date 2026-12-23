// Numbers stay on the line of what they count (TASK-1071): "第 2 次", "30 年", "10 万～50 万元", "2027年5月15日",
// "第90/2023号", "〔2026〕7号", "第四十二条" and "168-E/2026" do not break in between. The marks that hold them are for the
// page alone: what is copied, shared or named in a tab goes without them, and official words are never touched, so that
// a reader who copies them finds them in the original.
const TOGETHER: ReadonlyArray<[from: RegExp, to: string]> = [
  [/(第) (?=\d)|(\d) (?=\p{Script=Han})/gu, "$1$2\u00a0"],
  [/(?<=[\d\p{Script=Han}])～(?=\d)/gu, "\u2060～\u2060"],
  [/(\d)(?=[年月日号条款项])|([月第〕]|(?<=\d)年)(?=\d)|(\d-)(?=[A-Z]{1,3}\/\d)/gu, "$1$2$3\u2060"],
  [/(?<=第[一二三四五六七八九十百零]*)(?=[一二三四五六七八九十百零]*[条款项章编])/gu, "\u2060"],
];
export const hold = (text: string): string => TOGETHER.reduce((so, [from, to]) => so.replace(from, to), text);

/** What stands as the official page has it. */
const VERBATIM: ReadonlySet<string> = new Set(["quote", "original_title", "url"]);

/** What `schema` reads, held together. */
export const held = <T>(schema: { parse(value: unknown): T }) => ({
  parse: (value: unknown): T =>
    JSON.parse(JSON.stringify(schema.parse(value)), (key, inside: unknown) => (typeof inside === "string" && !VERBATIM.has(key) ? hold(inside) : inside)) as T,
});

/** The text as it was written. */
export const plain = (text: string): string => text.replaceAll("\u00a0", " ").replaceAll("\u2060", "");
