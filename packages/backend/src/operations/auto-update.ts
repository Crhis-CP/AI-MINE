// The server's automatic update as the back office, the alerts and /api/health see it (TASK-1052). The updater is another
// program (deploy/auto_update.py) with its own release cycle: it writes one settings row and reads another, and those two
// rows are the whole interface. Nothing here can choose, install or take back a version.
import { type AutoUpdate, AutoUpdateActionRequest } from "@amp/contracts/http/private";
import { z } from "zod";
import { glanceDatabase, sql, type Db } from "../db.ts";
import { audit } from "../identity/audit.ts";
import { beijingStamp, type Finding } from "../notify/feishu.ts";

const STATUS = "auto_update.status";
const CONTROL = "auto_update.control";
/** The timer runs every five minutes and a long step reports every half minute. */
const SILENT_MS = 30 * 60_000;
const DAY_MS = 24 * 3600_000;
/** From the switch to the end of the watch the site may be half changed; every other phase leaves it alone. */
const UNDER_WAY = ["installing", "observing", "rolling_back", "error"] as const;
const underWay = (phase: string): phase is (typeof UNDER_WAY)[number] => (UNDER_WAY as readonly string[]).includes(phase);

const at = z.iso.datetime({ offset: true });
const release = z.string().regex(/^[0-9a-f]{12}$/);
/** Loose on purpose: a newer updater may say more, and nothing that stands in the row may break the page or stop the alerts. */
const Status = z
  .object({
    phase: z.enum(["idle", "waiting", "downloading", "paused", "blocked", ...UNDER_WAY, "unknown"]).catch("unknown"),
    message: z.string().catch("更新程序写下的状态读不懂"),
    reason: z
      .string()
      .regex(/^[a-z_]{1,32}$/)
      .nullable()
      .catch(null),
    live: release.nullable().catch(null),
    note: z.string().nullable().catch(null),
    candidate: z.object({ release, install_after: at }).nullable().catch(null),
    last: z
      .object({ release, outcome: z.enum(["installed", "rolled_back", "aborted", "handover"]), reason: z.string().nullable().catch(null), at })
      .nullable()
      .catch(null),
    /** Since when the live version has not passed its checks, and since when something has kept a newer one from going in. */
    ill_since: at.nullable().catch(null),
    behind_since: at.nullable().catch(null),
    /** The live version was taken back by a signed instruction, and this server cannot or may not go back. */
    recalled: z.boolean().catch(false),
    mode: z.enum(["on", "shadow"]).nullable().catch(null),
  })
  .or(z.unknown().transform(() => null));
type Status = NonNullable<z.infer<typeof Status>>;
/** Somebody works on the server by hand. The updater said so and stays silent until it is handed back. */
const takenOver = (status: Status) => status.phase === "paused" && status.reason === "handover";
/** It had looked and found the site well. A switch under way proves nothing of the kind, nor does a word nobody here knows. */
const foundWell = (status: Status) => !status.ill_since && (status.phase === "error" || !(underWay(status.phase) || status.phase === "unknown"));
const Control = z.object({ paused: z.unknown(), reason: z.string().catch("没有写原因"), at: at.nullable().catch(null) });

async function read(now: number, db: Db = sql) {
  const [row] = await db<{ value: unknown; updated_at: Date }[]>`SELECT value, updated_at FROM settings WHERE key = ${STATUS}`;
  if (!row) return null;
  const [chosen] = await db<{ value: unknown; updated_at: Date }[]>`SELECT value, updated_at FROM settings WHERE key = ${CONTROL}`;
  const status = Status.parse(row.value) ?? Status.parse({})!;
  if (status.note && status.message.includes(status.note)) status.note = null;
  // As the updater reads it: whatever does not plainly say "not paused" is a pause.
  const control = Control.safeParse(chosen?.value).data;
  const pause = chosen && control?.paused !== false ? { reason: control?.reason ?? "没有写原因", at: control?.at ?? chosen.updated_at.toISOString() } : null;
  const resumed = !pause && !!chosen && status.phase === "paused" && chosen.updated_at >= row.updated_at;
  const old = now - row.updated_at.getTime() > SILENT_MS;
  return { status, pause, old, silent: old && !takenOver(status), at: row.updated_at, state: stateOf(status, old, !!pause, resumed) };
}
type Found = NonNullable<Awaited<ReturnType<typeof read>>>;
type State = z.infer<typeof AutoUpdate>["state"];

/** What a person should hear first, worked out once for the card and the alerts. */
function stateOf(status: Status, old: boolean, paused: boolean, resumed: boolean): State {
  const { phase } = status;
  // How the site was then says little about what the person at work has made of it since.
  if (takenOver(status) && (old || !status.ill_since)) return "paused";
  if (status.ill_since || (old && underWay(phase))) return "trouble";
  if (phase === "error") return "stuck";
  if (old) return "silent";
  // A pause only holds back the next version; what the updater is in the middle of comes first.
  if (underWay(phase)) return phase;
  return paused ? "paused" : resumed ? "resumed" : phase === "unknown" ? "blocked" : phase;
}

/** The first paragraph of the card. */
function words({ state, status, silent, pause }: Found): string {
  if (state === "paused" && takenOver(status)) return status.message;
  if (state === "trouble" && silent)
    return `${underWay(status.phase) ? "换版本没有收尾，更新程序超过 30 分钟没有动静" : "更新程序上次检查时网站就不正常，之后超过 30 分钟没有动静"}。网站可能打不开，请马上转给 AI 处理。它最后说的是：${status.message}`;
  if (state === "trouble" && status.phase !== "error")
    return `网站从 ${beijingStamp(status.ill_since!)} 起检查不过，可能打不开或不完整，请马上转给 AI 处理。更新程序说：${status.message}`;
  if (state === "stuck") return `${status.message}。它上次检查时网站是正常的，但新版本不会自动装上。`;
  if (state === "silent")
    return `更新程序超过 30 分钟没有动静，新版本不会自动装上。${foundWell(status) ? "它最后一次检查时，网站是正常的。" : "它最后写下的状态读不懂，网站正不正常要另外看。"}`;
  if (state === "paused" && pause) return `已暂停：${pause.reason}（${beijingStamp(pause.at)}）。新版本不会自动装上。`;
  if (state === "resumed") return "已经恢复。更新程序最迟 5 分钟后再检查，然后接着装；刚装到一半就被暂停的那一版，要等一小时再试。";
  return status.message;
}

export async function readAutoUpdate(now = Date.now()): Promise<z.infer<typeof AutoUpdate> | null> {
  const found = await read(now);
  if (!found) return null;
  const { status, state, pause } = found;
  return {
    state,
    message: words(found),
    release: status.live,
    candidate: status.candidate,
    last: status.last,
    note: status.note,
    updated_at: found.at.toISOString(),
    pause,
  };
}

/** The updater reads the row at the start of a run and again just before it switches. */
export async function changeAutoUpdate(input: unknown, actor: string, authorize?: (db: Db) => Promise<void>) {
  const { action, reason } = AutoUpdateActionRequest.parse(input);
  const paused = action === "pause";
  await sql.begin(async (tx) => {
    if (authorize) await authorize(tx);
    const [before] = await tx<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${CONTROL} FOR UPDATE`;
    const value = { paused, reason, actor, at: new Date().toISOString() };
    await tx`INSERT INTO settings (key, value, updated_by) VALUES (${CONTROL}, ${tx.json(value)}, ${actor})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
    await audit(actor, `auto_update.${action}`, "server", reason, before?.value ?? null, value, undefined, tx);
  });
  return { paused };
}

let known: Found | null = null;
let asked = 0;
let asking = false;

/**
 * For the public health answer: codes, the start of a commit and a time, nothing a stranger could use. The container check,
 * the CDN and the updater itself hang on that answer, so nothing here waits: it tells what was read a moment ago and has it
 * read again behind the scenes, one read at a time, which gives up by itself when the table is locked.
 */
export function autoUpdateHealth(now = Date.now()) {
  if (!asking && now - asked >= 5_000) {
    asking = true;
    asked = now;
    void look(now);
  }
  if (!known) return undefined;
  const { status, pause } = known;
  const busy = underWay(status.phase);
  // Silence in the middle of a switch is not its end: whoever waits for the new version must not take it for one.
  const phase = now - known.at.getTime() > SILENT_MS && !busy && !takenOver(status) ? "stale" : status.phase;
  return { phase, reason: status.reason ?? (pause && !busy ? "paused" : null), candidate: status.candidate?.release ?? null, at: known.at.toISOString() };
}

async function look(now: number) {
  try {
    known = await read(now, glanceDatabase());
  } catch {
    // What is known grows old, and its time says so.
  } finally {
    asking = false;
  }
}

/** Reasons that pass by themselves; every other one needs a person. */
const PASSING = ["retry", "busy", "download", "memory", "unreachable", "superseded", "interrupted"];

/**
 * `observed` is called only when the updater has just said, after looking, that the site is well. Silence, every state in the
 * middle of a switch, somebody at work on the server and words nobody here knows prove no recovery, so an alert that is open
 * then stays open.
 */
export async function autoUpdateFindings(now = Date.now(), observed?: () => void): Promise<Finding[]> {
  const found = await read(now);
  if (!found) {
    observed?.();
    return [];
  }
  const { status, pause, old, silent, state } = found;
  const well = foundWell(status);
  if (!old && well && status.reason !== "handover") observed?.();
  const out: Finding[] = [];
  const add = (key: string, level: Finding["level"], title: string, impact: string, heals: string, action: string, since: string | Date) =>
    out.push({
      key: `auto-update.${key}`,
      level,
      title,
      impact,
      heals,
      action,
      detail: `更新程序最近一次运行：${beijingStamp(found.at)}；${[status.message, status.note].filter(Boolean).join("；")}`,
      since: new Date(since),
    });
  if (state === "silent")
    add(
      "silent",
      "today",
      "自动更新停摆了",
      well ? "它最后一次检查时网站是正常的，但新签发的版本不会自动上线" : "新签发的版本不会自动上线。它最后写下的状态读不懂，网站要另外看一眼",
      "不会",
      "转给 AI 处理",
      found.at,
    );
  // A person who takes over switches the timer off, also when the last installation could not be brought to an end.
  const heals = silent || status.reason === "handover" ? "不会" : "不一定，更新程序每 5 分钟会再试一次";
  if (state === "stuck") add("stuck", "today", "自动更新卡住了", "它最后一次检查时网站是正常的，但新版本不会自动上线", heals, "转给 AI 处理", found.at);
  // One failed check may be a restart; the next run tells whether it lasts.
  if (state === "trouble" && (silent || status.phase === "error" || now - Date.parse(status.ill_since!) > 10 * 60_000))
    add(
      "trouble",
      "now",
      !silent ? "网站现在检查不过" : underWay(status.phase) ? "换版本没有收尾，更新程序也没了动静" : "网站检查不过，更新程序也没了动静",
      "网站现在可能打不开或不完整",
      heals,
      "转给 AI 立即处理",
      status.ill_since ?? found.at,
    );
  if (status.last?.outcome === "rolled_back" && now - Date.parse(status.last.at) < DAY_MS)
    add(
      `returned.${status.last.at}`,
      "today",
      "新版本已经退回",
      `网站换回了之前的版本。原因：${status.last.reason ?? "没有记录"}`,
      "同一版不会再装，修好后重新签发",
      "转给 AI 处理",
      status.last.at,
    );
  if (status.recalled) add("recalled", "today", "线上这一版已经作废，但没有退回", "读者还在用作废的版本", "不会", "转给 AI 处理", found.at);
  if (takenOver(status)) {
    if (now - found.at.getTime() > DAY_MS)
      add(
        "handover",
        "today",
        "人工接手一天多了，自动更新还没有恢复",
        "新签发的版本不会自动上线",
        "不会",
        "转给 AI：手工的事做完了，就在服务器上运行 resume",
        found.at,
      );
  } else if (status.behind_since && !silent && status.mode !== "shadow" && now - Date.parse(status.behind_since) > DAY_MS) {
    const what =
      status.reason === "failed"
        ? "上一个新版本退回一天多了，修好的还没有来"
        : status.candidate
          ? `有新版本等了一天多${pause ? "，自动更新还暂停着" : "还没装上"}`
          : status.reason === "unreachable"
            ? "一天多查不到有没有新版本"
            : "一天多没法自动更新了";
    if (pause) add("held", "today", what, `读者还在用旧版本。暂停原因：${pause.reason}`, "不会", "不需要暂停了，就在后台“设置”页恢复", status.behind_since);
    else
      add(
        "held",
        "today",
        what,
        status.candidate ? "读者还在用旧版本" : "新签发的版本不会自动上线",
        status.reason && !PASSING.includes(status.reason) ? "不会，要有人处理" : "会，条件满足后自己接着装",
        "转给 AI 处理",
        status.behind_since,
      );
  }
  return out;
}
