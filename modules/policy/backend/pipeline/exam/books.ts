/**
 * The books of the policy exam (TASK-1061): the papers the Owner approved, their originals, and every sitting. Papers
 * are written by the setup role alone (scripts/policy-exam.ts), sittings by the worker. What a sitting has asked and
 * been answered stays with the receipts, under its own subject: gone through again from the start, it is given the same
 * answers and pays for none of them twice, so a sitting that was cut off is simply begun once more.
 */
import { audit } from "@amp/backend/identity/audit";
import { type Db, sql } from "@amp/backend/db";
import { newShortId } from "@amp/backend/lib/ids";
import { type Approval, approvalWords, notCovered } from "./approval.ts";
import { looser, LOOSEST, type Paper, type PaperFile, type PaperText, readPaper } from "./paper.ts";
import type { PastSitting } from "./plan.ts";
import { heldBefore } from "./releases.ts";
import type { Sitting } from "./sitting.ts";

/** One paper in use at a time for each country. */
export interface PaperInUse {
  paper: Paper;
  /** Sittings begun before this no longer count: a person wanted the paper sat anew. */
  countsFrom: Date;
  held: { by: string; reason: string; at: Date } | null;
}
/** A paper in use that today's program does not read as it was approved. It has to be loaded again, and until then it is not sat. */
export interface UnreadPaper {
  country: string;
  why: string;
}
type PaperRow = { fingerprint: string; content: PaperText; counts_from: Date; held_at: Date | null; held_by: string | null; held_reason: string | null };

function opened(row: Pick<PaperRow, "fingerprint" | "content">): Paper {
  const paper = readPaper(row.content);
  // The program reads the stored text otherwise than when it was approved: nothing it says of this paper would count.
  if (paper.fingerprint !== row.fingerprint)
    throw new Error(`题卷 ${paper.batch} 要重新导入：库里登记的指纹是 ${row.fingerprint}，现在读出来是 ${paper.fingerprint}`);
  return paper;
}
/** The papers in use, in the order they were loaded: the first is sat first. One that cannot be read keeps no other back. */
export async function papersInUse(db: Db = sql): Promise<{ papers: PaperInUse[]; unread: UnreadPaper[] }> {
  const rows = await db<(PaperRow & { country: string })[]>`SELECT fingerprint,country,content,counts_from,held_at,held_by,held_reason FROM policy.exam_papers
    WHERE replaced_at IS NULL ORDER BY loaded_at,fingerprint`;
  const papers: PaperInUse[] = [],
    unread: UnreadPaper[] = [];
  for (const row of rows)
    try {
      papers.push({
        paper: opened(row),
        countsFrom: row.counts_from,
        held: row.held_at && { by: row.held_by!, reason: row.held_reason!, at: row.held_at },
      });
    } catch (error) {
      unread.push({ country: row.country, why: error instanceof Error ? error.message : String(error) });
    }
  return { papers, unread };
}
/** One original, byte for byte: the database holds it under its hash and checks that. */
export async function storedOriginal(file: Pick<PaperFile, "sha256">, db: Db = sql): Promise<Buffer> {
  const [row] = await db<{ body: Buffer }[]>`SELECT body FROM policy.exam_files WHERE sha256=${file.sha256}`;
  if (!row) throw new Error(`题卷的原件不在库里：${file.sha256}`);
  return row.body;
}

/**
 * Puts a paper into use under the Owner's approval; the one its country had until now is out of use. `originals` are
 * the bytes of its files, checked against the paper by the caller. Loaded again, a paper stays as it is; one that was
 * replaced comes back only where the Owner approved exactly that one after it had been. `held` is one that is not sat
 * before a person lets the exam of its country go on.
 */
export async function loadPaper(content: PaperText, approval: Approval, originals: readonly Buffer[]): Promise<"loaded" | "held" | "unchanged"> {
  const paper = readPaper(content);
  if (looser(paper.line, LOOSEST)) throw new Error("合格线比 Owner 2026-12-22 认可的松：关键题零错，其他最多错 1 道，至少讲到八成，连过两轮");
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('policy-quality-control'))`;
    const rows = await tx<(PaperRow & { replaced_at: Date | null })[]>`
      SELECT fingerprint,content,counts_from,held_at,held_by,held_reason,replaced_at FROM policy.exam_papers WHERE country=${paper.country}`;
    const same = rows.find((row) => row.fingerprint === paper.fingerprint),
      inUse = rows.find((row) => !row.replaced_at),
      approved = rows.find((row) => row.fingerprint === approval.fingerprint);
    if (same && !same.replaced_at) return "unchanged";
    if (same && !(approval.fingerprint === paper.fingerprint && Date.parse(approval.approved_at) > same.replaced_at!.getTime()))
      throw new Error(`题卷 ${paper.batch} 已经被后来的一份换下；换回去等于删题，要 Owner 重新认可`);
    const against = approval.fingerprint === paper.fingerprint ? null : inUse;
    const refused =
      notCovered(paper, approval, approved ? readPaper(approved.content) : null) ??
      (against && notCovered(paper, { ...approval, fingerprint: against.fingerprint }, readPaper(against.content)));
    if (refused) throw new Error(refused);
    for (const body of originals)
      await tx`INSERT INTO policy.exam_files(sha256,body) VALUES(encode(pg_catalog.sha256(${body}),'hex'),${body}) ON CONFLICT DO NOTHING`;
    if (inUse) await tx`UPDATE policy.exam_papers SET replaced_at=now() WHERE fingerprint=${inUse.fingerprint}`;
    // A person's hold is on the country's exam, not on one edition of its paper, and may be older than the first.
    const held = inUse ?? (await heldBefore(paper.country, approval.approved_at, tx));
    await tx`INSERT INTO policy.exam_papers(fingerprint,batch,country,content,approved_by,approved_at,approval_card,approval_words,extends,held_at,held_by,held_reason)
      VALUES(${paper.fingerprint},${paper.batch},${paper.country},${tx.json(content as never)},${approval.approved_by},${approval.approved_at},${approval.card},${approvalWords(approval)},
        ${approval.fingerprint === paper.fingerprint ? null : approval.fingerprint},${held?.held_at ?? null},${held?.held_by ?? null},${held?.held_reason ?? null})
      ON CONFLICT(fingerprint) DO UPDATE SET content=EXCLUDED.content,approved_at=EXCLUDED.approved_at,approval_card=EXCLUDED.approval_card,
        approval_words=EXCLUDED.approval_words,extends=NULL,loaded_at=now(),replaced_at=NULL,counts_from=now(),
        held_at=EXCLUDED.held_at,held_by=EXCLUDED.held_by,held_reason=EXCLUDED.held_reason`;
    await audit(
      "policy-exam",
      "policy.exam.load",
      `policy-exam:${paper.country}`,
      approval.card,
      { fingerprint: inUse?.fingerprint ?? null },
      { fingerprint: paper.fingerprint, batch: paper.batch, ...(held?.held_at && { held_by: held.held_by, held_reason: held.held_reason }) },
      undefined,
      tx,
    );
    return held?.held_at ? "held" : "loaded";
  });
}

export interface SittingRow extends PastSitting {
  documents: string[];
  /** What it waits for, or why it did not pass. */
  note: string | null;
  /** The worst round of one that was sat to the end: wrong answers, critical and other, and the share told. */
  critical: number | null;
  other: number | null;
  told: number | null;
}
type StoredSitting = Omit<SittingRow, "startedAt" | "finishedAt"> & { started_at: Date; finished_at: Date | null };
const asSitting = ({ started_at, finished_at, ...row }: StoredSitting): SittingRow => ({ ...row, startedAt: started_at, finishedAt: finished_at });

/** Every sitting of a paper that counts, the newest first. */
export async function sittingsOf({ paper, countsFrom }: Pick<PaperInUse, "paper" | "countsFrom">, db: Db = sql): Promise<SittingRow[]> {
  const rows = await db<StoredSitting[]>`SELECT id,kind,status,program,routes,documents,note,critical_wrong AS critical,other_wrong AS other,
      told::float8 AS told,started_at,finished_at FROM policy.exam_sittings
    WHERE fingerprint=${paper.fingerprint} AND started_at>=${countsFrom} ORDER BY started_at DESC,id`;
  return rows.map(asSitting);
}

/** How long a sitting belongs to the process that works on it, unless that one says it is still there. */
const LEASE = "15 minutes";

/** A new sitting, taken by the caller; what was still open for this paper is given up. Null when another process was faster. */
export async function beginSitting(
  { paper, countsFrom }: Pick<PaperInUse, "paper" | "countsFrom">,
  wanted: Pick<SittingRow, "kind" | "documents" | "program" | "routes">,
  lease: string,
): Promise<string | null> {
  return sql.begin(async (tx) => {
    // Whoever holds the paper, replaces it or orders it sat anew in the meantime is heard first.
    await tx`SELECT pg_advisory_xact_lock_shared(hashtext('policy-quality-control'))`;
    const current = await tx`SELECT 1 FROM policy.exam_papers WHERE fingerprint=${paper.fingerprint} AND replaced_at IS NULL AND held_at IS NULL
      AND pg_catalog.date_trunc('milliseconds',counts_from)=${countsFrom}`;
    if (!current.length) return null;
    const open = await tx<{ id: string; free: boolean }[]>`SELECT id,(lease IS NULL OR lease_until<now()) AS free FROM policy.exam_sittings
      WHERE fingerprint=${paper.fingerprint} AND status='running' FOR UPDATE`;
    if (open.some((row) => !row.free)) return null;
    for (const { id } of open)
      await tx`UPDATE policy.exam_sittings SET status='dropped',note='没有考完就换了程序、模型或题卷，或者拖得太久，重新开考',lease=NULL,lease_until=NULL,finished_at=now() WHERE id=${id}`;
    const id = `pqs_${newShortId()}`;
    const [row] = await tx`INSERT INTO policy.exam_sittings(id,fingerprint,kind,documents,program,routes,lease,lease_until)
      VALUES(${id},${paper.fingerprint},${wanted.kind},${wanted.documents},${wanted.program},${wanted.routes},${lease},now()+${LEASE}::interval)
      ON CONFLICT DO NOTHING RETURNING id`;
    return row ? id : null;
  });
}
/** Takes up a sitting nobody works on at the moment, of a paper that is in use. */
export async function takeUpSitting(id: string, lease: string): Promise<boolean> {
  const rows = await sql`UPDATE policy.exam_sittings sitting SET lease=${lease},lease_until=now()+${LEASE}::interval,worked_at=now()
    WHERE id=${id} AND status='running' AND (lease IS NULL OR lease_until<now())
      AND EXISTS(SELECT 1 FROM policy.exam_papers paper WHERE paper.fingerprint=sitting.fingerprint AND paper.replaced_at IS NULL
        AND paper.held_at IS NULL AND paper.counts_from<=sitting.started_at) RETURNING id`;
  return rows.length > 0;
}
/** Says that the work goes on; false when the sitting has passed to somebody else, or a person has held or replaced its paper. */
export async function keepSitting(id: string, lease: string): Promise<boolean> {
  const rows = await sql`UPDATE policy.exam_sittings sitting SET lease_until=now()+${LEASE}::interval,worked_at=now()
    WHERE id=${id} AND status='running' AND lease=${lease}
      AND EXISTS(SELECT 1 FROM policy.exam_papers paper WHERE paper.fingerprint=sitting.fingerprint AND paper.replaced_at IS NULL
        AND paper.held_at IS NULL AND paper.counts_from<=sitting.started_at) RETURNING id`;
  return rows.length > 0;
}
/** Puts it down for a later run, with what it waits for. */
export async function putDownSitting(id: string, lease: string, note: string): Promise<void> {
  await sql`UPDATE policy.exam_sittings SET lease=NULL,lease_until=NULL,note=${note} WHERE id=${id} AND status='running' AND lease=${lease}`;
}
/** Ends a sitting that cannot be finished: it counts as void, and gives and takes nothing. */
export async function giveUpSitting(id: string, lease: string, note: string): Promise<void> {
  await sql`UPDATE policy.exam_sittings SET status='void',note=${note},lease=NULL,lease_until=NULL,finished_at=now()
    WHERE id=${id} AND status='running' AND lease=${lease}`;
}

/** A sitting that was sat to the end, whole, with its paper; null when there is none of that name. */
export async function finishedSitting(id: string, db: Db = sql): Promise<{ paper: Paper; result: Sitting; kind: "full" | "spot"; finishedAt: Date } | null> {
  const [row] = await db<(Pick<PaperRow, "fingerprint" | "content"> & { result: Sitting; kind: "full" | "spot"; finished_at: Date })[]>`
    SELECT paper.fingerprint,paper.content,sitting.result,sitting.kind,sitting.finished_at FROM policy.exam_sittings sitting
    JOIN policy.exam_papers paper ON paper.fingerprint=sitting.fingerprint WHERE sitting.id=${id} AND sitting.result IS NOT NULL`;
  return row ? { paper: opened(row), result: row.result, kind: row.kind, finishedAt: row.finished_at } : null;
}
/** Which weekly check of a paper the next one is: they take turns with its originals. */
export async function spotChecks(fingerprint: string, db: Db = sql): Promise<number> {
  const [row] = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM policy.exam_sittings WHERE fingerprint=${fingerprint} AND kind='spot'`;
  return row!.n;
}
