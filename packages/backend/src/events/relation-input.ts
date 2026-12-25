// The originals behind a comparison, held to the revisions they had when it was planned.
import { newsRelationJurisdictions, readConfirmedGroupingItems } from "../publication/items.ts";
import { newsRelationMaterials } from "../content/materials.ts";
import { prepareNewsFallback } from "../providers/news-fallback.ts";
import { shutdownSignal } from "../jobs/queue.ts";
import { GROUP_BODY_CHARS, type ReportView } from "./relate.ts";

export async function relationInput(reports: ReportView[], system: string, render: () => string, checkContext?: () => Promise<void>) {
  const ids = [...new Set(reports.map((r) => r.articleId).filter((id): id is string => !!id))];
  if (reports.some((report) => !report.articleId)) throw new Error("事件裁决缺少双方原材料身份");
  const read = async () => {
    await checkContext?.();
    const originals = await newsRelationMaterials(ids);
    const jurisdictions = await newsRelationJurisdictions(originals);
    const reading = reports.filter((r) => r.publicationRevision !== undefined);
    const selected = reading.length ? await readConfirmedGroupingItems(reading.map((r) => r.articleId!)) : [];
    for (const r of reading) {
      const current = selected.find((p) => p.article_id === r.articleId);
      if (!current || current.publication_revision !== r.publicationRevision || current.material_revision !== r.revision)
        throw new Error("已公开精选背景已变化，须重新判断");
    }
    return originals.map((m) => ({
      ...m,
      jurisdiction: jurisdictions.find((j) => j.id === m.id)?.jurisdiction ?? null,
      ...(selected.some((p) => p.article_id === m.id) ? { publication: selected.find((p) => p.article_id === m.id) } : {}),
    }));
  };
  const initial = await read();
  for (const report of reports) {
    const material = initial.find((m) => m.id === report.articleId);
    if (!material) throw new Error("事件原材料已缺失");
    if (report.revision !== undefined && report.revision !== material.revision) throw new Error("事件原材料已修订，须重新读取候选");
    report.revision = material.revision;
    report.dateVersion = material.source_date_version;
    report.at = material.published_at;
    report.sourceTimeLabel = material.source_time_label;
    report.originalText = material.original_text.slice(0, GROUP_BODY_CHARS);
    report.jurisdiction = material.jurisdiction;
  }
  const user = render();
  const permit = await prepareNewsFallback({ root: shutdownSignal.signal, expected: initial, current: read, articles: initial });
  if (!permit) throw new Error("事件原材料处理许可未证明");
  return { user, fallbackPermit: permit({ system, user }) };
}
