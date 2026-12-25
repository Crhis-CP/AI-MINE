import { useState, type ReactNode } from "react";
import type { z } from "zod";
import type { AutoUpdate as AutoUpdateSchema } from "@amp/contracts/http/private";
import { Badge, Button, Card, ReasonDialog, Time } from "./ui.tsx";
import { bj } from "./format.ts";

type Update = z.infer<typeof AutoUpdateSchema>;
const STATES: Record<Update["state"], { label: string; tone: "ok" | "warn" | "bad" | "accent" }> = {
  idle: { label: "没有等着装的版本", tone: "ok" },
  waiting: { label: "有新版本，等着装", tone: "accent" },
  downloading: { label: "正在下载", tone: "accent" },
  installing: { label: "正在装", tone: "accent" },
  observing: { label: "已装上，还在观察", tone: "accent" },
  rolling_back: { label: "正在退回", tone: "bad" },
  blocked: { label: "暂时没法更新", tone: "warn" },
  paused: { label: "已暂停", tone: "warn" },
  resumed: { label: "已恢复，等下一次检查", tone: "accent" },
  silent: { label: "停摆了", tone: "bad" },
  stuck: { label: "卡住了", tone: "bad" },
  trouble: { label: "需要马上处理", tone: "bad" },
};
const OUTCOMES: Record<NonNullable<Update["last"]>["outcome"], string> = {
  installed: "装好了",
  rolled_back: "已退回之前的版本",
  aborted: "没有装，网站没动过",
  handover: "由人工接手",
};

/**
 * The server updates itself; here the owner sees what comes next and can stop it. Choosing or taking back a version is not
 * offered. When the state cannot be read, that is said, and stopping it still is.
 */
export function AutoUpdate({
  update,
  canManage,
  onAction,
  busy,
}: {
  update: Update | "unreadable";
  canManage: boolean;
  onAction: (action: { action: "pause" | "resume"; reason: string }) => Promise<unknown>;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const known = update === "unreadable" ? null : update;
  const badge = known ? STATES[known.state] : { label: "状态读不到", tone: "warn" as const };
  const pause = known?.pause;
  const action = pause ? "resume" : "pause";
  const rows: Array<[string, ReactNode]> = [];
  if (known) {
    rows.push(["现在的版本", known.release ?? "—"]);
    if (known.candidate) {
      rows.push(["最新签发的版本", known.candidate.release]);
      if (known.state === "waiting") rows.push(["最早什么时候装", `${bj(known.candidate.install_after)}（北京时间）`]);
    }
    if (known.last)
      rows.push([
        "上一次",
        `${bj(known.last.at)}　${known.last.release} ${OUTCOMES[known.last.outcome]}${known.last.reason && known.last.outcome !== "handover" ? `：${known.last.reason}` : ""}`,
      ]);
    rows.push(["更新程序上次运行", <Time key="at" at={known.updated_at} />]);
  }
  return (
    <Card title="自动更新" className="mb-5" right={<Badge tone={badge.tone}>{badge.label}</Badge>}>
      <p className="text-[14px] leading-6 text-ink">{known ? known.message : "自动更新的状态暂时读不到，过一会儿再刷新。现在仍然可以先暂停。"}</p>
      {pause && known?.state !== "paused" && (
        <p className="mt-1 text-[13px] text-amber-ink">
          已暂停：{pause.reason}（{bj(pause.at)}）。做完手上这一步，就不再装新版本。
        </p>
      )}
      {known?.note && <p className="mt-1 text-[13px] text-amber-ink">{known.note}</p>}
      {known && (
        <dl className="mt-4 space-y-2 text-[13px]">
          {rows.map(([name, value]) => (
            <div key={name} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5">
              <dt className="text-ink-3">{name}</dt>
              <dd className="min-w-0 break-words text-ink-2">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button size="sm" tone={action === "resume" ? "primary" : undefined} disabled={!canManage || busy} onClick={() => setOpen(true)}>
          {action === "resume" ? "恢复自动更新" : "暂停自动更新"}
        </Button>
        <span className="text-[12px] leading-5 text-ink-3">
          {!canManage
            ? "暂停和恢复由负责人操作。"
            : action === "pause"
              ? "暂停后，最迟 5 分钟起不再装新版本；已经在换的那一版会照常做完或退回。"
              : "恢复后，最迟 5 分钟起接着装签发过的新版本。"}
        </span>
      </div>
      <ReasonDialog
        open={open}
        title={action === "resume" ? "恢复自动更新" : "暂停自动更新"}
        description={action === "resume" ? "恢复后，签发过的新版本会在下一次检查时继续安装。" : "停在现在的版本，不再装新版本，直到你在这里恢复。"}
        confirmLabel={action === "resume" ? "确认恢复" : "确认暂停"}
        busy={busy}
        onClose={() => setOpen(false)}
        onSubmit={async (reason) => (await onAction({ action, reason })) !== null}
      />
    </Card>
  );
}
