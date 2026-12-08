// The saved page's own words (TASK-0944). The English keeps the old phrase book's wording where the old page had the
// line (apps/web/app/i18n/phrases.ts), including the messages the browser-side store answers in Chinese.
import { SITE } from "@amp/industry/site";
import type { Locale } from "../i18n/locale.ts";
import type { Kind, Period } from "./list.ts";

const ZH = {
  title: "收藏",
  metaTitle: "我的收藏",
  description: `保存在这台设备上的 ${SITE.name} 收藏。`,
  kindLabel: "类型",
  all: "全部 {count}",
  kinds: { item: "资讯 {count}", story: "事件 {count}", policy: "法规 {count}" } satisfies Record<Kind, string>,
  periods: { today: "今天", week: "本周", earlier: "更早" } satisfies Record<Period, string>,
  tags: { item: "", story: "事件", policy: "法规" } satisfies Record<Kind, string>,
  storyMeta: "{sources} 家来源 · {reports} 篇报道",
  merged: "已并入这个事件",
  unread: "未读",
  remove: "取消收藏",
  restore: "重新收藏",
  loading: "正在读取收藏…",
  stale: "部分收藏暂时无法更新，保留上次成功读取的内容。",
  retry: "重试",
  gone: "{count} 条收藏当前不可查看。",
  unknown: "{count} 条收藏暂时读不到。",
  removeThem: "移除它们",
  where: "收藏存在哪里",
  onDevice: "存在这台设备上",
  moveHint: "换手机或电脑时，用备份把收藏和已读记录带过去。",
  backup: "备份与迁移",
  exportFile: "导出备份文件",
  importFile: "从备份文件导入",
  importLabel: "导入收藏文件",
  imported: "新增收藏 {starredAdded} 条、已读记录 {readAdded} 条",
  importSkipped: "；格式无效或超过上限，跳过 {skipped} 条",
  importAppearance: "；已沿用文件中的外观设置",
  stop: "。",
  readsNotSaved: "收藏已导入，但已读记录未能保存，请检查浏览器存储。",
  tooLarge: "文件过大，请选择本站导出的收藏文件。",
  exportFailed: "导出失败",
  importFailed: "导入失败",
  emptyTitle: "还没有收藏",
  emptyBody: "看到想留的，点一下旁边的书签。",
  toPicks: "去看精选",
};

export type SavedWords = typeof ZH;

const EN: SavedWords = {
  title: "Saved",
  metaTitle: "Saved",
  description: "What you saved from AI-MINE, kept on this device.",
  kindLabel: "Kind",
  all: "All {count}",
  kinds: { item: "News {count}", story: "Events {count}", policy: "Regulations {count}" },
  periods: { today: "Today", week: "This week", earlier: "Earlier" },
  tags: { item: "", story: "Event", policy: "Regulation" },
  storyMeta: "{sources} sources · {reports} reports",
  merged: "Merged into this event",
  unread: "Unread",
  remove: "Remove from saved",
  restore: "Save again",
  loading: "Loading saved items…",
  stale: "Some saved items can't be updated right now; the last successful read is kept.",
  retry: "Retry",
  gone: "{count} saved items are not available now.",
  unknown: "{count} saved items can't be read right now.",
  removeThem: "Remove them",
  where: "Where saved items are kept",
  onDevice: "Kept on this device",
  moveHint: "Moving to another phone or computer? A backup carries your saved items and read records across.",
  backup: "Back up & move",
  exportFile: "Export a backup file",
  importFile: "Import from a backup file",
  importLabel: "Import a saved-items file",
  imported: "{starredAdded} saved items and {readAdded} read records added",
  importSkipped: "; {skipped} invalid or over-limit entries skipped",
  importAppearance: "; the appearance setting in the file was applied",
  stop: ".",
  readsNotSaved: "Saved items were imported, but read records couldn't be saved; check the browser's storage.",
  tooLarge: "The file is too large; choose a saved-items file exported from this site.",
  exportFailed: "Export failed",
  importFailed: "Import failed",
  emptyTitle: "Nothing saved yet",
  emptyBody: "See something worth keeping? Press the bookmark beside it.",
  toPicks: "See the picks",
};

export function savedWords(locale: Locale): SavedWords {
  return locale === "en" ? EN : ZH;
}

/** What the browser-side store (app/lib/local-state.ts) says when it refuses, in English. */
const STORE_EN: Record<string, string> = {
  "浏览器暂时无法保存收藏。": "The browser can't save this right now.",
  "这条收藏的地址无效。": "This saved item's address is invalid.",
  "已有收藏数据无法读取，暂不覆盖。": "The saved list can't be read, so it is not overwritten.",
  "最多收藏500条，请先移除一些收藏。": "You can save up to 500 items; remove some first.",
  "已有收藏数据无法读取，暂不能导出。": "The saved list can't be read, so it can't be exported now.",
  "文件过大，请选择本站导出的收藏文件。": "The file is too large; choose a saved-items file exported from this site.",
  "文件格式不受支持，请选择本站导出的收藏文件。": "This file format isn't supported; choose a saved-items file exported from this site.",
  "已有收藏数据无法读取，为避免覆盖，这次没有导入。": "The saved list can't be read; nothing was imported, so nothing is overwritten.",
  "浏览器存储已满或不可用，这次没有导入任何内容。": "The browser's storage is full or unavailable; nothing was imported.",
};

/** A store message in the page's language; one without an English line is shown as it is. */
export function storeMessage(message: string, locale: Locale): string {
  return locale === "en" ? (STORE_EN[message] ?? message) : message;
}
