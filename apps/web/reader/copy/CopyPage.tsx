// The terms and the privacy notice, read like articles: the text in one column, its parts beside it on a wide screen.
import { useLocation } from "react-router";
import { fill, localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { Outline } from "../item/outline.tsx";
import { ArticleLayout, RailSection } from "../item/parts.tsx";
import { useCurrentPart } from "../lib/scroll.ts";
import { BackButton } from "../parts/back.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Link } from "../parts/link.tsx";
import { ListBar, SearchButton } from "../shell/Phone.tsx";
import type { Run, Statement } from "./markdown.ts";
import { copyWords } from "./words.ts";

/** `links` leads on from its end; `english` says in English what else an English reader should know. */
export function CopyPage({ doc, links, english = [] }: { doc: Statement; links: Array<{ to: string; label: string }>; english?: string[] }) {
  const locale = localeOf(useLocation().pathname);
  const words = copyWords(locale);
  const parts = doc.blocks.filter((block) => "level" in block);
  const [at, go] = useCurrentPart(
    parts.map(({ id }) => id),
    true,
    doc.title,
  );
  const outline = (
    <RailSection title={words.contents}>
      <Outline entries={parts} at={at} onChoose={go} label={words.contents} />
    </RailSection>
  );
  const run = (part: Run, i: number) => {
    if (typeof part === "string") return part;
    return part.href.startsWith("/") ? (
      <Link key={i} to={localizedPath(part.href, locale)}>
        {part.text}
      </Link>
    ) : (
      <a key={i} href={part.href} target="_blank" rel="noopener noreferrer">
        {part.text}
      </a>
    );
  };
  return (
    <div className="pb-8">
      <ListBar
        leading={<BackButton to="/" />}
        center={null}
        actions={<SearchButton locale={locale} words={wordsFor(locale)} />}
        locale={locale}
        words={wordsFor(locale)}
      />
      <ArticleLayout left={outline} head={<div className="2xl:hidden">{outline}</div>}>
        <article className="pt-5 lg:pt-1">
          <div lang="zh-CN">
            <h1 data-page-title="" className="text-[34px] font-bold leading-[41px]">
              {doc.title}
            </h1>
            <p className="mt-2 text-[17px] leading-[27px] text-ink-2">{doc.intro}</p>
          </div>
          <p className="num mt-3 text-[13px] leading-[18px] text-ink-4">{fill(words.version, { version: doc.version, date: doc.revised })}</p>
          {words.original && (
            <div className="mt-5 space-y-2 rounded-control bg-bg-sunk px-3 py-2 text-[15px] leading-[22px] text-ink-3">
              {[words.original, ...english].map((said) => (
                <p key={said}>{said}</p>
              ))}
            </div>
          )}
          <div lang="zh-CN" className="prose mt-8">
            {doc.blocks.map((block, i) => {
              if ("runs" in block)
                // biome-ignore lint/suspicious/noArrayIndexKey: the text does not change.
                return <p key={i}>{block.runs.map(run)}</p>;
              const Heading = block.level > 2 ? "h3" : "h2";
              return (
                <Heading key={block.id} id={block.id}>
                  {block.text}
                </Heading>
              );
            })}
          </div>
          <div className="mt-8 flex flex-wrap gap-x-5 border-t border-line pt-4">
            {links.map(({ to, label }) => (
              <Link key={to} to={localizedPath(to, locale)} className={TEXT_BUTTON}>
                {label}
              </Link>
            ))}
          </div>
        </article>
      </ArticleLayout>
    </div>
  );
}
