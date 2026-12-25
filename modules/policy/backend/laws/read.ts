/**
 * 法律法规按“规定变了什么”读的地方（TASK-1070）：数据库此刻能公开的文书，并上底账。
 * 哪些能公开、有没有新的一版，每次都重新问数据库：人工下架、暂停和原文更新立即算数；内容没变的不重读、不重算（TASK-1072）。
 * 数据库读不通就报错，不拿底账假装完整。
 */
import { LAW_REGISTER_PUBLIC } from "@amp/industry/laws";
import { Policy, type PolicyCard, PolicyReadingBlock } from "@amp/contracts/http/public";
import type { LawChangesQuery, LawDatesQuery, LawDocumentsQuery, LawProgressQuery, LawRuleSetQuery, LawRuleSetsQuery } from "@amp/contracts/http/laws";
import { beijingDate, beijingMidnight } from "@amp/contracts/time";
import { sql } from "@amp/backend/db";
import type { Finding, LlmsLines, SitemapEntry } from "@amp/backend/modules";
import { siteUrl } from "@amp/backend/publication/links";
import { relatedNewsForPolicy } from "@amp/backend/publication/news-links";
import { z } from "zod";
import {
  cardOf,
  currentSnapshot,
  type Edition,
  ensureDocument,
  gathered,
  policyDetail,
  PolicyReadError,
  policyThread,
  quoted,
  type View,
  withCards,
} from "../read.ts";
import { readerPolicy } from "../reader-copy.ts";
import { aroundOf, combine, lawAnswer, reconcile, type Laws, type Library, type Reconciled } from "./combine.ts";
import { type Particulars, particularsOf, policyBrief, policyEntry } from "./from-policy.ts";
import { registerBrief } from "./from-register.ts";
import { progressView } from "./progress.ts";
import { LAW_REGISTER, type Register } from "./register.ts";
import type { LawEntry } from "./shape.ts";
import { changesView, datesView, documentsView, ruleSetsView, ruleSetView } from "./views.ts";

/** 对读者公开的那份；Owner 点头以前是空的。 */
const PUBLIC_REGISTER: Register = LAW_REGISTER_PUBLIC ? LAW_REGISTER : { sets: [], documents: [], coverage: [] };
/** 测试和告警给定“现在”；测试还能给定底账。 */
export interface LawOptions {
  now?: Date;
  register?: Register;
}

/** 没有合格解读的，只取日子、改了谁和这些的引文。 */
const { shape } = Policy;
const BasicFacts = z.object({ dates: shape.dates, legal_state: shape.legal_state, relationships: shape.relationships, evidence: shape.evidence });
const Interpreted = Policy.transform(readerPolicy);
/** 每一份现在这一版的正文信息，跟着它的卡片记：换了一版，或者卡片改过，或者原文能不能引用变了，就重读；读不出来的是 null。 */
const details = new WeakMap<PolicyCard, { quotable: boolean; read: Particulars | null }>();
type DetailRow = { id: string; detail: unknown } & Record<keyof z.infer<typeof BasicFacts>, unknown>;
function detailOf(view: View, stored: DetailRow): Particulars | null {
  const { row, complete } = view,
    read = complete ? Interpreted.safeParse(stored.detail) : BasicFacts.safeParse(stored);
  if (read.success) return particularsOf({ interpretation_state: "basic_facts", ...read.data, evidence: quoted(read.data.evidence, view) });
  // 一份读不出来，只有它自己少了日子：几张单子不能因此都打不开。
  console.error(JSON.stringify({ level: "error", msg: "policy detail unreadable in the law lists", edition: row.id, error: read.error.message.slice(0, 300) }));
  return null;
}
async function readDetails(views: readonly View[]) {
  const missing = views.filter(({ card, quotable }) => details.get(card)?.quotable !== quotable);
  for (let i = 0; i < missing.length; i += 100) {
    const batch = missing.slice(i, i + 100);
    const complete = batch.filter((view) => view.complete).map((view) => view.row.id);
    const rows = await sql<DetailRow[]>`
      SELECT id,CASE WHEN id=ANY(${complete}::text[]) THEN complete_detail END AS detail,basic_detail->'dates' AS dates,
        basic_detail->'legal_state' AS legal_state,basic_detail->'relationships' AS relationships,basic_detail->'evidence' AS evidence
      FROM publication.policy_editions WHERE id=ANY(${batch.map((view) => view.row.id)}::text[])`;
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const view of batch) details.set(view.card, { quotable: view.quotable, read: detailOf(view, byId.get(view.row.id)!) });
  }
}

/** 人工下架的文书，各取最近一版的卡片。 */
const withdrawnCards = async () =>
  withCards(
    await sql<Pick<Edition, "id" | "policy_id" | "native_expression_id" | "source_language">[]>`
      SELECT DISTINCT ON (d.id) e.id,e.policy_id,e.native_expression_id,e.source_language
      FROM publication.policy_documents d JOIN publication.policy_editions e ON e.policy_id=d.id
      WHERE d.withdrawn AND coalesce(e.basic_card,e.complete_card) IS NOT NULL ORDER BY d.id,e.released_at DESC,e.id DESC`,
  );

/** 单子上的一行：同一张卡片、同一份正文信息、同一种语言、同一天，算出来一样。 */
const entries = new WeakMap<PolicyCard, { from: readonly unknown[]; entry: LawEntry }>();
function entryOf(card: PolicyCard, detail: Particulars | null, language: string, today: string): LawEntry {
  const from = [detail, language, today],
    known = entries.get(card);
  if (known?.from.every((one, i) => one === from[i])) return known.entry;
  const entry = policyEntry(card, detail, language, today);
  entries.set(card, { from, entry });
  return entry;
}

type Capture = { id: string; policy_id: string; released_at: Date; language: string; revision: string; key: string | null };
/** 一版官方原文的文字；排版和空白不算。没存正文的是空的。 */
async function originalText(edition: Capture): Promise<string> {
  const [row] = await sql<{ blocks: unknown[] | null }[]>`
    SELECT (SELECT r.value->'blocks' FROM jsonb_each(e.reading) r WHERE r.value->>'mode'='original' AND r.value->>'revision'=${edition.revision} LIMIT 1) AS blocks
    FROM publication.policy_editions e WHERE e.id=${edition.id}`;
  return (row?.blocks ?? []).map((block) => PolicyReadingBlock.parse(block).text.normalize("NFKC").replace(/\s+/g, "")).join("");
}
/** 两版原文的文字一不一样；一版的原文写下以后不再改，每份文书记着上一次比的那两版。 */
const compared = new Map<string, { pair: string; same: boolean }>();
async function sameText(before: Capture, latest: Capture): Promise<boolean> {
  const pair = `${before.id}|${latest.id}`,
    known = compared.get(latest.policy_id);
  if (known?.pair === pair) return known.same;
  const [then, now] = await Promise.all([originalText(before), originalText(latest)]);
  const same = then === now && then !== "";
  compared.set(latest.policy_id, { pair, same });
  return same;
}
/** 底账核对那天以后，官网又换过内容的：拿那天手里的一版和现在的比。 */
async function changedOriginals({ register, matches }: Reconciled): Promise<Set<string>> {
  const watched = register.documents.flatMap((document) => {
    const policy = matches.policies.get(document.id)?.[0];
    return policy ? [{ document, policy }] : [];
  });
  const changed = new Set<string>();
  if (!watched.length) return changed;
  const captures = await sql<Capture[]>`
    SELECT id,policy_id,released_at,source_language AS language,native_revision_id AS revision,original_content_key AS key FROM publication.policy_editions
    WHERE policy_id=ANY(${watched.map((row) => row.policy)}::text[]) ORDER BY policy_id,released_at,id`;
  const byPolicy = Map.groupBy(captures, (capture) => capture.policy_id);
  for (const { document, policy } of watched) {
    const all = byPolicy.get(policy) ?? [];
    const own = all.filter((capture) => capture.language.split("-")[0] === document.language.split("-")[0]);
    const list = own.length ? own : all;
    const checked = beijingMidnight(document.checked.on).getTime() + 86_400_000;
    const before = list.findLast((capture) => capture.released_at.getTime() < checked) ?? list[0];
    const latest = list.at(-1);
    if (!before || !latest || before.revision === latest.revision || (before.key && before.key === latest.key)) continue;
    if (!(await sameText(before, latest))) changed.add(document.id);
  }
  return changed;
}

/** 拿来算的东西一件没变，就用上一次算好的。 */
function keepLast<T>() {
  let last: { from: readonly unknown[]; value: T } | null = null;
  return (from: readonly unknown[], make: () => T): T => {
    if (last?.from.length !== from.length || last.from.some((one, i) => one !== from[i])) last = { from, value: make() };
    return last.value;
  };
}
const keepReconciled = keepLast<Reconciled>(),
  keepLaws = keepLast<Laws>();
async function readLaws(now: Date, register: Register): Promise<Laws> {
  const today = beijingDate(now);
  const [{ views }, gone] = await Promise.all([currentSnapshot(), withdrawnCards()]);
  await readDetails(views);
  const library: Library = {
    entries: views.map(({ card, row }) => entryOf(card, details.get(card)?.read ?? null, row.source_language, today)),
    withdrawn: gone.map((row) => entryOf(cardOf(row.basic_card ?? row.complete_card), null, row.source_language, today).listed),
  };
  const from = [register, today, ...library.entries, "withdrawn", ...library.withdrawn];
  const reconciled = keepReconciled(from, () => reconcile(register, library));
  const changed = await changedOriginals(reconciled);
  return keepLaws([...from, "changed", ...changed], () => combine(reconciled, library, changed, today));
}

/** 读者的请求：同时到的合着读一次（法规首页一次要三样）。 */
const publicLaws = gathered(() => readLaws(new Date(), PUBLIC_REGISTER));
const lawsFor = ({ now, register }: LawOptions) => (now || register ? readLaws(now ?? new Date(), register ?? PUBLIC_REGISTER) : publicLaws());

const reader =
  <Q, T extends object | null>(view: (laws: Laws, q: Q) => T) =>
  async (q: Q, options: LawOptions = {}) => {
    const now = options.now ?? new Date(),
      laws = await lawsFor(options);
    const body = view(laws, q);
    return body && lawAnswer(laws, now, body);
  };
export const lawChanges = reader((laws, q: z.infer<typeof LawChangesQuery>) => changesView(laws.reading, q));
export const lawDates = reader((laws, q: z.infer<typeof LawDatesQuery>) => datesView(laws.reading, q));
export const lawRuleSets = reader((laws, q: z.infer<typeof LawRuleSetsQuery>) => ruleSetsView(laws.reading, q));
/** 没有这套规定是 null。 */
export const lawRuleSet = reader((laws, { id, on }: z.infer<typeof LawRuleSetQuery> & { id: string }) => ruleSetView(laws.reading, id, on));
export const lawDocuments = reader((laws, q: z.infer<typeof LawDocumentsQuery>) => documentsView(laws.reading, q));
/** 追踪用：下架的和没有的列在 unavailable_ids。 */
export const lawProgress = reader((laws, { ids }: z.infer<typeof LawProgressQuery>) => progressView(laws, ids.split(",")));

/** 一份文件的要点。底账里的用它自己的编号，库里的编号也认；人工下架的报 410，没有的报 404。 */
export async function lawBrief(id: string, options: LawOptions = {}) {
  const now = options.now ?? new Date(),
    laws = await lawsFor(options);
  if (laws.withdrawn.has(id)) throw new PolicyReadError(410, "policy_withdrawn");
  const entry = laws.byId.get(id);
  if (!entry) {
    await ensureDocument(id);
    throw new PolicyReadError(404, "policy_not_found");
  }
  const { index, today } = laws.reading;
  const document = index.documents.get(entry.listed.id);
  return lawAnswer(
    laws,
    now,
    document
      ? { ...registerBrief(document, entry, index, today, aroundOf(laws, entry)), reports: await relatedNewsForPolicy(document.url) }
      : await libraryBrief(id, entry, laws),
  );
}
async function libraryBrief(id: string, entry: LawEntry, laws: Laws) {
  const policy = await policyDetail(id);
  const thread = policy.thread_id ? (await policyThread(policy.thread_id)).policies.map((card) => card.id) : [];
  return policyBrief(policy, entry, laws.reading.today, aroundOf(laws, entry, thread));
}

/** 要人来看的：官网换了内容的，有新文件动了它的，和认不准是哪一份的。 */
export async function lawFindings(at: number, register: Register = PUBLIC_REGISTER): Promise<Finding[]> {
  if (!register.documents.length) return [];
  const { changed, overtaken, unclear } = await readLaws(new Date(at), register);
  return [
    ...changed.map(
      (document): Finding => ({
        key: `laws-original-changed:${document.id}:${document.checked.on}`,
        level: "today",
        title: "有一份法规的官方原文换了内容",
        impact: `“${document.headline}”这一页已标明“有更新，正在核对”，其余照常显示。`,
        action: "请 Claude 对照新原文重新核对这一份（docs/runbooks/laws-register.md）。",
        detail: `${document.title}；上次核对 ${document.checked.on}；${document.url}`,
      }),
    ),
    ...overtaken.map(
      ({ document, by }): Finding => ({
        key: `laws-overtaken:${document.id}:${document.checked.on}`,
        level: "today",
        title: "有新文件动了底账里的一份法规",
        impact: `“${document.headline}”这一页已写明是哪份新文件，正在核对；里面的内容还是新文件之前的。`,
        action: "请 Claude 对照新文件的原文更新底账（docs/runbooks/laws-register.md）。",
        detail: `${document.title}；上次核对 ${document.checked.on}；新文件 ${by.map(({ ref, listed }) => `${ref.label} ${listed.url}`).join("、")}`,
      }),
    ),
    ...unclear.map(
      ({ document, policies }): Finding => ({
        key: `laws-unclear:${document}`,
        level: "today",
        title: "有一份法规在数据库里对出了好几份",
        impact: "同一份文件可能在“全部文件”里重复出现。",
        action: "请 Claude 核对是哪一份，把官方网址补进底账的 aliases。",
        detail: `底账 ${document}；数据库 ${policies.join("、")}`,
      }),
    ),
  ];
}

/** /llms.txt 里的几行；底账没公开时不写。 */
export const lawLlms = (register: Register = PUBLIC_REGISTER): LlmsLines =>
  register.documents.length
    ? {
        api: [
          `- [公开 API v3 · 法规新变化](${siteUrl("/api/v3/policies/changes")}): 最近最要紧的一件、最近 30 天和往前各月；每份写明哪一条原来怎样、现在怎样；jurisdiction=AR/CN`,
          `- [公开 API v3 · 接下来的日子](${siteUrl("/api/v3/policies/dates")}): 申请、缴费、达标和征求意见的截止日，各附官方原文引文`,
          `- [公开 API v3 · 现在的规定](${siteUrl("/api/v3/policies/rule-sets")}): 按一套套规定读；q= 搜一条规定，详情 /api/v3/policies/rule-sets/{id}?on=日期 看那一天怎么规定`,
          `- [公开 API v3 · 一份文件的要点](${siteUrl("/api/v3/policies/documents")}): 先在这张单子里找到编号，再读 /api/v3/policies/{id}/brief`,
        ],
      }
    : {};

/** 站点地图：两张单子、每套规定、底账里的每份文件；底账没公开时一条也没有。 */
export async function lawSitemap({ now = new Date(), register = PUBLIC_REGISTER }: LawOptions = {}): Promise<SitemapEntry[]> {
  if (!register.documents.length) return [];
  const { index } = (await readLaws(now, register)).reading;
  const checked = [...index.documents.values()].map((document) => ({ document, at: beijingMidnight(document.checked.on) }));
  const latest = (rows: typeof checked) => new Date(Math.max(...rows.map((row) => row.at.getTime())));
  return [
    { loc: "/policies/rules", lastmod: latest(checked), changefreq: "weekly", priority: 0.8 },
    { loc: "/policies/all", lastmod: latest(checked), changefreq: "daily", priority: 0.7 },
    ...[...index.sets.keys()].map((id) => ({
      loc: `/policies/rules/${id}`,
      lastmod: latest(checked.filter(({ document }) => index.setsOf.get(document.id)!.some((set) => set.id === id))),
      changefreq: "weekly",
      priority: 0.7,
    })),
    ...checked.map(({ document, at }) => ({ loc: `/policies/${document.id}`, lastmod: at, changefreq: "monthly", priority: 0.6 })),
  ];
}
