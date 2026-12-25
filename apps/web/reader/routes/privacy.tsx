import { useLocation } from "react-router";
import source from "@amp/industry/pages/privacy.md?raw";
import { fiveMinuteHeaders } from "../../shared/api.server.ts";
import { CopyPage } from "../copy/CopyPage.tsx";
import { readStatement } from "../copy/markdown.ts";
import { copyWords } from "../copy/words.ts";
import { localeOf } from "../i18n/locale.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import type { Route } from "./+types/privacy";

const PRIVACY = readStatement(source, siteAddress());

export const headers = fiveMinuteHeaders;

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
