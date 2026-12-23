// Replays the story key (TASK-1041) over a partition set of the private evaluation repository, so scripts/exam.ts can
// hold it against the judges' labels beside what production recorded. It reads the cards and the story ids production
// gave them, never a label; no database, no model, no network.
//   node scripts/story-key-replay.ts --eval <evaluation repository> --set <set>/<batch> --out <directory>
// Reads exams/<set>/<batch>/items.jsonl, recorded.story.jsonl and, when present, originals.jsonl (the source's own
// headline per card, which the twin key needs). Writes into <directory>, one {"item": …, "group": …} per card:
//   <batch>.twins.jsonl      production's stories with the certain pairs (twins) taken as one story each
//   <batch>.asked-yes.jsonl  production's stories with every pair taken as one story: what the key reaches when the
//                            judge says yes to every question. Its 并错 column counts the questions the judge must refuse.
//   <batch>.pairs.jsonl      the questions themselves, for reading; it quotes names from titles and stays private
// and prints the --candidate arguments for scripts/exam.ts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { buildIndex } from "../packages/backend/src/pipeline/entities/link.ts";
import { seedRows } from "../packages/backend/src/pipeline/entities/seed.ts";
import { converge, type KeyCard, type KeyKind, STORY_KEY_VERSION, type StoryPair, storyPairs } from "../packages/backend/src/pipeline/events/story-key.ts";

const Item = z.object({
  item: z.string().min(1),
  title: z.string(),
  guide: z.string().nullish(),
  publisher: z.string().nullish(),
  first_public_at: z.string().min(1),
});
const Recorded = z.object({ item: z.string().min(1), group: z.string().min(1).nullable() });
const Original = z.object({ item: z.string().min(1), original_title: z.string().nullable() });

function readLines<T>(file: string, schema: z.ZodType<T>): T[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line, i) => {
      const parsed = schema.safeParse(JSON.parse(line));
      if (!parsed.success) throw new Error(`${file}:${i + 1}: ${parsed.error.issues[0]?.message ?? "unexpected row"}`);
      return parsed.data;
    });
}

export interface Replay {
  version: string;
  cards: KeyCard[];
  pairs: StoryPair[];
  /** Pairs per kind of tie; a pair with several kinds counts under each. */
  byKind: Record<KeyKind, number>;
  /** The story of every card when only the certain pairs are one story, and when every pair is. */
  twins: Map<string, string>;
  askedYes: Map<string, string>;
}

/** The cards of one partition set as the key reads them. A card production left in no story stands alone. */
export function readCards(setDir: string): KeyCard[] {
  const story = new Map(readLines(path.join(setDir, "recorded.story.jsonl"), Recorded).map((row) => [row.item, row.group]));
  const originals = existsSync(path.join(setDir, "originals.jsonl"))
    ? new Map(readLines(path.join(setDir, "originals.jsonl"), Original).map((row) => [row.item, row.original_title]))
    : new Map<string, string | null>();
  return readLines(path.join(setDir, "items.jsonl"), Item).map((row) => {
    if (!story.has(row.item)) throw new Error(`${setDir}: recorded.story.jsonl has no row for ${row.item}`);
    const at = Date.parse(row.first_public_at);
    if (!Number.isFinite(at)) throw new Error(`${setDir}: ${row.item} has no first_public_at time`);
    return {
      id: row.item,
      story: story.get(row.item) ?? `alone:${row.item}`,
      title: row.title,
      summary: row.guide ?? "",
      originalTitle: originals.get(row.item) ?? null,
      source: row.publisher ?? null,
      at,
    };
  });
}

export function replay(cards: KeyCard[]): Replay {
  const seed = seedRows();
  const pairs = storyPairs(cards, buildIndex(seed.entities, seed.statements, seed.relations));
  const byKind: Record<KeyKind, number> = { twin: 0, name: 0, asset: 0, document: 0, amount: 0, wording: 0 };
  for (const pair of pairs) for (const kind of new Set(pair.ties.map((tie) => tie.kind))) byKind[kind]++;
  const groups = (taken: StoryPair[]) => {
    const ends = converge(taken, cards);
    return new Map(cards.map((card) => [card.id, ends.get(card.story) ?? card.story]));
  };
  return { version: STORY_KEY_VERSION, cards, pairs, byKind, twins: groups(pairs.filter((pair) => pair.certain)), askedYes: groups(pairs) };
}

function main() {
  const { values } = parseArgs({ options: { eval: { type: "string" }, set: { type: "string" }, out: { type: "string" } } });
  if (!values.eval || !values.set || !values.out)
    throw new Error("usage: node scripts/story-key-replay.ts --eval <evaluation repository> --set <set>/<batch> --out <directory>");
  const [set, batch, ...rest] = values.set.split("/");
  if (!set || !batch || rest.length) throw new Error(`--set takes <set>/<batch>, got ${values.set}`);
  const result = replay(readCards(path.join(values.eval, "exams", set, batch)));
  mkdirSync(values.out, { recursive: true });
  const write = (name: string, rows: unknown[]) => {
    const file = path.join(values.out!, `${batch}.${name}.jsonl`);
    writeFileSync(file, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`, { mode: 0o600 });
    return file;
  };
  // A card still alone is written without a group, as production's file does; a group that gathered cards keeps its id.
  const grouping = (groups: Map<string, string>) => {
    const size = new Map<string, number>();
    for (const group of groups.values()) size.set(group, (size.get(group) ?? 0) + 1);
    return result.cards.map((card) => ({
      item: card.id,
      group: size.get(groups.get(card.id)!) === 1 && card.story.startsWith("alone:") ? null : groups.get(card.id),
    }));
  };
  const twins = write("twins", grouping(result.twins));
  const askedYes = write("asked-yes", grouping(result.askedYes));
  write("pairs", result.pairs);
  const stories = new Set(result.cards.map((card) => card.story)).size;
  console.log(`${result.version}  ${values.set}: ${result.cards.length} cards in ${stories} stories`);
  console.log(`questions: ${result.pairs.length} pairs of stories, ${result.pairs.filter((pair) => pair.certain).length} certain (twins)`);
  console.log(`by kind: ${(Object.entries(result.byKind) as Array<[KeyKind, number]>).map(([kind, n]) => `${kind} ${n}`).join(", ")}`);
  console.log(`rows: ${new Set(result.twins.values()).size} with the twins as one, ${new Set(result.askedYes.values()).size} with every question answered yes`);
  console.log(`exam: --candidate ${values.set}:story-key-twins=${twins} --candidate ${values.set}:story-key-asked-yes=${askedYes}`);
}

if (import.meta.main) main();
