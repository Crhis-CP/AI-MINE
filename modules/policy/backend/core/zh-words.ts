/** Words that Chinese official documents are read by, as parts of patterns (TASK-1064). Pure. All of them are matched against folded lines. */
import { foldKeepingPositions } from "./written-dates.ts";

export const NUMERAL = "[0-9〇零一二两三四五六七八九十百]{1,4}",
  DATE = String.raw`(?:\d{4}|[〇零一二三四五六七八九]{4})\s*年\s*${NUMERAL}\s*月\s*${NUMERAL}\s*日`,
  /** Printed with blanks between the signs at the foot of many a text: “起 施 行”. */
  ACT = String.raw`(?:[施执试实]\s*行|实\s*施|生\s*效)`,
  ISSUED = "(?:公布|发布|印发|下发|颁布|颁发|签发|签署|刊登|公告|印制)";
/** What a document calls itself: 本办法, 本通知, 本实施细则, 本政策措施. */
export const ITSELF =
  "本(?:实施|管理|暂行|试行|工作|行动|技术|指导|政策|监督|评价|专项|补充|规范性|若干|具体){0,3}(?:法|条例|规定|办法|细则|规则|标准|规范|通知|意见|决定|公告|通告|文件|方案|指南|指引|制度|准则|目录|措施|规程|解释|要求|基准|清单|章程|规划|计划|令|函|批复|文|纲要|政策|预案|程序|导则|公报)";
/** The last word of a document's name. */
export const DOCUMENT_NOUN =
  "(?:法典?|条例|规定|办法|细则|规则|标准|规范|通知|意见|决定|公告|通告|文件|方案|指南|指引|制度|准则|目录|名录|措施|规程|解释|要求|基准|清单|章程|规划|计划|令|函|批复|纲要|政策|预案|程序|导则|公报|协定|要点|说明|条件|文本|范本|格式|手册|大纲|定额|指标|守则|须知)";
/** The width of a character says nothing here; the lines stay, for most of them end a sentence. */
export const foldLine = (line: string) => foldKeepingPositions(line, "NFKD");
