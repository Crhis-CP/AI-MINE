// The words of the saved articles and of the backup (TASK-0944). The English keeps the old phrase book's wording where
// the old page had the line (apps/web/app/i18n/phrases.ts), including the messages the browser-side store answers in Chinese.
import type { ImportReport } from "../../app/lib/backup.ts";
import type { Locale } from "../i18n/locale.ts";
import type { Period } from "./list.ts";

const ZH = {
  headline: "收藏的文章，都在这里",
  periods: { today: "今天", week: "本周", earlier: "更早" } satisfies Record<Period, string>,
  unread: "未读",
  remove: "取消收藏",
  restore: "重新收藏",
  loading: "正在读取收藏…",
  gone: "{count} 条收藏已经不公开了。",
  removeThem: "移除",
  removed: "已移除 {count} 条",
  unknown: "有 {count} 条收藏没读出来。",
  failed: "收藏的文章没读出来",
  failedText: "{count} 条都还在，稍后会再试。",
  where: "收藏存在哪里",
  onDevice: "存在这台设备上",
  moveHint: "换手机或电脑时，用备份把追踪、收藏和已读记录带过去。",
  backup: "备份",
  exportFile: "导出备份",
  importFile: "导入备份",
  exported: "已导出",
  imported: ({ starredAdded, readAdded, starredSkipped, readSkipped, readFailed, themeApplied, fontApplied }: ImportReport): string => {
    const added = [starredAdded && `追踪和收藏 ${starredAdded} 条`, readAdded && `已读记录 ${readAdded} 条`].filter(Boolean).join("、");
    return [
      added ? `新增${added}` : "文件里的这里都有了",
      starredSkipped + readSkipped > 0 && `有 ${starredSkipped + readSkipped} 条格式不对或超过上限，没有导入`,
      readFailed && "已读记录没能存下来，请检查浏览器存储",
      (themeApplied || fontApplied) && "外观也按文件里的设好了",
    ]
      .filter(Boolean)
      .join("；");
  },
  tooLarge: "文件过大，请选择本站导出的收藏文件。",
  exportFailed: "导出失败",
  importFailed: "导入失败",
  emptyTitle: "还没有收藏",
  emptyBody: "看到想留的，点一下旁边的书签。",
  toPicks: "去看精选",
};

export type SavedWords = typeof ZH;

const EN: SavedWords = {
  headline: "Your saved articles are here",
  periods: { today: "Today", week: "This week", earlier: "Earlier" },
  unread: "Unread",
  remove: "Remove from saved",
  restore: "Save again",
  loading: "Loading saved items…",
  gone: "{count} saved items are no longer public.",
  removeThem: "Remove",
  removed: "{count} removed",
  unknown: "{count} saved items couldn’t be loaded.",
  failed: "Your saved articles couldn’t be loaded",
  failedText: "All {count} are still here. We will try again shortly.",
  where: "Where saved items are kept",
  onDevice: "Kept on this device",
  moveHint: "A backup carries what you track, save and have read to another phone or computer.",
  backup: "Backup",
  exportFile: "Export a backup",
  importFile: "Import a backup",
  exported: "Exported",
  imported: ({ starredAdded, readAdded, starredSkipped, readSkipped, readFailed, themeApplied, fontApplied }) => {
    const added = [starredAdded && `${starredAdded} tracked or saved`, readAdded && `${readAdded} read records`].filter(Boolean).join(" and ");
    return [
      added ? `${added} added` : "Everything in the file is here already",
      starredSkipped + readSkipped > 0 && `${starredSkipped + readSkipped} invalid or over the limit, left out`,
      readFailed && "the read records couldn’t be kept; check the browser’s storage",
      (themeApplied || fontApplied) && "the appearance in the file was applied",
    ]
      .filter(Boolean)
      .join("; ");
  },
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
