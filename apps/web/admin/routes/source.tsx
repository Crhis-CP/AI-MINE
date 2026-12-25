import { schemas as privateSchemas } from "@amp/contracts/http/private";
import type { z } from "zod";
import { SITE } from "@amp/industry/site";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { Route } from "./+types/source";
import { adminGet } from "../lib/admin.server.ts";
import { useAdminAction } from "../parts/action.ts";
import { bj, bjSource, duration, num } from "../parts/format.ts";
import { HEALTH_LABEL, KIND_LABEL, MODE_LABEL, TIER_LABEL, VISIBILITY_LABEL } from "../parts/labels.ts";
import {
  AdminPage,
  Badge,
  Button,
  Card,
  DataTable,
  Dot,
  Empty,
  Field,
  healthTone,
  Input,
  Json,
  KV,
  ReasonDialog,
  Select,
  Stat,
  Textarea,
  Time,
} from "../parts/ui.tsx";

type Source = z.infer<typeof privateSchemas.SourceRecord>;
type Detail = z.infer<typeof privateSchemas.SourceDetailResponse>;

export function SourceWaitRecord({ detail }: { detail: Detail["runs"][number]["detail"] }) {
  if (detail?.state !== "deferred") return null;
  const reasons: Record<string, string> = {
    host_pacing: "等待正常访问间隔",
    robots_unavailable: "等待取得源站访问规则",
    transport_unavailable: "等待源站连接恢复",
    "HTTP 429": "等待源站请求限流结束",
    "HTTP 503": "等待源站服务恢复",
    source_reader_pending: "等待读取服务返回结果",
    directory_continuation: "等待继续读取目录",
    directory_restart_pending: "等待重新核对目录",
  };
  const reason = typeof detail.reason === "string" ? detail.reason : "";
  return (
    <p className="mt-1 text-[12px] text-ink-3">
      {Object.hasOwn(reasons, reason) ? reasons[reason] : "等待后续采集"}；
      {typeof detail.retryAt === "string" && Number.isFinite(Date.parse(detail.retryAt))
        ? `该次计划于 ${bj(detail.retryAt, true)} 重试。`
        : "该次重试时间未记录。"}
      此为历史记录，不代表当前采集状态。
    </p>
  );
}

interface Preview {
  status?: "deferred" | "queued" | "running" | "succeeded" | "failed";
  preview_id?: number;
  error?: string;
  retryAt?: string;
  reason?: string;
  ms: number;
  count: number;
  items: Array<{ title: string; url: string; publishedAt: string | null; excerpt: string }>;
}

type PreviewInfo = {
  draft: { id: number } | null;
  previews: Array<{ id: number; draft_id: number | null; status: NonNullable<Preview["status"]>; result: Preview | null; error: string | null }>;
};
const shownOf = ({ id, status, result, error }: PreviewInfo["previews"][number]): Preview => ({
  ms: 0,
  count: 0,
  items: [],
  ...result,
  preview_id: id,
  status,
  error: error ?? undefined,
});
const unfinished = (status: Preview["status"]) => status === "queued" || status === "running";

export async function loader({ request, params }: Route.LoaderArgs) {
  const response = await adminGet<Detail>(request, `/api/admin/sources/${encodeURIComponent(params.id)}`);
  const previewInfo = await adminGet<PreviewInfo>(request, `/api/admin/sources/${encodeURIComponent(params.id)}/preview`);
  return { ...privateSchemas.SourceDetailResponse.parse(response), previewInfo };
}

export const meta: Route.MetaFunction = ({ loaderData }) => [{ title: `${loaderData?.source.name ?? "信源"} · ${SITE.name} 后台` }];

type Draft = Pick<
  Source,
  "name" | "interval_minutes" | "tier" | "participation_mode" | "first_party" | "owner_entity_id" | "site_fulltext" | "syndicate_fulltext"
> & { tags: string; config: string };

function draftOf(s: Source): Draft {
  return {
    name: s.name,
    interval_minutes: s.interval_minutes,
    tier: s.tier,
    participation_mode: s.participation_mode,
    first_party: s.first_party,
    owner_entity_id: s.owner_entity_id,
    site_fulltext: s.site_fulltext,
    syndicate_fulltext: s.syndicate_fulltext,
    tags: s.tags.join(", "),
    config: JSON.stringify(s.config, null, 2),
  };
}

export default function SourceDetail({ loaderData }: Route.ComponentProps) {
  const { source: s, runs, items, stats, history } = loaderData;
  const { run, pending } = useAdminAction();
  const [draft, setDraft] = useState<Draft>(() => draftOf(s));
  const [draftFor, setDraftFor] = useState(s.updated_at);
  const [preview, setPreview] = useState<Preview | null>(() => {
    const latest = loaderData.previewInfo.previews.find((p) => String(p.draft_id ?? "") === String(loaderData.previewInfo.draft?.id ?? ""));
    return latest ? shownOf(latest) : null;
  });
  /** The preview whose result is still to come: another object for each time it is asked for. */
  const [awaited, setAwaited] = useState(preview?.preview_id && unfinished(preview.status) ? { id: preview.preview_id } : null);
  const [pendingDraft, setPendingDraft] = useState<number | null>(loaderData.previewInfo.draft?.id ?? null);
  const [dialog, setDialog] = useState<null | "save" | "toggle" | "archive">(null);
  const [archiveConfirmed, setArchiveConfirmed] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  if (draftFor !== s.updated_at) {
    // The source changed (our own save or someone else's): start from the saved state.
    setDraft(draftOf(s));
    setDraftFor(s.updated_at);
  }
  const base = `/api/admin/sources/${encodeURIComponent(s.id)}`;
  useEffect(() => {
    if (!awaited) return;
    const leaving = new AbortController();
    const follow = async () => {
      for (let i = 0; i < 120; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const response = await fetch(`${base}/preview`, { credentials: "same-origin", cache: "no-store", signal: leaving.signal });
        if (!response.ok) return;
        const now = ((await response.json()) as PreviewInfo).previews.find((p) => p.id === awaited.id);
        if (now && unfinished(now.status)) continue;
        if (now && !leaving.signal.aborted) setPreview(shownOf(now));
        return;
      }
    };
    follow().catch(() => {});
    return () => leaving.abort();
  }, [awaited, base]);

  const patch = (): Record<string, unknown> | null => {
    let config: unknown;
    try {
      config = JSON.parse(draft.config);
      setConfigError(null);
    } catch (e) {
      setConfigError(`配置不是合法 JSON：${(e as Error).message}`);
      return null;
    }
    const next: Record<string, unknown> = {
      ...draft,
      tags: draft.tags
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean),
      config,
      interval_minutes: Number(draft.interval_minutes),
      owner_entity_id: draft.owner_entity_id || null,
    };
    const before = draftOf(s) as Record<string, unknown>;
    const changed: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(next)) {
      const was = k === "tags" ? s.tags : k === "config" ? s.config : before[k];
      if (JSON.stringify(v) !== JSON.stringify(was)) changed[k] = v;
    }
    return changed;
  };
  const changes = (() => {
    try {
      return Object.keys(patchPreview(draft, s)).length;
    } catch {
      return 1;
    }
  })();

  return (
    <AdminPage
      title={
        <span className="flex flex-wrap items-center gap-2">
          {s.name}
          <Badge>{s.archived_at ? "已归档" : s.enabled ? "已启用" : "已暂停"}</Badge>
          <Badge>{KIND_LABEL[s.kind] ?? s.kind}</Badge>
          <Badge tone={s.participation_mode === "editorial" ? "accent" : "muted"}>{MODE_LABEL[s.participation_mode]}</Badge>
        </span>
      }
      subtitle={<span className="font-mono text-[12px]">{s.id}</span>}
      actions={
        <>
          <Button
            disabled={!!s.archived_at}
            busy={pending === "preview"}
            onClick={async () => {
              const r = await run<Preview>("POST", `${base}/preview`, pendingDraft ? { draft_id: pendingDraft } : {}, { label: "preview", revalidate: false });
              if (!r) return;
              setPreview(r);
              setAwaited(r.preview_id && unfinished(r.status) ? { id: r.preview_id } : null);
            }}
          >
            预览抓取
          </Button>
          {pendingDraft && (
            <Button
              disabled={!!s.archived_at || preview?.status !== "succeeded"}
              onClick={() =>
                run(
                  "PATCH",
                  base,
                  {
                    patch: {},
                    version: new Date(s.updated_at).toISOString(),
                    config_command: "activate_draft",
                    draft_id: pendingDraft,
                    preview_id: preview?.preview_id,
                  },
                  { success: "已切换到通过预览的配置" },
                )
              }
            >
              应用配置草稿
            </Button>
          )}
          <Button
            disabled={!!s.archived_at}
            busy={pending === "fetch"}
            onClick={() => run("POST", `${base}/fetch`, {}, { label: "fetch", success: "已加入采集队列" })}
          >
            立即采集
          </Button>
          <Button disabled={!!s.archived_at} tone={s.enabled ? "danger" : "primary"} onClick={() => setDialog("toggle")}>
            {s.enabled ? "暂停" : "恢复"}
          </Button>
          <Button
            disabled={!!s.archived_at}
            tone="danger"
            onClick={() => {
              setArchiveConfirmed(false);
              setDialog("archive");
            }}
          >
            归档
          </Button>
        </>
      }
    >
      {s.archived_at && <p className="mb-5 text-ink-2">信源已归档，停止采集并保留已公开内容。归档不能撤销，如需再次采集请重新添加。</p>}
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat
          label="最近已有采集结果"
          value={
            <span className="inline-flex items-center gap-2 text-[18px]">
              <Dot tone={s.enabled ? healthTone(s.health) : "muted"} />
              {HEALTH_LABEL[s.health] ?? s.health}
            </span>
          }
          hint={s.fail_count ? `连续失败 ${s.fail_count} 次` : `上次成功 ${s.last_ok_at ? bj(s.last_ok_at) : "—"}`}
        />
        <Stat label="累计条目" value={num(stats.total)} />
        <Stat label="近 7 天" value={num(stats.last7d)} />
        <Stat label="入选精选" value={num(stats.selected)} />
      </div>
      {s.last_error && s.health !== "ok" && (
        <div className="mb-5 rounded-card bg-hot-soft px-4 py-3 text-[13px] text-hot ring-1 ring-hot/20">{s.last_error}</div>
      )}

      {preview && (
        <Card
          className="mb-5"
          title={preview.status === "deferred" ? "预览等待中（未入库）" : `预览：${preview.count} 条（${preview.ms}ms，未入库）`}
          right={
            <button type="button" onClick={() => setPreview(null)}>
              收起
            </button>
          }
        >
          {unfinished(preview.status) ? (
            <p>预览已排队，结果由采集进程返回；可以稍后刷新查看。</p>
          ) : preview.status === "failed" ? (
            <p>{preview.error ?? "预览失败，当前配置不能启用"}</p>
          ) : preview.status === "deferred" ? (
            <Empty>
              {preview.reason === "source_reader_pending"
                ? "本次来源读取尚待确认，已保留进度。"
                : preview.reason === "robots_unavailable"
                  ? "暂时无法核实网站抓取规则，本次未读取内容。"
                  : "正在等待来源网站允许的抓取时段。"}
              {preview.retryAt ? `可在 ${bj(preview.retryAt)} 后再次预览。` : "请稍后再试。"}
            </Empty>
          ) : preview.items.length ? (
            <ul className="space-y-2.5">
              {preview.items.map((i) => (
                <li key={i.url} className="text-[13px]">
                  <a href={i.url} target="_blank" rel="noreferrer" className="font-medium text-ink hover:text-accent">
                    {i.title}
                  </a>
                  <div className="text-[12px] text-ink-4">
                    {i.publishedAt ? bjSource(i.publishedAt, true) : "无发布时间"} · {i.url}
                  </div>
                  {i.excerpt && <div className="mt-0.5 line-clamp-2 text-[12.5px] text-ink-3">{i.excerpt}</div>}
                </li>
              ))}
            </ul>
          ) : (
            <Empty>没有抓到条目。检查地址、选择器或登录要求。</Empty>
          )}
        </Card>
      )}

      <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
        <div className="space-y-5">
          <Card title="来源用途许可">
            {loaderData.permission ? (
              <>
                <p className="text-[13px] text-ink-2">
                  版本 {loaderData.permission.permission_version} · {loaderData.permission.licence_label_zh}
                </p>
                <p className="text-[13px] text-ink-2">已有禁止或未知用途不会因重新勾选旧全文开关恢复；正式权限放宽编辑尚未开放。</p>
                <Json
                  value={{
                    permissions: loaderData.permission.permissions,
                    scope: loaderData.permission.scope,
                    attachments_in_scope: loaderData.permission.attachments_in_scope,
                    reviewed_by: loaderData.permission.reviewed_by,
                    reviewed_at: loaderData.permission.reviewed_at,
                    expires_at: loaderData.permission.expires_at,
                  }}
                />
              </>
            ) : (
              <Empty>尚无用途许可记录；此来源不会因缺记录自动获得许可。</Empty>
            )}
          </Card>
          <Card title="设置" right={<span>版本 {bj(s.updated_at, true)}</span>}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="名称">
                <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </Field>
              <Field label="采集间隔（分钟）">
                <Input
                  type="number"
                  min={1}
                  max={1440}
                  value={draft.interval_minutes}
                  onChange={(e) => setDraft({ ...draft, interval_minutes: Number(e.target.value) })}
                />
              </Field>
              <Field label="参与方式" hint="氛围只作热点讨论证据，不单独成为内容">
                <Select
                  value={draft.participation_mode}
                  onChange={(e) => setDraft({ ...draft, participation_mode: privateSchemas.SourceRecord.shape.participation_mode.parse(e.target.value) })}
                >
                  {Object.entries(MODE_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="等级">
                <Select value={draft.tier} onChange={(e) => setDraft({ ...draft, tier: privateSchemas.SourceRecord.shape.tier.parse(e.target.value) })}>
                  {Object.entries(TIER_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="所属机构标识" hint="同一机构的不同入口使用同一个标识，热点只计一次；不清楚时留空。">
                <Input value={draft.owner_entity_id ?? ""} onChange={(e) => setDraft({ ...draft, owner_entity_id: e.target.value })} />
              </Field>
              <Field label="标签（逗号分隔）">
                <Input value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} />
              </Field>
              <div className="flex flex-col justify-end gap-2 text-[13px] text-ink-2">
                {(
                  [
                    ["first_party", "一手信源（官方账号或官网）"],
                    ["site_fulltext", "站内可展示全文"],
                    ["syndicate_fulltext", "对外接口可带全文"],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k} className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--accent)]"
                      checked={draft[k]}
                      onChange={(e) => setDraft({ ...draft, [k]: e.target.checked })}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
            <div className="mt-4">
              <Field label="采集配置（JSON）">
                <Textarea
                  className="font-mono !text-[12px]"
                  rows={Math.min(18, draft.config.split("\n").length + 1)}
                  value={draft.config}
                  onChange={(e) => setDraft({ ...draft, config: e.target.value })}
                  spellCheck={false}
                />
              </Field>
              {configError && <div className="mt-1 text-[12.5px] text-hot">{configError}</div>}
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              {changes > 0 && <span className="text-[12.5px] text-ink-3">{changes} 项改动未保存</span>}
              <Button tone="ghost" disabled={!!s.archived_at || !changes} onClick={() => setDraft(draftOf(s))}>
                还原
              </Button>
              <Button tone="primary" disabled={!!s.archived_at || !changes} onClick={() => patch() && setDialog("save")}>
                保存
              </Button>
            </div>
          </Card>

          <Card title="最近条目" pad={false}>
            <DataTable
              rows={items}
              rowKey={(r) => r.id}
              empty="还没有采集到内容"
              columns={[
                {
                  key: "t",
                  label: "标题",
                  render: (r) => (
                    <Link to={`/admin/content/${r.id}`} className="line-clamp-2 min-w-[260px] text-ink hover:text-accent">
                      {r.title_zh || r.title}
                    </Link>
                  ),
                },
                {
                  key: "s",
                  label: "状态",
                  render: (r) => (
                    <span className="flex gap-1">
                      {r.selected && <Badge tone="accent">精选</Badge>}
                      {r.visibility && r.visibility !== "public" && <Badge tone="warn">{VISIBILITY_LABEL[r.visibility]}</Badge>}
                      <Badge>{r.processing_state}</Badge>
                    </span>
                  ),
                },
                { key: "d", label: "发现", render: (r) => <Time at={r.discovered_at} /> },
              ]}
            />
          </Card>
        </div>

        <div className="space-y-5">
          <Card title="状态">
            <p className="mb-3 text-[12px] text-ink-3">以下时间与结果来自已有记录；是否已恢复请核对后续采集结果。</p>
            <KV
              items={[
                ["上次抓取", s.last_fetch_at ? bj(s.last_fetch_at, true) : null],
                ["上次成功", s.last_ok_at ? bj(s.last_ok_at, true) : null],
                ["下次抓取", s.next_fetch_at ? bj(s.next_fetch_at, true) : null],
                ["创建", bj(s.created_at, true)],
              ]}
            />
            {s.cursor && (
              <div className="mt-3">
                <Json value={s.cursor} label="游标" />
              </div>
            )}
          </Card>
          <Card title="采集记录" pad={false}>
            <DataTable
              dense
              rows={runs}
              rowKey={(r) => r.id}
              empty="还没有采集记录"
              columns={[
                { key: "at", label: "时间", render: (r) => <span className="num whitespace-nowrap">{bj(r.started_at)}</span> },
                {
                  key: "st",
                  label: "结果",
                  render: (r) => (
                    <div>
                      <span className="inline-flex gap-1">
                        <Badge tone={r.status === "ok" ? "ok" : r.status === "failed" ? "bad" : "muted"} title={r.error ?? undefined}>
                          {r.status === "skipped" && r.detail?.state === "deferred" ? "该次等待" : r.status}
                        </Badge>
                        {!!r.detail?.dropped && (
                          <Badge tone="bad" title="有一段更早的帖子没能读完，其中的内容可能漏采">
                            可能漏采
                          </Badge>
                        )}
                        {!r.detail?.dropped && !!r.detail?.backlog && (
                          <Badge tone="warn" title="帖子多于一轮能读的页数，余下的在后面几轮接着读">
                            续读 {r.detail.backlog} 段
                          </Badge>
                        )}
                      </span>
                      {r.status === "skipped" && <SourceWaitRecord detail={r.detail} />}
                    </div>
                  ),
                },
                { key: "n", label: "发现/新增", align: "right", render: (r) => `${r.found_count ?? "—"}/${r.new_count ?? "—"}` },
                { key: "ms", label: "耗时", align: "right", render: (r) => duration(r.started_at, r.finished_at) },
              ]}
            />
          </Card>
          <Card title="修改记录">
            {history.length ? (
              <ul className="space-y-3 text-[12.5px]">
                {history.map((h, i) => (
                  <li key={i}>
                    <div className="text-ink-2">
                      <span className="font-medium">{h.action}</span> · {h.actor} · {bj(h.created_at)}
                    </div>
                    {h.reason && <div className="text-ink-3">{h.reason}</div>}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>没有人工修改</Empty>
            )}
          </Card>
        </div>
      </div>

      <ReasonDialog
        open={dialog === "archive"}
        title="归档这个信源"
        danger
        confirmLabel="确认归档"
        busy={pending === "archive"}
        description={`${s.name}（${s.id}），保留已有 ${stats.total} 条材料及公开内容。归档后停止采集，不能撤销；如需再次采集请重新添加。`}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          if (!archiveConfirmed) return false;
          return (
            (await run(
              "POST",
              `${base}/archive`,
              { version: new Date(s.updated_at).toISOString(), reason, high_risk_confirmed: true },
              { label: "archive", success: "信源已归档，已公开内容保留" },
            )) !== null
          );
        }}
      >
        <label className="mt-3 flex gap-2">
          <input type="checkbox" required checked={archiveConfirmed} onChange={(e) => setArchiveConfirmed(e.target.checked)} />
          我已了解归档不能撤销及停止采集的后果
        </label>
      </ReasonDialog>
      <ReasonDialog
        open={dialog === "save"}
        title="保存信源设置"
        description={`将修改：${Object.keys(patchPreview(draft, s)).join("、") || "无"}`}
        busy={pending === "save"}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          const p = patch();
          if (!p) return false;
          const r = await run<{ pending_config?: boolean; draft?: { id: number } }>(
            "PATCH",
            base,
            { patch: p, version: new Date(s.updated_at).toISOString(), reason },
            { label: "save", success: "已保存" },
          );
          if (r?.pending_config && r.draft) {
            setPendingDraft(r.draft.id);
            setPreview(null);
            setAwaited(null);
          }
          return r !== null;
        }}
      />
      <ReasonDialog
        open={dialog === "toggle"}
        title={s.enabled ? "暂停这个信源" : "恢复这个信源"}
        description={s.enabled ? "暂停后不再采集，已有内容和历史保留。" : "恢复后会立即排队采集一次。"}
        danger={s.enabled}
        confirmLabel={s.enabled ? "暂停" : "恢复"}
        busy={pending === "toggle"}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          const r = await run(
            "PATCH",
            base,
            { patch: { enabled: !s.enabled }, version: new Date(s.updated_at).toISOString(), reason },
            { label: "toggle", success: s.enabled ? "已暂停" : "已恢复" },
          );
          return r !== null;
        }}
      />
    </AdminPage>
  );
}

/** Field names that differ from the saved source (for the confirmation text). */
function patchPreview(draft: Draft, s: Source): Record<string, true> {
  const out: Record<string, true> = {};
  const saved = draftOf(s);
  for (const k of Object.keys(draft) as Array<keyof Draft>) {
    if (k === "config") {
      try {
        if (JSON.stringify(JSON.parse(draft.config)) !== JSON.stringify(s.config)) out.config = true;
      } catch {
        out.config = true;
      }
    } else if (String(draft[k] ?? "") !== String(saved[k] ?? "")) out[k] = true;
  }
  return out;
}
