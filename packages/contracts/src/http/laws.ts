/**
 * 法律法规按“规定变了什么”读的公开接口（TASK-1070）：新变化、接下来的日子、现在的规定、全部文件、一份文件的要点。
 * 中文内容；引文是官方原文的语言。`basis` 说明每一份的来历，自动解读和逐条对过原文的不混在一起。
 */
import { z } from "zod";
import { PolicyTheme } from "./policy.ts";

const text = z.string().min(1);
const id = text.max(80).regex(/^[A-Za-z0-9_-]+$/);
const url = z.url({ protocol: /^https?$/ });
const day = z.iso.date();
const month = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/);
const count = z.int().nonnegative();
const envelope = {
  content_version: text,
  generated_at: z.iso.datetime({ offset: true }),
  as_of: day.describe("“今天”（北京时间）；状态和还剩几天都按这一天算"),
};

export const LawStatus = z
  .enum(["consultation", "consultation_closed", "draft", "final_published", "not_in_force", "in_force", "one_project", "expired", "repealed", "unknown"])
  .describe("正在征求意见；意见已截止、等发布；还是草案、没写意见提到哪天；草案的正式文本已经公布；还没生效；现在有效；只管一个项目；到期；已废止；没核实");
export const LawBasis = z.enum(["register", "automatic", "basic"]).describe("register 逐条对过官方原文；automatic 合格的自动解读；basic 只有基本信息");
export const LawDateKind = z.enum(["comment", "apply", "comply", "file", "pay", "invest", "effective", "expires", "other"]);
export const LawPlace = z.strictObject({
  code: text,
  label: text,
  label_en: text,
  parent: z.strictObject({ code: text, label: text, label_en: text }).nullable(),
});
export const LawSetRef = z.strictObject({ id, name: text, name_en: text });
const original_changed = z.boolean().describe("逐条对过之后，官方原文换过内容，或者有新文件改了它、废止了它；正在重新核对");
/** 点得开的一份文件；`label` 是读者认得的叫法，如“总统令 1366/2026”。 */
export const LawDocumentRef = z.strictObject({ id, label: text, headline: text, published: day.nullable(), original_changed });

const quoted = {
  clause: z.string().nullable(),
  quote: z.string().nullable(),
  quote_language: text,
  quote_from: z.strictObject({ title: text, url: url.nullable() }).nullable().describe("引文出自附件时写明是哪个附件；null 是正文"),
};
const change = z.enum(["new", "changed", "removed", "restated"]).describe("以前没有；改了；取消；重写一遍、内容没变");
const before = {
  before: z.string().nullable(),
  before_state: z.enum(["earlier", "none", "same", "unknown"]).describe("earlier 有旧条文；none 以前没有这条；same 没变；unknown 旧条文没取到"),
};
/** 列表里展开看的一行。 */
export const LawChangeRow = z.strictObject({ item: text, change, ...before, now: z.string().nullable(), from: day.nullable() });
export const LawProject = z.strictObject({
  name: text,
  place: LawPlace,
  company: z.string().nullable(),
  minerals: z.array(text),
  amount_usd: z.number().positive().nullable(),
  investment: z.string().nullable().describe("自动解读的才有：文件自己写的投资额，带币种，原样照写"),
  joined: day.nullable(),
  invest_by: day.nullable(),
});
const card = {
  id,
  headline: text.describe("一句话结论；只有基本信息的是标题"),
  summary: z.string().nullable(),
  title: text,
  original_title: z.string().nullable(),
  language: text.describe("官方原文的语言"),
  place: LawPlace,
  instrument: z.string().nullable(),
  number: z.string().nullable(),
  label: text,
  authority: text,
  status: LawStatus,
  basis: LawBasis,
  importance: z.int().min(1).max(5).nullable(),
  themes: z.array(PolicyTheme),
  published: day.nullable(),
  effective: day.nullable(),
  comment_until: day.nullable(),
  event: z
    .strictObject({ kind: z.enum(["published", "effective"]), date: day })
    .nullable()
    .describe("最近发生的一件：公布，或开始施行；“最近 30 天”和按月都看它"),
  next: z.strictObject({ kind: LawDateKind, date: day, what: text }).nullable(),
  sets: z.array(LawSetRef),
  project: LawProject.nullable(),
  url: url.describe("官方原文，直达这一份"),
  original_changed,
  policy_id: id.nullable().describe("库里的编号：有它才有全文、译文、版本和逐条对照"),
};
/** 列表里的一份文件；LawCard 另带它改了哪几条，点开就能看。 */
export const LawListed = z.strictObject(card);
export const LawCard = z.strictObject({ ...card, changes: z.array(LawChangeRow).max(6), changes_total: count.describe("改了几条；内容没变的不算") });
export const LawCoverage = z.strictObject({ place: LawPlace, until: day.nullable(), how: text });
/** 筛选用：别的条件不变时各有几份。国家的数带上它的省，国家多的在前，省跟在后面；选中的一份没有也列出来。 */
export const LawPlaceCount = z.strictObject({ place: LawPlace, count });
export const LawThemeCount = z.strictObject({ theme: PolicyTheme, count });

export const V3LawChanges = z.strictObject({
  ...envelope,
  days: count,
  lead: LawCard.nullable().describe("最近最要紧的一件；下面两张单子里不重复它"),
  recent: z.array(LawCard).describe("最近这些天公布或开始施行的，按重要度"),
  earlier: z.array(z.strictObject({ month, items: z.array(LawCard) })).describe("再往前，按月"),
  nationwide: z.array(LawCard).describe("选了一个省时，同一段时间里全国的变化：它们也管这个省，先是最近这些天的，再往前；没选省是空的"),
  places: z.array(LawPlaceCount).describe("数的是上面两张单子这段时间里的"),
  themes: z.array(LawThemeCount),
  coverage: z.array(LawCoverage),
});

export const LawDay = z.strictObject({
  date: day,
  every: z
    .string()
    .regex(/^\d{2}-\d{2}$/)
    .nullable()
    .describe("每年都有的写“月-日”，date 是下一次"),
  kind: LawDateKind,
  what: text,
  who: z.string().nullable(),
  condition: z.string().nullable().describe("这个日子还要看什么条件；没有条件是 null"),
  place: LawPlace,
  document: LawDocumentRef,
  sets: z.array(LawSetRef),
  rule: z.strictObject({ id, set: id }).nullable().describe("说的是哪套规定里的哪一条；没有对上是 null"),
  one_project: z.boolean(),
  derived: z.string().nullable().describe("这一天是推算的：怎么推的；原文直接写了日子是 null"),
  ...quoted,
});
export const V3LawDates = z.strictObject({ ...envelope, items: z.array(LawDay), total: count });

/** 速查卡上的一条：现在怎么规定、最近一次改动是哪天、原来怎样。 */
const until = day.nullable().describe("写它的那份文件有效到哪天，没写期限是 null；过了这天又没有新的一份，就不能当现行规定");
export const LawFact = z.strictObject({
  rule: id,
  item: text,
  now: z.string().nullable(),
  until,
  changed_on: day.nullable(),
  ...before,
  next: z
    .strictObject({ on: day, now: z.string().nullable() })
    .nullable()
    .describe("已经公布、还没到的下一步：哪天起改成什么，now 是 null 表示取消；没有是 null"),
});
export const LawSetCard = z.strictObject({
  ...LawSetRef.shape,
  place: LawPlace,
  summary: text,
  facts: z.array(LawFact).max(4),
  last_changed: day.nullable(),
  changed_months: z.array(month).describe("最近 12 个月里改过的月份"),
  documents: count,
  rules: count,
  consultations: count.describe("正在征求意见的有几份"),
});
export const V3LawRuleSets = z.strictObject({
  ...envelope,
  items: z.array(LawSetCard),
  nationwide: z.array(LawSetCard).describe("选了一个省时，全国的规定：它们也管这个省；没选省是空的"),
  matches: z
    .array(z.strictObject({ set: LawSetRef, place: LawPlace, ...LawFact.shape, document: LawDocumentRef.nullable() }))
    .nullable()
    .describe("带 q 时搜到的规定，最对得上的在前，最多给 60 条；选了省也搜全国的；不带是 null"),
  matches_total: count.nullable().describe("一共搜到几条；不带 q 是 null"),
  places: z.array(LawPlaceCount).describe("每个地方几套"),
  coverage: z.array(LawCoverage),
});

/** 一条规定的一步：哪天起、写成什么、哪份文件第几条、官方原话。 */
export const LawStep = z.strictObject({
  on: day,
  until,
  change,
  now: z.string().nullable(),
  ...before,
  note: z.string().nullable(),
  document: LawDocumentRef,
  place: LawPlace,
  ...quoted,
});
export const LawRuleState = z.strictObject({
  id,
  item: text,
  about: z.string().nullable(),
  steps: z.array(LawStep).describe("从早到晚；包括已经公布、还没到起用日的"),
  at: z.int().nonnegative().nullable().describe("on 这一天有效的是 steps 里的第几步，从 0 数；null 是那天还没有"),
  proposed: z.array(LawStep).describe("征求意见稿里打算怎么写"),
  local: z.array(LawStep).describe("省、自治区自己的写法"),
});
export const V3LawRuleSet = z.strictObject({
  ...envelope,
  on: day,
  set: z.strictObject({ ...LawSetRef.shape, place: LawPlace, summary: text }),
  groups: z.array(z.strictObject({ title: text, title_en: text, rules: z.array(LawRuleState) })),
  changed_on: z.array(z.strictObject({ date: day, rules: count.min(1) })).describe("哪天改过、改了几条，从早到晚"),
  documents: z.array(LawListed).describe("属于这套规定的文件，新的在前"),
  dates: z.array(LawDay).describe("和所有人有关的日子；一个项目自己的看 documents 里的 project"),
});

export const V3LawDocuments = z.strictObject({
  ...envelope,
  items: z.array(LawListed),
  total: count,
  page: z.int().positive(),
  page_size: z.int().positive(),
  has_more: z.boolean(),
  months: z.array(z.strictObject({ month, count: count.min(1) })).describe("同样的筛选下每个月几份，不受 month 和 before 影响"),
  places: z.array(LawPlaceCount),
  themes: z.array(LawThemeCount),
  statuses: z.array(z.strictObject({ status: LawStatus, count })),
  coverage: z.array(LawCoverage),
});

export const LawChange = z.strictObject({
  item: text,
  rule: id.nullable(),
  set: LawSetRef.nullable(),
  change,
  ...before,
  before_from: z
    .strictObject({
      document: LawDocumentRef.nullable(),
      title: text,
      url: url.nullable(),
      clause: z.string().nullable(),
      quote: z.string().nullable(),
      quote_language: text,
    })
    .nullable()
    .describe("旧条文的出处"),
  now: z.string().nullable(),
  from: day.nullable(),
  note: z.string().nullable(),
  later: z.strictObject({ on: day, document: LawDocumentRef }).nullable().describe("这条后来又被哪份改了"),
  ...quoted,
});
export const LawDuty = z.strictObject({
  who: text,
  modality: z.enum(["must", "may", "must_not", "exempt"]).nullable(),
  action: text,
  when: z.string().nullable(),
  otherwise: z.string().nullable(),
  condition: z.string().nullable().describe("什么情况下适用"),
  exceptions: z.string().nullable(),
  ...quoted,
});
/** 它对另一份文件做了什么；`clause` 是对方的哪一条。库里或底账里有的带 `document`，点得开。 */
export const LawRelation = z.strictObject({
  relation: z.enum(["updates", "corrects", "repeals", "implements", "related"]),
  title: text,
  clause: z.string().nullable(),
  document: LawDocumentRef.nullable(),
});
export const V3LawBrief = z.strictObject({
  ...envelope,
  ...card,
  signed: day.nullable(),
  expires: day.nullable(),
  checked_on: day.nullable().describe("哪天逐条对过官方原文"),
  why: z.strictObject({ text, quote: z.string().nullable(), quote_language: text, quote_from: quoted.quote_from }).nullable(),
  comment_how: z.string().nullable().describe("征求意见稿：意见怎么提、发到哪里"),
  guide: z.string().nullable().describe("自动解读的导读"),
  changes: z.array(LawChange),
  points: z.array(z.strictObject({ text, ...quoted })).describe("自动解读的要点；逐条对过的看 changes"),
  duties: z.array(LawDuty),
  dates: z.array(LawDay),
  set_facts: z.array(z.strictObject({ ...LawSetRef.shape, facts: z.array(LawFact).max(4), changed_months: z.array(month) })),
  path: z
    .array(z.strictObject({ relation: z.enum(["earlier", "this", "later"]), document: LawDocumentRef, date: day.nullable(), status: LawStatus }))
    .describe("来龙去脉：同一条规定前前后后的文件"),
  relations: z.array(LawRelation),
  repealed_by: LawDocumentRef.nullable().describe("写明整份废止它的那份文件"),
  repealed_on: day.nullable().describe("哪天起废止，可能还没到；有 repealed_by 而这里是 null 的，是不是它、哪天起，还没核实"),
  amended_by: z
    .array(z.strictObject({ document: LawDocumentRef, clause: z.string().nullable() }))
    .describe("公布以后改了它几条的文件，新的在前；clause 是改了它的哪几条，多的只写前三处。逐条对过的那些，看 changes 里的 later"),
  final_text: LawDocumentRef.nullable().describe("征求意见稿：后来公布的正式文本"),
  attachments: z.array(z.strictObject({ title: text, url: url.nullable() })),
  reports: z.array(z.strictObject({ id: text, title: text })).describe("链到这份官方原文的公开报道，新的在前"),
  open: z.array(text),
  derived: z.array(z.strictObject({ value: text, how: text })).describe("推算出来的日期和数，怎么推的"),
});

/**
 * 一份文件、一套规定走过的一步，和 V3StoryStep 同名同义。编号固定不变：读者上次看到哪一步由浏览器记着，排在它前面的就是新的；
 * 补进来的旧文件排在它自己的日子上，靠 first_public_at 认出来。
 */
const progressStep = z.strictObject({
  fact_id: id,
  title: text,
  day: day.describe("发生的那天"),
  first_public_at: z.iso.datetime({ offset: true }).describe("读者最早能在这里看到它的时候；补进来的旧文件比发生的那天晚"),
  document: id.nullable().describe("是哪份文件带来的，它的页上写着；这份文件自己走的一步是 null"),
});
/** 追踪的一份文件或一套规定；和 V3StoryCard 同一个样子，追踪的看板不用分两套。 */
export const LawProgress = z.strictObject({
  id,
  kind: z.enum(["document", "rule_set"]),
  title: text,
  title_en: z.string().nullable().describe("一套规定的英文名；文件是 null"),
  label: z.string().nullable().describe("文件的叫法，如“总统令 868/2026”；一套规定是 null"),
  place: LawPlace,
  status: LawStatus.nullable().describe("一套规定是 null"),
  original_changed: original_changed.describe("这份文件核对以后有更新，正在重新核对；一套规定看它有没有这样的文件"),
  latest: z.string().nullable().describe("走到哪了，一句话：最新的一步；只有一步的给摘要"),
  latest_at: progressStep.shape.first_public_at,
  next: z.array(z.strictObject({ what: text, when: text, day: z.strictObject({ start: day, end: day.nullable(), by: z.boolean() }) })),
  development_count: z.int().positive(),
  developments: z.array(progressStep).min(1).max(12).describe("最近十二步，按发生的日子，新的在前"),
  first_development: progressStep.nullable().describe("第一步；已经在上面的是 null"),
});
export const V3LawProgress = z.strictObject({
  ...envelope,
  items: z.array(LawProgress).describe("按问的次序"),
  moved: z.array(z.strictObject({ from: text, to: text })).describe("库里的编号并进了逐条对过的那一份"),
  unavailable_ids: z.array(text).describe("没有，或已经撤下"),
});

const filters = { jurisdiction: text.max(12).optional(), theme: PolicyTheme.optional() };
export const LawChangesQuery = z.strictObject({
  ...filters,
  days: z.coerce.number().int().min(7).max(90).default(30),
  months: z.coerce.number().int().min(0).max(36).default(6),
});
export const LawDatesQuery = z.strictObject({
  ...filters,
  jurisdiction: filters.jurisdiction.describe("选一个省，也给全国的日子：它们也管这个省"),
  projects: z.enum(["true", "false"]).default("false").describe("true 时带上只管一个项目的日子；谁都能提意见的征求意见一直都有"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const LawRuleSetsQuery = z.strictObject({ jurisdiction: filters.jurisdiction, q: z.string().trim().min(1).max(60).optional() });
export const LawRuleSetQuery = z.strictObject({ on: day.optional().describe("看这一天是怎么规定的；不写就是今天") });
export const LawProgressQuery = z.strictObject({
  ids: text
    .max(4859)
    .refine((value) => value.split(",").length <= 60 && value.split(",").every((part) => id.safeParse(part).success))
    .describe("用逗号隔开的编号，最多 60 个；文件和一套规定可以混着问"),
});
export const LawDocumentsQuery = z.strictObject({
  ...filters,
  q: z.string().trim().min(1).max(120).optional(),
  status: LawStatus.optional(),
  month: month.optional(),
  before: month.optional().describe("这个月以前公布的"),
  page: z.coerce.number().int().positive().default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(50),
});
export const lawSchemas = {
  LawPlace,
  LawSetRef,
  LawDocumentRef,
  LawProject,
  LawListed,
  LawChangeRow,
  LawCard,
  LawCoverage,
  LawPlaceCount,
  LawThemeCount,
  LawDay,
  LawFact,
  LawSetCard,
  LawStep,
  LawRuleState,
  LawChange,
  LawDuty,
  LawRelation,
  LawProgress,
  V3LawChanges,
  V3LawDates,
  V3LawRuleSets,
  V3LawRuleSet,
  V3LawDocuments,
  V3LawBrief,
  V3LawProgress,
};
export type LawPlace = z.infer<typeof LawPlace>;
export type LawListed = z.infer<typeof LawListed>;
export type LawCard = z.infer<typeof LawCard>;
export type LawDay = z.infer<typeof LawDay>;
export type LawStep = z.infer<typeof LawStep>;
export type LawRuleState = z.infer<typeof LawRuleState>;
export type LawSetCard = z.infer<typeof LawSetCard>;
export type LawChange = z.infer<typeof LawChange>;
export type LawDuty = z.infer<typeof LawDuty>;
export type LawRelation = z.infer<typeof LawRelation>;
export type LawStatus = z.infer<typeof LawStatus>;
export type LawDocumentRef = z.infer<typeof LawDocumentRef>;
export type LawProgress = z.infer<typeof LawProgress>;
export type V3LawChanges = z.infer<typeof V3LawChanges>;
export type V3LawDates = z.infer<typeof V3LawDates>;
export type V3LawRuleSets = z.infer<typeof V3LawRuleSets>;
export type V3LawRuleSet = z.infer<typeof V3LawRuleSet>;
export type V3LawDocuments = z.infer<typeof V3LawDocuments>;
export type V3LawBrief = z.infer<typeof V3LawBrief>;
export type V3LawProgress = z.infer<typeof V3LawProgress>;
