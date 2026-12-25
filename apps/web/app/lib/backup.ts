// The backup of what this browser keeps for its reader (DEC-70): saved references, read marks, the place in each tracked
// event or law (TASK-1043) and the appearance, out as one file and back in on another device. References only: a title or any
// other content neither leaves with it nor comes back. The privacy statement says what the file holds.
import {
  getFontPreference,
  getReadIds,
  getStarred,
  getThemePreference,
  ID_PATTERN,
  KEYS,
  type LocalStarredItem,
  normalizeStarred,
  READ_LIMIT,
  readAfresh,
  STARRED_LIMIT,
  unreadableList,
  writeRaw,
} from "./local-state.ts";
import { changeTracking, getTracking, type Mark, readMarks, tracksOf } from "./tracking.ts";

export const IMPORT_MAX_CHARS = 2_000_000;

export interface ExportBundle {
  version: 1;
  starred: LocalStarredItem[];
  read: string[];
  theme: "light" | "dark" | "auto";
  font?: "system" | "browser";
  /** How far the reader got in each event or law they track, by its saved id. Files from before places were kept have none. */
  tracking?: Record<string, Pick<Mark, "at" | "step">>;
}
export function exportBundle(): ExportBundle {
  if (unreadableList(KEYS.starred)) throw new Error("已有收藏数据无法读取，暂不能导出。");
  const starred = getStarred(),
    { marks } = getTracking();
  const tracking = Object.fromEntries(
    tracksOf(starred).flatMap(({ id }) => {
      const mark = marks[id];
      if (!mark) return [];
      return [[id, { at: mark.at, ...(mark.step && { step: mark.step }) }]];
    }),
  );
  return {
    version: 1,
    starred,
    read: getReadIds(),
    theme: getThemePreference() ?? "auto",
    font: getFontPreference() ?? "system",
    ...(Object.keys(tracking).length > 0 && { tracking }),
  };
}
export interface ImportReport {
  starredAdded: number;
  starredSkipped: number;
  readAdded: number;
  readSkipped: number;
  readFailed: boolean;
  themeApplied: boolean;
  fontApplied: boolean;
}
/** Merge references only; existing choices and unavailable content cannot be restored by imported copy. */
export function importBundle(text: string): ImportReport {
  if (text.length > IMPORT_MAX_CHARS) throw new Error("文件过大，请选择本站导出的收藏文件。");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("文件格式不受支持，请选择本站导出的收藏文件。");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("文件格式不受支持，请选择本站导出的收藏文件。");
  const data = value as Record<string, unknown>;
  if (data.version !== 1 || !Array.isArray(data.starred) || !Array.isArray(data.read)) throw new Error("文件格式不受支持，请选择本站导出的收藏文件。");
  if (unreadableList(KEYS.starred)) throw new Error("已有收藏数据无法读取，为避免覆盖，这次没有导入。");
  const current = getStarred();
  const seen = new Set(current.map((ref) => `${ref.type}:${ref.id}`));
  const additions: LocalStarredItem[] = [];
  let starredSkipped = 0;
  for (const entry of data.starred) {
    const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
    const ref = normalizeStarred(record);
    if (
      !ref ||
      !record ||
      (record.type !== undefined && !["item", "policy", "story"].includes(String(record.type))) ||
      typeof record.savedAt !== "string" ||
      !Number.isFinite(Date.parse(record.savedAt))
    ) {
      starredSkipped++;
      continue;
    }
    const key = `${ref.type}:${ref.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (current.length + additions.length >= STARRED_LIMIT) {
      starredSkipped++;
      continue;
    }
    additions.push(ref);
  }
  const merged = [...current, ...additions].sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt));
  if (!writeRaw(KEYS.starred, JSON.stringify(merged))) throw new Error("浏览器存储已满或不可用，这次没有导入任何内容。");
  const reads = getReadIds(),
    readSeen = new Set(reads),
    readAdditions: string[] = [];
  let readSkipped = 0;
  for (const id of data.read) {
    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
      readSkipped++;
      continue;
    }
    if (readSeen.has(id)) continue;
    readSeen.add(id);
    if (reads.length + readAdditions.length >= READ_LIMIT) {
      readSkipped++;
      continue;
    }
    readAdditions.push(id);
  }
  const readFailed = unreadableList(KEYS.read) || !writeRaw(KEYS.read, JSON.stringify([...reads, ...readAdditions]));
  const themeApplied = !getThemePreference() && (data.theme === "light" || data.theme === "dark") && writeRaw(KEYS.theme, data.theme);
  const fontApplied = !getFontPreference() && data.font === "browser" && writeRaw(KEYS.font, "browser");
  readAfresh();
  // For what is tracked on both devices, the one that was looked at last knows better. All are asked about again.
  const places = readMarks(data.tracking);
  const tracked = tracksOf(merged).filter((ref) => places[ref.id]);
  if (tracked.length || tracksOf(additions).length)
    changeTracking((now) => {
      const marks = { ...now.marks };
      for (const { id } of tracked) if (!marks[id] || Date.parse(marks[id].at) < Date.parse(places[id]!.at)) marks[id] = places[id]!;
      // The number of changes stands until they have been asked about.
      return { ...now, marks, check: now.check && { ...now.check, at: new Date(0).toISOString() } };
    });
  return {
    fontApplied,
    starredAdded: additions.length,
    starredSkipped,
    readAdded: readFailed ? 0 : readAdditions.length,
    readSkipped,
    readFailed,
    themeApplied,
  };
}
