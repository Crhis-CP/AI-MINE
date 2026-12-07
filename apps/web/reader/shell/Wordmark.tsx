// The site's wordmark (DEC-78 logo): the five-arm galaxy mark and the site name as one gold logotype, from the
// cached files in industry/brand (made by scripts/wordmark.ts). The theme picks the light or dark cut; below 24px
// the small-size cut serves both. Lazy, so the cut a theme or a screen size hides is never downloaded.
import { SITE } from "@amp/industry/site";
import lockupDark from "@amp/industry/brand/lockup-dark.svg?url&no-inline";
import lockup from "@amp/industry/brand/lockup.json";
import lockupSmall from "@amp/industry/brand/lockup-small.svg?url&no-inline";
import lockupLight from "@amp/industry/brand/lockup.svg?url&no-inline";

/** `size` is the type size the name stands in for; the lockup is drawn a little taller so the mark leads. */
export function Wordmark({ size = 22 }: { size?: number }) {
  const height = Math.round(size * 1.3);
  const width = Math.round(height * lockup.aspect);
  const img = (src: string, extra = "") => (
    <img src={src} width={width} height={height} alt="" aria-hidden="true" loading="lazy" decoding="async" className={`block ${extra}`} />
  );
  return (
    <span className="inline-flex shrink-0 items-center" aria-label={SITE.name} role="img">
      {height < 24 ? (
        img(lockupSmall)
      ) : (
        <>
          {img(lockupLight, "dark:hidden")}
          {img(lockupDark, "hidden dark:block")}
        </>
      )}
    </span>
  );
}
