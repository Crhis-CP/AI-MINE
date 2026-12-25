// Between the first sight of a page and the moment its scripts run, a button cannot answer yet. What is pressed then is
// kept, shown as pressed, and done as soon as it can be; pressed again, it is taken back. The light/dark button answers
// by itself (THEME_BOOT_SCRIPT), links and disclosures work without scripts. Until then, too, nothing moves: what a
// returning reader kept is only being put back, nobody did it just now (`data-settling`, styles/motion.css).
//
// What the scripts are is told to the browser ahead of time, but only once the page has been painted (stylesFirst): on a
// phone's line forty script files asked for together with the styles kept the page white twice as long.
import { useEffect } from "react";

type Early = Window & { __ampEarly?: () => HTMLElement | null };

const LATER = "modulepreload-later";
/** The finished page, its script files asked for by the first frame that is drawn rather than ahead of its styles. */
export const stylesFirst = (html: string): string => html.replaceAll('<link rel="modulepreload"', `<link rel="${LATER}"`);

/** Runs in the document's head, before anything is painted. What it keeps is not heard by scripts that are half up: it is done once. */
export const EARLY_SCRIPT = `(function(){var d=document,r=d.documentElement,p=null;r.setAttribute('data-settling','');function k(e){var b=e.target&&e.target.closest&&e.target.closest('button[type=button]:not([data-theme-toggle])');if(!b)return;e.stopImmediatePropagation();if(p)p.removeAttribute('data-early');p=p===b?null:b;if(p)p.setAttribute('data-early','')}d.addEventListener('click',k,true);window.__ampEarly=function(){d.removeEventListener('click',k,true);if(p)p.removeAttribute('data-early');return p};requestAnimationFrame(function(){d.querySelectorAll('link[rel="${LATER}"]').forEach(function(l){l.rel='modulepreload'})})})()`;

/** Once, at the root: the page is up. */
export function useAwake(): void {
  useEffect(() => {
    const pressed = (window as Early).__ampEarly?.();
    // What the browser keeps (saved, read, light or dark) has been put back by the second frame.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        delete document.documentElement.dataset.settling;
        if (pressed?.isConnected) pressed.click();
      });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
}
