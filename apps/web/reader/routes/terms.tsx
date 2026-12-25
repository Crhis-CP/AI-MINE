import { SITE } from "@amp/industry/site";
import { useTr } from "../i18n/index.ts";
import { pageMeta } from "../lib/seo.ts";
import { prepareCopy } from "../copy/site-copy.ts";
import copy from "@amp/industry/pages/terms.md?raw";
import { CopyPage, LegalFooterLinks } from "../copy/CopyPage.tsx";

const TERMS = prepareCopy(copy);

/** Shared caches may keep this page for five minutes. */
export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=600" };
}

export function meta() {
  return pageMeta({
    title: "使用规则",
    description: `本站网站、RSS、公开 API 与 MCP 的使用规则。`,
    descriptionEn: "Rules for using the AI-MINE website, RSS feeds, public API and MCP.",
    path: "/terms",
    image: "/og/pages/terms.png",
  });
}

export default function TermsPage() {
  const tr = useTr();
  return (
    <CopyPage
      doc={TERMS.doc}
      rendered={TERMS.rendered}
      eyebrow={SITE.name}
      footer={
        <LegalFooterLinks
          links={[
            { to: "/privacy", label: tr("隐私说明") },
            { to: "/agent", label: tr("Agent 接入页") },
          ]}
          note={`${tr("使用规则")} ${TERMS.doc.meta["版本"] ?? ""} · ${TERMS.doc.meta["修订日期"] ?? ""}`}
        />
      }
    />
  );
}
