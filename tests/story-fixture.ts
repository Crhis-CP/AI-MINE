// Synthetic news: published reports with an analysis, facts and stories written directly, and grouping decisions as
// the engine stores them. No model and no network.
import { randomUUID } from "node:crypto";
import { sql } from "@amp/backend/db";
import { upsertMaterial } from "@amp/backend/content/materials";
import { publishArticle } from "@amp/backend/publication/publish";
import { completeMaterialGrouping } from "../packages/backend/src/content/grouping.ts";
import { tag } from "./setup.ts";
import { grantDateFixture } from "./source-date-fixture.ts";

/** Text no other report shares: random CJK characters share next to no bigram (tests/events.test.ts), so the reports of
 *  one test are never candidates of another's. */
export const unique = (length = 16) => Array.from({ length }, () => String.fromCharCode(0x4e00 + Math.floor(Math.random() * (0x9fa5 - 0x4e00 + 1)))).join("");
export const body = () => unique(900);
export async function storySource(): Promise<string> {
  const id = `story-${tag()}`;
  await sql`INSERT INTO sources(id,name,kind,tier,site_fulltext,participation_mode) VALUES(${id},'Synthetic source','rss','T1',true,'editorial')`;
  await grantDateFixture(id, [`https://example.com/${id}`]);
  return id;
}

export interface ReportInput {
  source: string;
  titleZh: string;
  summaryZh?: string;
  body: string;
  publishedAt: Date;
  discoveredAt?: Date;
  url?: string;
  scope?: "single" | "composite" | "unknown";
  occurredAt?: string | null;
  /** Leave grouping unconfirmed (the report is then no evidence for others). */
  unconfirmed?: boolean;
}
export async function report(i: ReportInput): Promise<string> {
  const { articleId } = await upsertMaterial({
    sourceId: i.source,
    url: i.url ?? `https://example.com/${i.source}/${tag()}`,
    title: i.titleZh,
    bodyText: i.body,
    bodyHtml: `<p>${i.body}</p>`,
    via: "fetch",
    language: "zh",
    publishedAt: i.publishedAt,
    discoveredAt: i.discoveredAt ?? i.publishedAt,
  });
  await sql`INSERT INTO analyses(article_id,input_revision,origin,model,prompt_version,relevance,title_zh,summary_zh,selected,output)
    VALUES(${articleId},1,'rule','synthetic','synthetic','pass',${i.titleZh},${i.summaryZh ?? `${i.titleZh}。${unique(6)}`},false,
      ${sql.json({ scope: i.scope ?? "single", fact: { title: i.titleZh, occurredAt: i.occurredAt ?? null } })})`;
  if (!i.unconfirmed) await completeMaterialGrouping(articleId, 1, { addsValue: true, reason: "合成已完成归组" }, null);
  await publishArticle(articleId);
  return articleId;
}

/** A story with one fact holding these reports, as the live engine leaves it; publications follow. */
export async function fact(title: string, members: string[], at = new Date()): Promise<{ factId: number; storyId: number }> {
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title,first_report_at,latest_at)
    VALUES(${randomUUID()},${title},${at},${at}) RETURNING id`;
  const [row] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES(${`f-${tag()}`},${story!.id},${title}) RETURNING id`;
  for (const id of members) await join(row!.id, id);
  return { factId: row!.id, storyId: story!.id };
}
export async function join(factId: number, articleId: string) {
  await sql`INSERT INTO fact_articles(fact_id,article_id,role,input_revision) VALUES(${factId},${articleId},'report',1)`;
  await publishArticle(articleId);
}

/** The live engine's decision row (events/group.ts recordDecision). */
export async function liveDecision(
  articleId: string,
  verdict: string,
  target: { factId: number; storyId: number } | null,
  at = new Date(),
  receiptId: number | null = null,
) {
  await sql`INSERT INTO grouping_decisions(article_id,fact_id,story_id,verdict,candidates,receipt_id,input_revision,created_at)
    VALUES(${articleId},${target?.factId ?? null},${target?.storyId ?? null},${verdict},${sql.json([] as never)},${receiptId},1,${at})`;
}
