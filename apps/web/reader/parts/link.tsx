// Links within the site. What was pressed keeps its answer until the page it leads to is there (`data-going`,
// styles/motion.css). Addresses are site paths in the page's language.
import { useEffect, useRef, useState } from "react";
import { type LinkProps, PrefetchPageLinks, Link as RouterLink, useHref, useLocation, useNavigation } from "react-router";

const GOING = "[data-going]";
/** The address of a link pressed by a key. */
let byKey: string | null = null;
/** Nothing is on its way any more. */
export const letGo = (): void => {
  byKey = null;
  for (const link of document.querySelectorAll(GOING)) link.removeAttribute("data-going");
};
export function Link({ onClick, ...props }: LinkProps) {
  return (
    <RouterLink
      {...props}
      onClick={(event) => {
        onClick?.(event);
        const pressed = event.currentTarget;
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || pressed.target) return;
        letGo();
        pressed.setAttribute("data-going", "");
        if (event.detail === 0) byKey = pressed.getAttribute("href");
      }}
    />
  );
}

/** Lets go of what was pressed once the way it opened is over, wherever it led; in the frame around every page. */
export function useLetGo(): void {
  const going = useNavigation().state !== "idle";
  const { key } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: each arrival, too, when nothing had to be waited for.
  useEffect(() => {
    if (going) return;
    const address = byKey;
    letGo();
    if (!address || document.activeElement !== document.body) return;
    // Where the page has the same link again, such as the tab that led to it, the keys go on from there.
    const links = [...document.querySelectorAll<HTMLElement>("#main a")];
    links.find((link) => link.getAttribute("href") === address && link.getClientRects().length)?.focus({ preventScroll: true });
  }, [going, key]);
  // Left for a page of the old reader and put back by the browser as it was, it is still on its way there. A step in
  // the history that leads to where the reader is ends that.
  useEffect(() => {
    const back = ({ persisted }: PageTransitionEvent) => {
      if (!persisted) return;
      letGo();
      if (going) window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
    };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, [going]);
}

/** A press can anticipate navigation; hovering or scrolling past a link cannot. `to` is a site path in the page's language. */
export function IntentLink({ onPointerDown, onTouchStart, onTouchMove, onTouchEnd, onTouchCancel, ...props }: Omit<LinkProps, "prefetch"> & { to: string }) {
  const location = useLocation();
  const href = useHref(props.to);
  const [pressedOn, setPressedOn] = useState<string | null>(null);
  const target = new URL(href, "http://page.local");
  const shouldPrefetch =
    pressedOn === location.key && href.startsWith("/") && !href.startsWith("//") && target.pathname + target.search !== location.pathname + location.search;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const cancel = () => {
    clear();
    setPressedOn(null);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new target forgets the last press.
  useEffect(() => {
    cancel();
    return clear;
  }, [props.to]);
  return (
    <>
      <Link
        {...props}
        prefetch="none"
        onPointerDown={(event) => {
          onPointerDown?.(event);
          if (!event.defaultPrevented && event.pointerType !== "touch" && event.button === 0) setPressedOn(location.key);
        }}
        onTouchStart={(event) => {
          onTouchStart?.(event);
          if (event.defaultPrevented) return;
          clear();
          const key = location.key;
          timer.current = setTimeout(() => {
            timer.current = null;
            setPressedOn(key);
          }, 100);
        }}
        onTouchMove={(event) => {
          onTouchMove?.(event);
          cancel();
        }}
        onTouchEnd={(event) => {
          onTouchEnd?.(event);
          cancel();
        }}
        onTouchCancel={(event) => {
          onTouchCancel?.(event);
          cancel();
        }}
      />
      {shouldPrefetch && <PrefetchPageLinks page={href} />}
    </>
  );
}
