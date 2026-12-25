// A social post's own parts in a news list (TASK-0906), the compact post parts of app/features/item/OriginalPost.tsx: its
// pictures and videos, and the post it quotes. For a card and for a row of the home page that opens.
import { useState } from "react";
import { ArticleBody } from "../item/ArticleBody.tsx";
import type { QuotedText } from "../item/body.ts";
import { localImage, localSrcSet } from "../item/post.tsx";
import type { CardWords } from "../item/card-words.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Link } from "../parts/link.tsx";
import type { ListItem } from "./card.tsx";
import type { FeedWords } from "./words.ts";

type Post = NonNullable<ListItem["social_post"]>;

/** Up to four of a post's pictures and videos; a missing one and every video lead to the article. */
export function PostMedia({ media, href, words, itemWords }: { media: Post["media"]; href: string; words: FeedWords; itemWords: CardWords }) {
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  if (!media.length) return null;
  const unique = [...new Map(media.map((entry) => [`${entry.kind}:${entry.url}`, entry])).values()];
  const shown = unique.slice(0, 4);
  return (
    <ArticleBody words={itemWords}>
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
              ref={(node) => {
                if (node?.complete && node.naturalWidth === 0) node.src = node.getAttribute("src") ?? "";
              }}
              onError={() => setFailed((current) => ({ ...current, [preview]: true }))}
              className="block w-full rounded-control object-cover h-28"
            />
          );
          return (
            <div key={`${entry.kind}:${entry.url}`} className="min-w-0 overflow-hidden rounded-control border border-line-soft bg-bg-sunk">
              {fallback || entry.kind === "video" ? (
                <Link to={href} className="block text-[13px] leading-5 text-accent">
                  {image}
                  <span className="block px-3 py-3">{fallback ? words.mediaUnavailablePost : words.playVideo}</span>
                </Link>
              ) : (
                image
              )}
            </div>
          );
        })}
      </div>
      {unique.length > shown.length && (
        <Link to={href} className={`${TEXT_BUTTON} relative z-10`}>
          {words.viewAll} {unique.length} {words.mediaItems}
        </Link>
      )}
    </ArticleBody>
  );
}

/** The quoted post in two lines: who, and what (its AI translation when there is one). */
export function QuotedPost({ quoted, text, words }: { quoted: NonNullable<Post["quoted"]>; text: QuotedText | null; words: FeedWords }) {
  const translated = !!text?.translation?.trim();
  return (
    <figure className="mt-3 min-w-0 rounded-control border border-line-soft px-3 py-2 text-[13px]">
      <figcaption className="flex flex-wrap items-baseline gap-x-1.5 leading-[18px] text-ink-4">
        <span>{translated ? words.quoteTranslated : words.quoteOriginal}</span>
        <span className="break-words font-semibold text-ink-2">{quoted.author_name || `@${quoted.handle}`}</span>
        {quoted.author_name && quoted.handle && <span className="break-all">@{quoted.handle}</span>}
      </figcaption>
      {text && (
        <blockquote className="mt-1 whitespace-pre-line break-words leading-[22px] text-ink-3 line-clamp-2">
          {translated ? text.translation : text.text}
        </blockquote>
      )}
    </figure>
  );
}
