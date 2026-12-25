// Explicit worker-side operations for the reviewed policy catalogue. Importing this file does nothing. Seeding never
// changes a source that production already has, so its settings and permission are brought up to the registry here.
//   list                                                  what production has of every entry, and what differs from the registry
//   permit --ids AR-007 [--dry-run]                       further hosts of the same publisher (needs the private_ops login: api container)
//   apply  --ids AR-001,CN-002 [--dry-run]                the registry's settings, once its list and newest document read with them
//   enable --country CN | --ids CN-002 [--limit N] [--dry-run]    collection, once its list and newest document read
//   disable --ids CN-002 [--dry-run]                      no more collection; what was archived and published stays
// Where a person made the last change, or switched the source off, it is left alone unless told --over-manual.
import { setTimeout as delay } from "node:timers/promises";
import { ALL_POLICY_SOURCES, type PolicySource, policySourceHosts } from "@amp/industry/policy-sources";
import { CrawlDeferred } from "@amp/backend/acquisition/pacing";
import { crawlFetch, withSourceCrawl } from "@amp/backend/acquisition/crawl";
import { audit, lastChangeOf } from "@amp/backend/identity/audit";
import { evaluateSourcePolicy, readCurrentSourcePolicy } from "@amp/backend/sources/permission-store";
import { saveSourcePolicy, updateSource } from "@amp/backend/admin/sources";
import { previewSource } from "@amp/backend/sources/preview";
import { requestSourcePreview, runSourcePreview } from "@amp/backend/admin/source-previews";
import { closeDb, sql, initializeDb } from "@amp/backend/db";
import { stableJson } from "@amp/backend/lib/ids";
import { sourceDateConfigHash } from "@amp/backend/sources/config-keys";
import { PolicyAutomationProfile } from "../modules/policy/backend/core/automation-profile.ts";
import { documentsOf, readOriginal } from "./policy-pilot-discover.ts";

class PolicySourceUsageError extends Error {}

const sourceId = (entry: PolicySource) => `policy-${entry.id.toLowerCase()}`;
type SavedSource = Parameters<typeof previewSource>[0] & { enabled: boolean; updated_at: Date };
type Config = SavedSource["config"];
export type PolicySourceSelection = { country?: string; ids?: string[]; limit?: number; dryRun?: boolean; overManual?: boolean };

export function selectPolicySources(entries: readonly PolicySource[], options: PolicySourceSelection) {
  if (Boolean(options.country) === Boolean(options.ids?.length)) throw new PolicySourceUsageError("请选择一个国家，或者明确指定信源编号");
  if (options.ids && (new Set(options.ids).size !== options.ids.length || options.ids.some((id) => !entries.some((entry) => entry.id === id))))
    throw new PolicySourceUsageError("信源编号重复或不在登记表中");
  const selected = entries.filter((entry) => (options.country ? entry.jurisdiction === options.country : options.ids!.includes(entry.id)));
  const limit = options.limit ?? selected.length;
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new PolicySourceUsageError("每批必须为1至10条；国家来源较多时请明确指定 --limit");
  if (options.ids && options.ids.length > 10) throw new PolicySourceUsageError("每批最多10条，请拆分明确编号清单");
  if (!selected.length) throw new PolicySourceUsageError("没有匹配的登记信源");
  return selected.slice(0, limit);
}

/** Settings by name, those of a group one by one: `policyProfile.extraction` says more than `policyProfile`. */
const settings = (config: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(config).flatMap(([key, value]) =>
      value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value).map(([name, inner]) => [`${key}.${name}`, inner]) : [[key, value]],
    ),
  );
/** What a stored source has otherwise than the registry. */
function differentSettings(stored: Config, registered: Config) {
  const before = settings(stored),
    after = settings(registered);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .sort()
    .filter((key) => stableJson(before[key] ?? null) !== stableJson(after[key] ?? null))
    .map((key) => ({ key, stored: before[key] ?? null, registered: after[key] ?? null }));
}
const hostsNotPermitted = async (entry: PolicySource) => {
  const permitted = (await readCurrentSourcePolicy(sourceId(entry)))?.scope.hosts ?? [];
  return policySourceHosts(entry).filter((host) => !permitted.includes(host));
};

export async function listPolicySources(entries: readonly PolicySource[] = ALL_POLICY_SOURCES) {
  const saved = await sql<(SavedSource & { health: string; last_ok_at: Date | null })[]>`
    SELECT id,kind,config,enabled,health,last_ok_at FROM sources WHERE lane='policy' ORDER BY id`;
  const listed = [];
  for (const entry of entries) {
    const row = saved.find(({ id }) => id === sourceId(entry));
    listed.push({
      id: entry.id,
      country: entry.jurisdiction,
      authority: entry.authority.zh,
      name: entry.name.zh,
      status: entry.status,
      hold: entry.hold,
      source: row ? { id: row.id, enabled: row.enabled, health: row.health, last_ok_at: row.last_ok_at } : null,
      behind:
        row && entry.collect
          ? { settings: differentSettings(row.config, entry.collect.config).map(({ key }) => key), hosts: await hostsNotPermitted(entry) }
          : null,
    });
  }
  return listed;
}

async function permittedVersion(id: string, url: string) {
  const policy = await readCurrentSourcePolicy(id);
  if (!policy) throw new Error("permission");
  for (const capability of ["fetch", "store_metadata", "process_locally"] as const) {
    const result = await evaluateSourcePolicy({
      source_id: id,
      lane: "policy",
      expected_permission_version: policy.permission_version,
      capability,
      resource: { url, document_type: null, attachment: false },
    });
    if (result.decision !== "allow") throw new Error("permission");
  }
  return policy.permission_version;
}

class PolicyPreviewDeferred extends Error {}
/** A site that is asked every half minute takes its three pages within this; a longer outage remains resumable instead of becoming an empty result. */
const PATIENCE_MS = 80_000;
async function waitForHost(reason: string, retryAt: Date, deadline: number) {
  const wait = Math.max(1, retryAt.getTime() - Date.now());
  if (reason !== "host_pacing" || Date.now() + wait > deadline) throw new PolicyPreviewDeferred(`现场试抓等待重试：${reason}；${retryAt.toISOString()}`);
  await delay(wait);
}
async function previewWithinBound(source: Parameters<typeof previewSource>[0]) {
  const deadline = Date.now() + PATIENCE_MS;
  for (;;) {
    const result = await previewSource(source);
    if (!("status" in result) || result.status !== "deferred") return result;
    await waitForHost(result.reason, new Date(result.retryAt), deadline);
  }
}

class NewestNotRead extends Error {}
/** The newest listed document, read as the archive will read it: a list alone does not show whether its pages still look as the registry says. */
async function readNewest(source: SavedSource, entry: PolicySource, items: readonly { url: string }[]) {
  const parsed = PolicyAutomationProfile.safeParse(source.config.policyProfile);
  if (!parsed.success) return null;
  const newest = documentsOf(items, entry, parsed.data)[0];
  if (!newest) throw new NewestNotRead("列表里没有一份能存档的文书页");
  const deadline = Date.now() + PATIENCE_MS;
  for (;;)
    try {
      const read = await withSourceCrawl(source as Parameters<typeof withSourceCrawl>[0], `preview-document:${source.id}`, () =>
        readOriginal(newest.url, entry, parsed.data, crawlFetch, 0),
      );
      if (!read.told) throw new NewestNotRead(`最新一份 ${newest.url} 没有取到：${read.status}`);
      // Its files are left out here, so whatever is missing is missing from its own text.
      if (read.reading.state !== "extracted") throw new NewestNotRead(`最新一份 ${newest.url} 的正文没有读通：${read.reading.gaps.join("；")}`);
      return { url: newest.url, told: read.told, chars: read.reading.chars, files: read.files.listed + read.files.pictures };
    } catch (error) {
      if (!(error instanceof CrawlDeferred)) throw error;
      await waitForHost(error.reason, error.retryAt, deadline);
    }
}

/** What the source gives with these settings, read now and within its permission. Unless it is a dry run, the preview is saved: a change needs it as proof. */
async function tryOut(source: SavedSource, config: Config, entry: PolicySource, actor: string, dryRun = false) {
  const requestUrl = String(config.feedUrl ?? config.url ?? config.listUrl ?? config.endpoint ?? ""),
    permissionVersion = await permittedVersion(source.id, requestUrl),
    changed = config !== source.config;
  const previewId = dryRun ? undefined : Number((await requestSourcePreview(source.id, changed ? { config } : {}, actor, { inline: true })).preview_id);
  const preview = previewId === undefined ? await previewWithinBound({ ...source, config }) : await runSourcePreview(String(previewId), previewWithinBound);
  if (!preview) throw new Error("现场预览结果缺失");
  if ((await permittedVersion(source.id, requestUrl)) !== permissionVersion) throw new Error("permission");
  const samples = preview.items.slice(0, 3).map(({ title, url, publishedAt }) => ({ title, url, publishedAt }));
  return {
    previewId,
    count: preview.count,
    samples,
    newest: preview.count ? await readNewest({ ...source, config }, entry, preview.items) : null,
  };
}
const refused = (error: unknown) =>
  error instanceof PolicyPreviewDeferred
    ? { status: "deferred", reason: error.message }
    : {
        status: "skipped",
        reason:
          error instanceof NewestNotRead
            ? error.message
            : error instanceof Error && error.message === "permission"
              ? "当前抓取或处理许可未允许"
              : "现场试抓或保存未完成，未覆盖人工修改",
      };

type Result = { id: string; status: string; reason?: string; [fact: string]: unknown };
const outcome = (results: Result[], done: readonly string[]) => ({ ok: results.every(({ status }) => done.includes(status)), results });
const savedSource = async (entry: PolicySource) =>
  (await sql<SavedSource[]>`SELECT * FROM sources WHERE id=${sourceId(entry)} AND lane='policy' AND archived_at IS NULL`)[0];
/** Whoever made a change last, where it was none of these scripts. */
const byHand = (edit: { actor: string; at: string } | null | undefined, did = "修改") =>
  edit && !/^(?:seed:policy-sources|policy-sources:[a-z]+)$/.test(edit.actor) ? `最近一次由 ${edit.actor} 在 ${edit.at} ${did}，核对后加 --over-manual` : null;

/** Names the registry's further hosts of the same publisher in a stored source's permission. What is denied there stays denied. */
export async function permitPolicyHosts(entries: readonly PolicySource[], options: PolicySourceSelection, actor = "policy-sources:permit") {
  const results: Result[] = [];
  for (const entry of selectPolicySources(entries, options)) {
    const id = sourceId(entry),
      current = (await savedSource(entry)) ? await readCurrentSourcePolicy(id) : null,
      hosts = current ? await hostsNotPermitted(entry) : [];
    if (!current) {
      results.push({ id: entry.id, status: "skipped", reason: "法规信源尚未初始化" });
      continue;
    }
    if (!hosts.length) {
      results.push({ id: entry.id, status: "unchanged" });
      continue;
    }
    const manual = byHand({ actor: current.reviewed_by, at: current.reviewed_at });
    if (manual && !options.overManual) {
      results.push({ id: entry.id, status: "skipped", reason: `许可${manual}`, hosts });
      continue;
    }
    if (!options.dryRun)
      await saveSourcePolicy(
        id,
        {
          expectedVersion: current.permission_version,
          policy: {
            ...current,
            scope: { ...current.scope, hosts: [...current.scope.hosts, ...hosts] },
            evidence: [
              ...current.evidence,
              {
                kind: "owner_declared",
                url: entry.entry,
                checked_at: new Date().toISOString(),
                valid_until: null,
                basis_zh: "负责人确认的同一官方来源的另一主机，附件或公开原件在此（登记表 other_hosts）",
                capabilities: Object.entries(current.permissions).flatMap(([capability, decision]) => (decision === "allow" ? [capability] : [])),
                scope: { ...current.scope, hosts },
              },
            ],
          },
          reason: "登记表给同一官方来源补列的主机",
        },
        actor,
      );
    results.push({ id: entry.id, status: options.dryRun ? "would_permit" : "permitted", hosts });
  }
  return outcome(results, ["permitted", "would_permit", "unchanged"]);
}

/** Replaces a stored source's settings by the registry's, enabled or not, once its list and newest document read with them. */
export async function applyPolicySettings(entries: readonly PolicySource[], options: PolicySourceSelection, actor = "policy-sources:apply") {
  const results: Result[] = [];
  for (const entry of selectPolicySources(entries, options)) {
    const source = await savedSource(entry),
      skip = (reason: string, facts = {}) => results.push({ id: entry.id, status: "skipped", reason, ...facts });
    if (!source) {
      skip("法规信源尚未初始化");
      continue;
    }
    if (entry.collect?.kind !== source.kind) {
      skip("登记表没有采集配置，或采集方式已经不同，不能就地更换");
      continue;
    }
    const { config } = entry.collect,
      changes = differentSettings(source.config, config),
      hosts = await hostsNotPermitted(entry);
    if (hosts.length) {
      skip(`许可还没有列入 ${hosts.join("、")}，先运行 permit`);
      continue;
    }
    if (!changes.length) {
      results.push({ id: entry.id, status: "unchanged" });
      continue;
    }
    const [edit] = await sql<{ actor: string; at: Date }[]>`
      SELECT actor,created_at AS at FROM sources.source_config_activations WHERE source_id=${source.id} ORDER BY id DESC LIMIT 1`;
    const manual = byHand(edit && { actor: edit.actor, at: edit.at.toISOString() });
    if (manual && !options.overManual) {
      skip(`采集配置${manual}`, { changes });
      continue;
    }
    try {
      const { previewId, ...seen } = await tryOut(source, config, entry, actor, options.dryRun);
      if (!seen.count) {
        skip("按登记表的配置现场试抓没有取得条目", { changes });
        continue;
      }
      if (previewId !== undefined) {
        const [preview] = await sql<{ draft_id: number }[]>`SELECT draft_id FROM sources.source_previews WHERE id=${previewId}`;
        await updateSource(
          source.id,
          {
            patch: {},
            version: new Date(source.updated_at).toISOString(),
            config_command: "activate_draft",
            draft_id: preview!.draft_id,
            preview_id: previewId,
            reason: "换成登记表现在的采集配置，现场试抓和最新一份文书都已读通",
          },
          actor,
        );
      }
      results.push({
        id: entry.id,
        status: options.dryRun ? "would_apply" : "applied",
        ...(sourceDateConfigHash(source.kind, source.config) === sourceDateConfigHash(source.kind, config)
          ? {}
          : { dates: "读公布日期的设置变了：已经不在列表上的旧文书会变成“日期待核实”" }),
        changes,
        ...seen,
      });
    } catch (error) {
      results.push({ id: entry.id, ...refused(error), changes });
    }
  }
  return outcome(results, ["applied", "would_apply", "unchanged"]);
}

export async function enablePolicySources(entries: readonly PolicySource[], options: PolicySourceSelection, actor = "policy-sources:enable") {
  const results: Result[] = [];
  for (const entry of selectPolicySources(entries, options)) {
    const skip = (reason: string, facts = {}) => results.push({ id: entry.id, status: "skipped", reason, ...facts });
    if (entry.hold || entry.status !== "ready") {
      skip(entry.hold ?? `状态为${entry.status}，本批不启用`);
      continue;
    }
    const source = await savedSource(entry);
    if (!source) {
      skip("法规信源尚未初始化");
      continue;
    }
    if (source.enabled) {
      skip("已启用");
      continue;
    }
    const switched = await lastChangeOf(`source:${source.id}`, "enabled"),
      manual = byHand(switched && { actor: switched.actor, at: switched.at.toISOString() }, "停用");
    if (manual && !options.overManual) {
      skip(`信源${manual}`);
      continue;
    }
    if (source.kind !== entry.collect?.kind || differentSettings(source.config, entry.collect.config).length || (await hostsNotPermitted(entry)).length) {
      skip("采集配置或许可的主机与登记表不同，先用 list 核对，再运行 permit、apply");
      continue;
    }
    try {
      const { previewId, ...seen } = await tryOut(source, source.config, entry, actor, options.dryRun);
      if (!options.dryRun) await audit(actor, "source.preview", `source:${source.id}`, null, null, { count: seen.count, samples: seen.samples });
      if (!seen.count) {
        skip("现场试抓没有取得条目", seen);
        continue;
      }
      if (!options.dryRun)
        await updateSource(
          source.id,
          {
            patch: { enabled: true },
            preview_id: previewId,
            version: new Date(source.updated_at).toISOString(),
            reason: "法规信源按批准清单分批启用，现场试抓通过",
          },
          actor,
        );
      results.push({ id: entry.id, status: options.dryRun ? "would_enable" : "enabled", ...seen });
    } catch (error) {
      results.push({ id: entry.id, ...refused(error) });
    }
  }
  return outcome(results, ["enabled", "would_enable"]);
}

/** Stops collecting from sources. What was archived and published of them stays. */
export async function disablePolicySources(entries: readonly PolicySource[], options: PolicySourceSelection, actor = "policy-sources:disable") {
  const results: Result[] = [];
  for (const entry of selectPolicySources(entries, options)) {
    const source = await savedSource(entry);
    if (!source) {
      results.push({ id: entry.id, status: "skipped", reason: "法规信源尚未初始化" });
      continue;
    }
    if (!source.enabled) {
      results.push({ id: entry.id, status: "unchanged" });
      continue;
    }
    if (!options.dryRun)
      await updateSource(
        source.id,
        { patch: { enabled: false }, version: new Date(source.updated_at).toISOString(), reason: "法规信源按批停用，已存档和已公开的不变" },
        actor,
      );
    results.push({ id: entry.id, status: options.dryRun ? "would_disable" : "disabled" });
  }
  return outcome(results, ["disabled", "would_disable", "unchanged"]);
}

const COMMANDS = {
  permit: { run: permitPolicyHosts, login: "private-api", says: "许可补上登记表列出的主机" },
  apply: { run: applyPolicySettings, login: "worker", says: "列表和最新一份文书读通后，才换成登记表的采集配置" },
  enable: { run: enablePolicySources, login: "worker", says: "每6小时检查一次；列表和最新一份文书读通后才启用" },
  disable: { run: disablePolicySources, login: "worker", says: "不再取新文书，已存档和已公开的不变" },
} as const;
const isCommand = (value: string | undefined): value is keyof typeof COMMANDS => value !== undefined && Object.hasOwn(COMMANDS, value);

export function parsePolicySourceArgs(args: string[]): { command: "list" | keyof typeof COMMANDS; options: PolicySourceSelection } {
  const [command, ...flags] = args;
  if (command !== "list" && !isCommand(command))
    throw new PolicySourceUsageError(
      "用法：list，或 permit / apply / enable / disable，加 --country CN / --ids CN-002,CN-004 [--limit N] [--dry-run]；disable 以外另可加 --over-manual",
    );
  const options: PolicySourceSelection = {};
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    if (flag === "--dry-run" || (flag === "--over-manual" && command !== "disable")) {
      const name = flag === "--dry-run" ? "dryRun" : "overManual";
      if (options[name]) throw new PolicySourceUsageError("参数重复");
      options[name] = true;
      continue;
    }
    if (!["--country", "--ids", "--limit"].includes(flag!)) throw new PolicySourceUsageError("未知参数");
    const value = flags[++i];
    if (!value || value.startsWith("--")) throw new PolicySourceUsageError("参数缺少值");
    if (flag === "--country") {
      if (options.country) throw new PolicySourceUsageError("参数重复");
      options.country = value;
    }
    if (flag === "--ids") {
      if (options.ids) throw new PolicySourceUsageError("参数重复");
      options.ids = value.split(",");
    }
    if (flag === "--limit") {
      if (options.limit !== undefined || !/^\d+$/.test(value)) throw new PolicySourceUsageError("条数必须为整数且不能重复");
      options.limit = Number(value);
    }
  }
  if (command === "list" && flags.length) throw new PolicySourceUsageError("list不接受其他参数");
  return { command, options };
}

if (import.meta.main) {
  try {
    const { command, options } = parsePolicySourceArgs(process.argv.slice(2));
    if (command === "list") {
      await initializeDb("worker");
      console.log(JSON.stringify(await listPolicySources(), null, 2));
    } else {
      const { run, login, says } = COMMANDS[command];
      console.log(`本批清单（${says}）：`);
      for (const entry of selectPolicySources(ALL_POLICY_SOURCES, options))
        console.log(`${entry.id} ${entry.jurisdiction} ${entry.authority.zh} · ${entry.name.zh}`);
      await initializeDb(login);
      const result = await run(ALL_POLICY_SOURCES, options);
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof PolicySourceUsageError ? error.message : "法规信源操作未完成，请检查数据库连接或现有配置");
    process.exitCode = 1;
  } finally {
    await closeDb();
  }
}
