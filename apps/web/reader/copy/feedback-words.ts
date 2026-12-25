import { FEEDBACK_LIMITS } from "@amp/contracts/feedback-limits";
import { SITE } from "@amp/industry/site";
import type { Locale } from "../i18n/locale.ts";

const { minText, maxText, maxEmail } = FEEDBACK_LIMITS;
const MEGABYTES = FEEDBACK_LIMITS.screenshotBytes / 1024 / 1024;

const ZH = {
  title: "反馈",
  description: `告诉 ${SITE.name} 哪里可以做得更好：内容、功能、接入或来源方的更正与下架请求。`,
  heading: "说说你的想法",
  lead: "发现 bug、想要的功能、看不顺眼的地方，都可以告诉我，我都会看到。",
  content: "想说点什么？",
  example: "例如：我在搜索“紫金矿业”时遇到……我原本想……",
  least: `至少填写${minText}字`,
  missing: "，还差 {count} 字可发送",
  email: "邮箱",
  optional: "（选填）",
  emailHint: "方便接收回复的邮箱",
  picture: "截图",
  addPicture: "添加一张问题截图",
  pictureHint: `粘贴或拖到这里也可以 · 请先遮盖敏感信息；PNG、JPEG、WebP 或 GIF，原图不超过 ${MEGABYTES} MB`,
  preview: "截图预览",
  removePicture: "移除截图",
  wrongPicture: "截图需要是 PNG、JPEG、WebP 或 GIF。",
  largePicture: `截图原图不超过 ${MEGABYTES} MB。`,
  wrongLength: `反馈内容需要 ${minText}–${maxText} 字。`,
  wrongEmail: `请填写有效邮箱（最多${maxEmail}字符），或留空。`,
  offline: "断网了，还没发出去。写的内容都在，连上网再发一次。",
  unsure: "暂时无法确认是否提交成功，请保留当前内容，稍后重试。",
  refused: "提交失败，请稍后再试。",
  tooMany: "发得有些频繁，请过一小时再发，写的内容都在。",
  kept: "反馈正文、选填联系方式、页面信息和截图将保存在本站，并转发至私有飞书群“AI矿策－读者反馈”供授权人员处理。请勿提交无关敏感信息，详情见",
  privacy: "隐私说明",
  keptEnd: "。",
  send: "发送反馈",
  scripts: "发送反馈需要浏览器允许运行脚本。",
  tips: "写清楚这几点，处理更快",
  tip: ["出问题的页面或文章链接", "你看到了什么，原本想做什么", "有截图更好，记得先遮盖敏感信息"],
  owners: "来源方",
  ownersText: "如果你是来源方，希望更正、下架或调整展示方式，写明对应的文章链接和你的诉求即可。",
  received: "收到了，谢谢你",
  number: "反馈编号 {id}，需要回复时我们会引用这个编号。",
  another: "再写一条",
  picks: "回到精选",
};

export type FeedbackWords = typeof ZH;

const EN: FeedbackWords = {
  title: "Feedback",
  description: "Tell AI-MINE what could be better: content, features, integrations, or a correction or takedown request from a source.",
  heading: "Tell us what you think",
  lead: "Bugs, features you want, anything that bothers you: tell me, and I will read it.",
  content: "What would you like to say?",
  example: "For example: when I searched for “Zijin Mining”, I…; I expected…",
  least: `Write at least ${minText} characters`,
  missing: ", {count} more to send",
  email: "Email",
  optional: " (optional)",
  emailHint: "An email for replies",
  picture: "Screenshot",
  addPicture: "Add a screenshot of the problem",
  pictureHint: `You can also paste or drop it here · cover sensitive details first; PNG, JPEG, WebP or GIF, original up to ${MEGABYTES} MB`,
  preview: "Screenshot preview",
  removePicture: "Remove screenshot",
  wrongPicture: "Screenshots must be PNG, JPEG, WebP or GIF.",
  largePicture: `The original screenshot must be ${MEGABYTES} MB or smaller.`,
  wrongLength: `Feedback must be ${minText}–${maxText} characters.`,
  wrongEmail: `Enter a valid email (up to ${maxEmail} characters), or leave it empty.`,
  offline: "You are offline and it was not sent. What you wrote is still here; send it again once you are connected.",
  unsure: "Can't confirm whether it was sent; keep this text and retry later.",
  refused: "Sending failed; please try again later.",
  tooMany: "Too many messages in a short time. Try again in an hour; what you wrote stays here.",
  kept: "Your feedback, optional contact details, page information and screenshot are stored on this site and forwarded to the private Feishu group “AI矿策 – Reader feedback” for authorised staff. Do not send unrelated sensitive information; details in the ",
  privacy: "Privacy notice",
  keptEnd: ".",
  send: "Send feedback",
  scripts: "Sending feedback needs scripts to be allowed in your browser.",
  tips: "Include these and we can act faster",
  tip: ["The link to the page or article with the problem", "What you saw, and what you meant to do", "A screenshot helps; cover sensitive details first"],
  owners: "Source owners",
  ownersText: "If you own a source and want a correction, a takedown or a change in how it is shown, give the article link and your request.",
  received: "Received, thank you",
  number: "Feedback number {id}; we will quote it if we reply.",
  another: "Write another",
  picks: "Back to picks",
};

export function feedbackWords(locale: Locale): FeedbackWords {
  return locale === "en" ? EN : ZH;
}
