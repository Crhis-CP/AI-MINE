// The words around the terms and the privacy notice. The two documents are Chinese and stand as they are written.
import type { Locale } from "../i18n/locale.ts";

const ZH = {
  contents: "目录",
  version: "版本 {version} · {date} 修订",
  original: "",
  terms: { title: "使用规则", description: "本站网站、RSS、公开 API 与 MCP 的使用规则。" },
  privacy: { title: "隐私说明", description: "本站如何处理浏览器本地数据、反馈资料、访问统计与访问日志。", sent: [] as string[] },
  agentPage: "Agent 接入页",
  feedbackPage: "反馈页",
};

export type CopyWords = typeof ZH;

const EN: CopyWords = {
  contents: "Contents",
  version: "Version {version} · revised {date}",
  original: "This document is in Chinese; the English interface does not provide a translation.",
  terms: { title: "Terms of use", description: "Rules for using the AI-MINE website, RSS feeds, public API and MCP." },
  privacy: {
    title: "Privacy notice",
    description: "How AI-MINE handles data kept in your browser, feedback you send, visit statistics and access logs.",
    // What a reader's browser sends by itself is also said in English (DEC-78, TASK-0571, TASK-1043).
    sent: [
      "Tracking: while you track events or laws, opening other pages of this site also sends their ids, at most once every ten minutes, to show how many of them have changed. This site keeps no record of who tracks what.",
      "Visit statistics: this site counts its own visits, with no cookies and no third-party analytics. Your network address and browser details are turned into an anonymous hash for the day (daily visitors) and for the month (monthly visitors); the salt changes every day and every month and is destroyed, and the original address is never stored. Only daily and monthly totals are kept.",
    ],
  },
  agentPage: "For agents page",
  feedbackPage: "Feedback page",
};

export function copyWords(locale: Locale): CopyWords {
  return locale === "en" ? EN : ZH;
}
