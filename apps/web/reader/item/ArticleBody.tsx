// The article text (TASK-0901): the permitted, sanitised HTML the site answers. Its pictures keep their room until they
// are there, and open large (item/viewer.tsx); one that does not come can be asked for again.
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { lazyBodyImages } from "../../app/lib/body-images.ts";
import { fill } from "../i18n/locale.ts";
import { keepPlace } from "../lib/hold-place.ts";
import { appear, openTo } from "../lib/motion.ts";
import { useSay } from "../parts/toast.tsx";
import type { Picture, Viewer as PictureViewer } from "./viewer.tsx";
import type { ItemWords } from "./words.ts";

const SITE_PATH = /^\/(?!\/)[^\\\s]*$/;

/** A picture that did not come leaves its place to one that asks for it again. */
function offerAgain(image: HTMLImageElement, words: ItemWords): void {
  const again = document.createElement("button");
  again.type = "button";
  again.className = "mx-auto grid max-w-full place-content-center gap-1 rounded-tile bg-bg-sunk px-4 text-[15px] leading-6 text-ink-3 [&>span]:text-accent";
  again.style.cssText = `width:${image.offsetWidth}px;height:${Math.max(44, Math.min(image.offsetHeight, 320))}px`;
  const action = document.createElement("span");
  action.textContent = words.retry;
  again.append(words.pictureFailed, action);
  again.onclick = () => {
    const held = document.activeElement === again;
    again.remove();
    image.hidden = false;
    // The keyboard goes with the one that takes the other's place.
    if (held) image.focus({ preventScroll: true });
    image.dataset.coming = "";
    image.src = image.getAttribute("src")!;
  };
  const held = document.activeElement === image;
  image.hidden = true;
  image.after(again);
  if (held) again.focus({ preventScroll: true });
}

/** Enhance only the permitted, sanitised body already returned by the site API, or a post's own pictures (children). */
export function ArticleBody({ html = "", late = false, children, words }: { html?: string; late?: boolean; children?: ReactNode; words: ItemWords }) {
  const root = useRef<HTMLDivElement>(null);
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [index, setIndex] = useState<number | null>(null);
  // Fetched once the page has a picture to open, not with every page.
  const [Viewer, setViewer] = useState<typeof PictureViewer | null>(null);
  const say = useSay();
  useLayoutEffect(() => {
    const body = root.current;
    if (!body || (!html && !children)) return;
    const all = () => [...body.querySelectorAll<HTMLImageElement>("img")];
    const large = () => all().filter((image) => !image.closest("a") && !image.hidden && (!image.naturalWidth || image.naturalWidth >= 120));
    const fetchViewer = () => import("./viewer.tsx").then((read) => setViewer(() => read.Viewer));
    const mark = () => {
      const images = large();
      if (images.length) fetchViewer().catch(() => {});
      for (const image of images) {
        image.role = "button";
        image.tabIndex = 0;
        image.ariaLabel = image.alt ? fill(words.viewLargerAlt, { alt: image.alt }) : words.viewLarger;
        image.style.cursor = "zoom-in";
      }
    };
    if (html) {
      for (const image of all()) if (!image.complete || !image.naturalWidth) image.dataset.coming = "";
      // What is wider than the screen can be moved sideways with the keyboard too.
      for (const table of body.querySelectorAll("table")) if (table.scrollWidth > table.clientWidth) table.tabIndex = 0;
    }
    const loaded = (event: Event) => {
      const image = event.target as HTMLImageElement;
      if (image.dataset.coming === undefined) return mark();
      const block = image.parentElement!;
      const [was, { bottom }] = [block.offsetHeight, image.getBoundingClientRect()];
      const show = () => {
        delete image.dataset.coming;
        mark();
      };
      // Its true height is known only now: above the screen the text below it stays where it is, on it the room follows.
      if (bottom < 0) return keepPlace(block.nextElementSibling ?? block.parentElement!.nextElementSibling ?? block, show);
      show();
      appear(image);
      if (bottom - was < window.innerHeight) openTo(block, was, block.offsetHeight);
    };
    const failed = ({ target: image }: Event) => {
      if (html && image instanceof HTMLImageElement && !image.closest("a")) offerAgain(image, words);
    };
    const open = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && event.key !== "Enter" && event.key !== " ") return;
      const images = large(),
        pressed = images.indexOf(event.target as HTMLImageElement);
      if (pressed < 0) return;
      event.preventDefault();
      images[pressed]!.focus({ preventScroll: true });
      setPictures(
        images.map((image) => {
          const small = image.currentSrc || image.src;
          return { at: image, src: image.dataset.fullSrc && SITE_PATH.test(image.dataset.fullSrc) ? image.dataset.fullSrc : small, small, alt: image.alt };
        }),
      );
      setIndex(pressed);
      fetchViewer().catch(() => {
        setIndex(null);
        say(words.pictureFailed);
      });
    };
    mark();
    body.addEventListener("load", loaded, true);
    body.addEventListener("error", failed, true);
    body.addEventListener("click", open);
    body.addEventListener("keydown", open);
    return () => {
      body.removeEventListener("load", loaded, true);
      body.removeEventListener("error", failed, true);
      body.removeEventListener("click", open);
      body.removeEventListener("keydown", open);
    };
  }, [html, children, words, say]);
  const body = useMemo(() => lazyBodyImages(html), [html]);
  return (
    <>
      {/* HTML is sanitised by the publication layer; no extra material is fetched here. */}
      {children ? (
        <div ref={root}>{children}</div>
      ) : (
        // biome-ignore lint/security/noDangerouslySetInnerHtml: the site's sanitised article HTML, as on the old page.
        <div ref={root} className={`prose ${late ? "fade-in" : ""}`} dangerouslySetInnerHTML={{ __html: body }} />
      )}
      {Viewer && pictures.length > 0 && <Viewer pictures={pictures} index={index} onIndex={setIndex} onClose={() => setIndex(null)} words={words} />}
    </>
  );
}
