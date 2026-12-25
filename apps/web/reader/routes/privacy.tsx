import { useLocation } from "react-router";
import source from "@amp/industry/pages/privacy.md?raw";
import { CopyPage } from "../copy/CopyPage.tsx";
import { readStatement } from "../copy/markdown.ts";
import { copyWords } from "../copy/words.ts";
import { localeOf } from "../i18n/locale.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import type { Route } from "./+types/privacy";

const PRIVACY = readStatement(source, siteAddress());

/** Shared caches may keep this page for five minutes. */
export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=600" };
}

export function meta({ location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  return pageMeta({ base: siteAddress(), locale, ...copyWords(locale).privacy, path: "/privacy", image: "/og/pages/privacy.png" });
}

export default function PrivacyPage() {
  const words = copyWords(localeOf(useLocation().pathname));
  return (
    <CopyPage
      doc={PRIVACY}
      english={words.privacy.sent}
      links={[
        { to: "/terms", label: words.terms.title },
        { to: "/feedback", label: words.feedbackPage },
      ]}
    />
  );
}
