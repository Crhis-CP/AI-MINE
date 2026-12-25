// Reader preferences and saved references remain in this browser. Never retain article content.
import { useEffect, useSyncExternalStore } from "react";
import { beijingDate } from "@amp/contracts/time";

export const KEYS = {
  starred: "amp-starred-items",
  tracking: "amp-tracking-v1",
  read: "amp-read-items",
  recentSearches: "amp-recent-searches",
  theme: "amp-theme",
  font: "amp-font",
  readingFace: "amp-reading-face",
  changelogSeen: "amp-changelog-seen-version",
  feedbackDraft: "amp-feedback-draft-v1",
} as const;

export const STARRED_LIMIT = 500;
export const READ_LIMIT = 5000;
const POLICY_KEY = "amp-policy-saved-v1";
export const ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;

export interface LocalStarredItem {
  type: "item" | "policy" | "story";
  id: string;
  savedAt: string;
}
export type SaveResult = { ok: true; added: boolean } | { ok: false; message: string };
const STORAGE_ERROR = "浏览器暂时无法保存收藏。";

function storage(kind: "local" | "session"): Storage | null {
  try {
    const s = kind === "local" ? window.localStorage : window.sessionStorage;
    return s;
  } catch {
    return null;
  }
}

export function readRaw(key: string, kind: "local" | "session" = "local"): string | null {
  try {
    return storage(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeRaw(key: string, value: string | null, kind: "local" | "session" = "local"): boolean {
  try {
    const s = storage(kind);
    if (!s) return false;
    if (value === null) s.removeItem(key);
    else s.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

// --- change notification (same tab via events, other tabs via the storage event) ---
const listeners = new Map<string, Set<() => void>>();
let subscribers = 0;
function emit(key?: string) {
  for (const [subscribedKey, callbacks] of listeners) {
    if (key === undefined || key === subscribedKey) for (const callback of callbacks) callback();
  }
}
/** Forget what was read and read storage again: it was cleared, imported into, or changed while the page was away. */
export function readAfresh() {
  unsavedFont = undefined;
  unsavedReadingFace = undefined;
  unsavedChangelogSeen = undefined;
  cache.clear();
  emit();
}
function onStorage(event: StorageEvent) {
  if (event.storageArea && event.storageArea !== storage("local")) return;
  if (event.key === null) return readAfresh();
  if (event.key === KEYS.font) unsavedFont = undefined;
  if (event.key === KEYS.readingFace) unsavedReadingFace = undefined;
  if (event.key === KEYS.changelogSeen) unsavedChangelogSeen = undefined;
  // Clear the snapshot once, before notifying all cards. Each key is parsed at most once.
  invalidate(event.key);
}
// A page restored from the back-forward cache missed the storage events of the pages read in between (the article
// pages of the other reader build are whole documents, TASK-0904): read everything again, as after a cleared store.
function onPageShow(event: PageTransitionEvent) {
  if (event.persisted) readAfresh();
}
export function subscribeKey(key: string) {
  return (listener: () => void) => {
    let callbacks = listeners.get(key);
    if (!callbacks) listeners.set(key, (callbacks = new Set()));
    callbacks.add(listener);
    if (subscribers++ === 0) {
      window.addEventListener("storage", onStorage);
      window.addEventListener("pageshow", onPageShow);
    }
    return () => {
      callbacks.delete(listener);
      if (callbacks.size === 0) listeners.delete(key);
      if (--subscribers === 0) {
        window.removeEventListener("storage", onStorage);
        window.removeEventListener("pageshow", onPageShow);
      }
    };
  };
}
const subscribeStarred = subscribeKey(KEYS.starred);
const subscribeTheme = subscribeKey(KEYS.theme);
const subscribeFont = subscribeKey(KEYS.font);
const subscribeChangelog = subscribeKey(KEYS.changelogSeen);
const subscribeRead = subscribeKey(KEYS.read);
const subscribeRecentSearches = subscribeKey(KEYS.recentSearches);

// Snapshot cache so useSyncExternalStore gets stable references between changes.
const cache = new Map<string, unknown>();
export function cached<T>(key: string, compute: () => T): T {
  if (!cache.has(key)) cache.set(key, compute());
  return cache.get(key) as T;
}
export function invalidate(key: string) {
  if (key === KEYS.read) cache.delete(KEYS.read + ":set");
  cache.delete(key);
  emit(key);
}

// --- starred ---
export function normalizeStarred(value: unknown): LocalStarredItem | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || !ID_PATTERN.test(v.id)) return null;
  let savedAt = new Date().toISOString();
  if (typeof v.savedAt === "string") {
    try {
      beijingDate(v.savedAt);
      savedAt = v.savedAt;
    } catch {
      /* Keep the reference with a usable added time. */
    }
  }
  return { type: v.type === "policy" || v.type === "story" ? v.type : "item", id: v.id, savedAt };
}

export function unreadableList(key: string): boolean {
  const raw = readRaw(key);
  if (!raw) return false;
  try {
    return !Array.isArray(JSON.parse(raw));
  } catch {
    return true;
  }
}

export function getStarred(): LocalStarredItem[] {
  return cached(KEYS.starred, () => {
    if (unreadableList(KEYS.starred)) return [];
    const raw = readRaw(KEYS.starred);
    let refs: LocalStarredItem[] = [];
    try {
      const parsed: unknown = JSON.parse(raw ?? "[]");
      if (Array.isArray(parsed))
        refs = parsed.flatMap((v) => {
          const ref = normalizeStarred(v);
          return ref ? [ref] : [];
        });
    } catch {
      /* Corrupt entries cannot become content. */
    }
    // Migrate only this new site's former policy references, never the retired site's keys.
    try {
      const policies: unknown = JSON.parse(readRaw(POLICY_KEY) ?? "[]");
      if (Array.isArray(policies))
        for (const id of policies) {
          if (typeof id === "string" && ID_PATTERN.test(id)) refs.push({ type: "policy", id, savedAt: new Date().toISOString() });
        }
    } catch {
      /* Ignore corrupt legacy references. */
    }
    const seen = new Set<string>();
    refs = refs.filter((ref) => {
      const key = `${ref.type}:${ref.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    // Remove old title/summary copies. Existing references above the new limit remain removable.
    if ((raw || refs.length) && writeRaw(KEYS.starred, JSON.stringify(refs))) writeRaw(POLICY_KEY, null);
    return refs;
  });
}

export function isStarred(id: string, type: LocalStarredItem["type"] = "item"): boolean {
  return getStarred().some((ref) => ref.type === type && ref.id === id);
}

/** `savedAt`: when it had been saved before, for one that is put back; the list is newest first. */
export function toggleStar(item: { id: string; type?: LocalStarredItem["type"]; savedAt?: string }): SaveResult {
  if (!ID_PATTERN.test(item.id)) return { ok: false, message: "这条收藏的地址无效。" };
  if (unreadableList(KEYS.starred)) return { ok: false, message: "已有收藏数据无法读取，暂不覆盖。" };
  const list = getStarred(),
    type = item.type ?? "item";
  const exists = list.some((s) => s.id === item.id && s.type === type);
  if (!exists && list.length >= STARRED_LIMIT) return { ok: false, message: `最多收藏${STARRED_LIMIT}条，请先移除一些收藏。` };
  const next = exists
    ? list.filter((s) => s.id !== item.id || s.type !== type)
    : [{ type, id: item.id, savedAt: item.savedAt ?? new Date().toISOString() }, ...list].sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt));
  if (!writeRaw(KEYS.starred, JSON.stringify(next))) return { ok: false, message: STORAGE_ERROR };
  invalidate(KEYS.starred);
  return { ok: true, added: !exists };
}

export function removeStar(id: string, type: LocalStarredItem["type"] = "item"): SaveResult {
  if (unreadableList(KEYS.starred)) return { ok: false, message: "已有收藏数据无法读取，暂不覆盖。" };
  if (!writeRaw(KEYS.starred, JSON.stringify(getStarred().filter((s) => s.id !== id || s.type !== type)))) return { ok: false, message: STORAGE_ERROR };
  invalidate(KEYS.starred);
  return { ok: true, added: false };
}

// --- theme ---
export type ThemePreference = "light" | "dark" | null;

export function getThemePreference(): ThemePreference {
  const v = readRaw(KEYS.theme);
  if (v === "light" || v === "dark") return v;
  // Tolerate a JSON-quoted value written by other code paths.
  if (v === '"light"' || v === '"dark"') return JSON.parse(v);
  return null;
}

export function setThemePreference(pref: ThemePreference) {
  writeRaw(KEYS.theme, pref);
  invalidate(KEYS.theme);
}

export function resolvedTheme(pref: ThemePreference = getThemePreference()): "light" | "dark" {
  if (pref) return pref;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

export type FontPreference = "browser" | null;
let unsavedFont: FontPreference | undefined;
export function getFontPreference(): FontPreference {
  return unsavedFont !== undefined ? unsavedFont : readRaw(KEYS.font) === "browser" ? "browser" : null;
}
export function setFontPreference(pref: FontPreference): boolean {
  const saved = writeRaw(KEYS.font, pref);
  unsavedFont = saved ? undefined : pref;
  emit(KEYS.font);
  return saved;
}
export function useFontPreference(): FontPreference {
  return useSyncExternalStore(subscribeFont, getFontPreference, () => null);
}
/** Long reads in the system serif (宋体/明朝) instead of the sans; nothing is downloaded. */
export type ReadingFace = "serif" | null;
let unsavedReadingFace: ReadingFace | undefined;
const subscribeReadingFace = subscribeKey(KEYS.readingFace);
export function getReadingFace(): ReadingFace {
  return unsavedReadingFace !== undefined ? unsavedReadingFace : readRaw(KEYS.readingFace) === "serif" ? "serif" : null;
}
export function setReadingFace(face: ReadingFace): boolean {
  const saved = writeRaw(KEYS.readingFace, face);
  unsavedReadingFace = saved ? undefined : face;
  emit(KEYS.readingFace);
  return saved;
}
export function useReadingFace(): ReadingFace {
  return useSyncExternalStore(subscribeReadingFace, getReadingFace, () => null);
}
/** The page colour of each theme (styles/, --bg), for the browser's own bars. */
export const THEME_COLOR = { light: "#f4f1eb", dark: "#141310" } as const;
export function applyTheme(theme: "light" | "dark", followsSystem: boolean) {
  document.documentElement.setAttribute("data-theme", theme);
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))
    meta.content = followsSystem ? THEME_COLOR[meta.media.includes("dark") ? "dark" : "light"] : THEME_COLOR[theme];
}
export function useAppearanceSync() {
  const font = useFontPreference(),
    theme = useThemePreference();
  const face = useReadingFace();
  useEffect(() => {
    document.documentElement.setAttribute("data-font", font ?? getFontPreference() ?? "system");
  }, [font]);
  useEffect(() => {
    document.documentElement.setAttribute("data-reading", face ?? getReadingFace() ?? "sans");
  }, [face]);
  useEffect(() => {
    const current = theme ?? getThemePreference();
    applyTheme(resolvedTheme(current), current === null);
    if (current !== null) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const changed = () => applyTheme(media.matches ? "dark" : "light", true);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, [theme]);
}

/** Drawings update after the page has applied its actual theme or font. */
export function watchAppearance(onChange: (change: "theme" | "font") => void): () => void {
  const observer = new MutationObserver((records) => {
    for (const change of new Set(records.map((r) => (r.attributeName === "data-font" ? "font" : "theme")))) onChange(change);
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-font"] });
  return () => observer.disconnect();
}

/** Set local appearance before the first paint, including legacy quoted theme values. */
/**
 * Runs before the page's own code: sets font, reading face and theme from storage, and until a theme button has
 * mounted (`window.__ampThemeReady`) answers a tap on `[data-theme-toggle]` itself, so a tap while a heavy page is still
 * loading is not lost (TASK-0568 Q4: /daily on a phone). It stops the tap there, so React never replays it a second time.
 */
export const THEME_BOOT_SCRIPT = `(function(){var f='system',r='sans';try{f=localStorage.getItem('${KEYS.font}')==='browser'?'browser':'system';r=localStorage.getItem('${KEYS.readingFace}')==='serif'?'serif':'sans'}catch(e){}document.documentElement.setAttribute('data-font',f);document.documentElement.setAttribute('data-reading',r);try{var t=localStorage.getItem('${KEYS.theme}');if(t==='"light"'||t==='"dark"')t=JSON.parse(t);if(t==='light'||t==='dark'){document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.content=t==='dark'?'${THEME_COLOR.dark}':'${THEME_COLOR.light}'})}else{t=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}document.documentElement.setAttribute('data-theme',t)}catch(e){document.documentElement.setAttribute('data-theme','light')}document.addEventListener('click',function(e){if(window.__ampThemeReady)return;var b=e.target&&e.target.closest&&e.target.closest('[data-theme-toggle]');if(!b)return;e.stopPropagation();e.preventDefault();var d=document.documentElement,n=d.getAttribute('data-theme')==='dark'?'light':'dark';d.setAttribute('data-theme',n);try{localStorage.setItem('${KEYS.theme}',n)}catch(x){}document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.content=n==='dark'?'${THEME_COLOR.dark}':'${THEME_COLOR.light}'})},true)})();`;

const CHANGELOG_VERSION = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/;
let unsavedChangelogSeen: string | undefined;
export function getChangelogSeen(): string | null {
  const value = unsavedChangelogSeen ?? readRaw(KEYS.changelogSeen);
  return value && CHANGELOG_VERSION.test(value) ? value : null;
}
export function setChangelogSeen(version: string): void {
  if (!CHANGELOG_VERSION.test(version) || version <= (getChangelogSeen() ?? "")) return;
  unsavedChangelogSeen = writeRaw(KEYS.changelogSeen, version) ? undefined : version;
  emit(KEYS.changelogSeen);
}
export function useChangelogUnread(version: string | null | undefined): boolean {
  return useSyncExternalStore(
    subscribeChangelog,
    () => !!version && CHANGELOG_VERSION.test(version) && version > (getChangelogSeen() ?? ""),
    () => false,
  );
}

// --- React hooks ---
const EMPTY_STARRED: LocalStarredItem[] = [];

export function useStarred(): LocalStarredItem[] {
  return useSyncExternalStore(subscribeStarred, getStarred, () => EMPTY_STARRED);
}

export function useIsStarred(id: string, type: LocalStarredItem["type"] = "item"): boolean {
  return useSyncExternalStore(
    subscribeStarred,
    () => isStarred(id, type),
    () => false,
  );
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribeTheme, getThemePreference, () => null);
}

// Read marks retain IDs only, newest first. Removing a mark never affects public content.
export function getReadIds(): string[] {
  return cached(KEYS.read, () => {
    try {
      const value: unknown = JSON.parse(readRaw(KEYS.read) ?? "[]");
      return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string" && ID_PATTERN.test(id)))].slice(0, READ_LIMIT) : [];
    } catch {
      return [];
    }
  });
}
export function markRead(id: string): boolean {
  if (!ID_PATTERN.test(id) || unreadableList(KEYS.read)) return false;
  const ids = getReadIds();
  if (ids[0] === id) return true;
  if (!writeRaw(KEYS.read, JSON.stringify([id, ...ids.filter((v) => v !== id)].slice(0, READ_LIMIT)))) return false;
  invalidate(KEYS.read);
  return true;
}
const EMPTY_READ_SET: ReadonlySet<string> = new Set();
export function useReadSet(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribeRead,
    () => cached<Set<string>>(KEYS.read + ":set", () => new Set(getReadIds())),
    () => EMPTY_READ_SET,
  );
}
export function useIsRead(id: string): boolean {
  return useSyncExternalStore(
    subscribeRead,
    () => cached<Set<string>>(KEYS.read + ":set", () => new Set(getReadIds())).has(id),
    () => false,
  );
}

const EMPTY_SEARCHES: string[] = [];
export function getRecentSearches(): string[] {
  return cached(KEYS.recentSearches, () => {
    try {
      const values: unknown = JSON.parse(readRaw(KEYS.recentSearches) ?? "[]");
      if (!Array.isArray(values)) return [];
      const seen = new Set<string>();
      return values
        .flatMap((value) => {
          if (typeof value !== "string") return [];
          const query = value.trim().slice(0, 200),
            identity = query.toLowerCase();
          if (!query || seen.has(identity)) return [];
          seen.add(identity);
          return [query];
        })
        .slice(0, 10);
    } catch {
      return [];
    }
  });
}
export function addRecentSearch(value: string): boolean {
  const query = value.trim().slice(0, 200);
  if (!query) return false;
  const rest = getRecentSearches().filter((old) => old.toLowerCase() !== query.toLowerCase());
  if (!writeRaw(KEYS.recentSearches, JSON.stringify([query, ...rest].slice(0, 10)))) return false;
  invalidate(KEYS.recentSearches);
  return true;
}
export function clearRecentSearches(): boolean {
  if (!writeRaw(KEYS.recentSearches, null)) return false;
  invalidate(KEYS.recentSearches);
  return true;
}
export function useRecentSearches(): string[] {
  return useSyncExternalStore(subscribeRecentSearches, getRecentSearches, () => EMPTY_SEARCHES);
}
