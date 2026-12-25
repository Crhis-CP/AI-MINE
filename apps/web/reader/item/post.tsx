// A social post's own parts on the reading page (TASK-0902): its author, its pictures and videos, and the post it
// quotes. Author and media come from v3 (`social_post`); the quoted text and its translation carry the source's
// redistribution permission, so v3 leaves them out (Codex #670) and the browser reads them with the body from the site's
// own reading answer (item/body.ts).
import { useState } from "react";
import type { z } from "zod";
import type { V3ItemDetail } from "@amp/contracts/http/v3";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { ArticleBody } from "./ArticleBody.tsx";
import type { QuotedText } from "./body.ts";
import type { CardWords } from "./card-words.ts";

type Post = NonNullable<z.infer<typeof V3ItemDetail>["social_post"]>;

// The existing image policy permits site resources; a public media URL does not create a proxy.
export const localImage = (url: string | null | undefined): url is string => !!url && /^\/(?!\/)[^\\\s]*$/.test(url);
export const localSrcSet = (value?: string | null) =>
  value
    ?.split(",")
    .filter((candidate) => localImage(candidate.trim().split(/\s+/)[0]))
    .join(",") || undefined;

export function PostAuthor({ post, words }: { post: Pick<Post, "avatar_url" | "avatar_srcset" | "author_name" | "handle">; words: CardWords }) {
  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-ink-3">
      {localImage(post.avatar_url) && (
        <img
          src={post.avatar_url}
          srcSet={localSrcSet(post.avatar_srcset)}
          width={20}
          height={20}
          alt=""
          loading="lazy"
          className="size-5 rounded-full object-cover"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      )}
      <span className="break-words font-semibold">{post.author_name || (post.handle ? `@${post.handle}` : words.postAuthorMissing)}</span>
      {post.author_name && post.handle && <span className="break-all text-ink-4">@{post.handle}</span>}
    </div>
  );
}

/** The quoted post: who, what (in the page's language when translated), and its address. */
export function QuotedPost({
  quoted,
  text,
  language,
  words,
}: {
  quoted: NonNullable<Post["quoted"]>;
  text: QuotedText;
  language: "zh" | "original";
  words: CardWords;
}) {
  const translated = language === "zh" && !!text.translation?.trim();
  return (
    <figure className="mt-3 min-w-0 rounded-control border border-line-soft px-3 py-2 text-[15px]">
      <figcaption className="flex flex-wrap items-baseline gap-x-1.5 text-[13px] leading-[18px] text-ink-4">
        <span>{translated ? words.quoteTranslated : words.quoteOriginal}</span>
        <span className="break-words font-semibold text-ink-2">{quoted.author_name || `@${quoted.handle}`}</span>
        {quoted.author_name && quoted.handle && <span className="break-all">@{quoted.handle}</span>}
      </figcaption>
      <blockquote className="mt-1 whitespace-pre-line break-words leading-[26px] text-ink-3">{translated ? text.translation : text.text}</blockquote>
      <a href={quoted.url} target="_blank" rel="noopener noreferrer" className={TEXT_BUTTON}>
        {words.openQuoted}
      </a>
    </figure>
  );
}

/** The post's pictures (opening in the article viewer) and videos (played on the original). */
export function PostMedia({ media, href, words }: { media: Post["media"]; href: string; words: CardWords }) {
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  if (!media.length) return null;
  const shown = [...new Map(media.map((entry) => [`${entry.kind}:${entry.url}`, entry])).values()];
  return (
    <ArticleBody words={words}>
      <div className={`relative z-10 mt-3 grid gap-2 ${shown.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
        {shown.map((entry) => {
          const preview = entry.poster ?? entry.url;
          const fallback = !localImage(preview) || failed[preview];
          const image = !fallback && (
            <img
              src={preview}
              srcSet={localSrcSet(entry.srcset)}
              data-full-src={entry.kind === "image" && localImage(entry.full_url) ? entry.full_url : undefined}
              width={entry.width ?? undefined}
              height={entry.height ?? undefined}
              alt={entry.alt ?? words.postImage}
              loading="lazy"
              decoding="async"
              // A picture that failed before the page came alive fired its error to no one: ask again, now that we listen.
              // (A lazy picture not yet fetched reads the same, and asking again leaves it waiting.)
              ref={(node) => {
                if (node?.complete && node.naturalWidth === 0) node.src = node.getAttribute("src") ?? "";
              }}
              onError={() => setFailed((current) => ({ ...current, [preview]: true }))}
              // One whose size is not known has room kept for it, so nothing moves when it comes.
              className={`block max-h-[360px] w-full object-cover ${entry.width && entry.height ? "" : "aspect-3/2"}`}
            />
          );
          return (
            <div key={`${entry.kind}:${entry.url}`} className="min-w-0 overflow-hidden rounded-control border border-line-soft bg-bg-sunk">
              {fallback || entry.kind === "video" ? (
                <a href={href} target="_blank" rel="noopener noreferrer" className="block text-[13px] leading-5 text-accent">
                  {image}
                  <span className="block px-3 py-3">{fallback ? words.mediaUnavailable : words.playVideo}</span>
                </a>
              ) : (
                image
              )}
            </div>
          );
        })}
      </div>
    </ArticleBody>
  );
}
