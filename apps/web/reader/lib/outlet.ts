// How a page names a source of news (TASK-1043).
import { shortSourceName } from "../../app/lib/format.ts";

/** An outlet's own name, without the section or the format after it ("矿业报 · 要闻", "矿业报（RSS）"). */
export const outletName = (name: string): string =>
  shortSourceName(name)
    .split(/ · |·|—|｜|\|/)[0]!
    .trim() || name;
