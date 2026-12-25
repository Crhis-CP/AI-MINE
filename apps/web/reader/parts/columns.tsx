// The two columns of a page that is read in one go (TASK-1043): what it lists on the left, what stands beside it on the
// right. The home page and the laws' pages share them.
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useLocation } from "react-router";
import { MARGIN } from "../lib/hold-place.ts";

/** Cards one under another, on a wide screen. */
export const STACK = "lg:grid lg:grid-cols-[minmax(0,1fr)] lg:content-start lg:gap-5";

/**
 * What stands beside a long column stays in view on a wide screen. The column reaches down as far as the page beside it;
 * before the cards comes the room they have come down by (`--at`), as much of it as the column has.
 */
const COLUMN = "contents lg:flex lg:min-w-0 lg:flex-col lg:before:max-h-[var(--at,0px)] lg:before:flex-1";
const STAYS = "contents lg:sticky lg:top-6 lg:shrink-0";
/** How long the page has to stand still to be at rest. */
const REST = 100;
/** Where they stood in the pages of this tab, by history entry: Back finds them there. */
const stood = new Map<string, string>();
/**
 * Cards taller than the window go along with the page until their end is reached, or, on the way up, their beginning,
 * and stay there. The browser holds them by both ends; the script only writes down, as the page turns round or comes to
 * rest, how far down they stand between the two. Whatever opens or closes among them, what is above it stays where it is.
 */
function useStays<T extends HTMLElement>() {
  const box = useRef<T>(null);
  const page = useRef("");
  page.current = useLocation().key;
  useLayoutEffect(() => {
    const el = box.current!;
    const column = el.parentElement!;
    const { style } = column;
    let [y, down, highest] = [window.scrollY, true, MARGIN];
    let resting: ReturnType<typeof setTimeout>;
    /** `changed`: something in it opened, closed or came in, and they stay where they were last written down. */
    const settle = (changed = false) => {
      const { height } = el.getBoundingClientRect();
      // On a phone its cards stand among the page's own.
      if (!height) {
        style.minHeight = "";
        highest = MARGIN;
        return;
      }
      const end = window.innerHeight - height - MARGIN;
      el.style.bottom = `${end}px`;
      const room = column.getBoundingClientRect();
      const was = Number.parseFloat(style.getPropertyValue("--at")) || 0;
      const at = Math.max(el.getBoundingClientRect().top - room.top, changed ? was : 0);
      const top = room.top + at;
      // Where something closed, their end may stand higher than it otherwise would; the page takes it down again as it goes up.
      highest = Math.min(MARGIN, end, changed ? top : Math.max(highest, top));
      el.style.top = `${highest}px`;
      // Everything in the column is styled anew when this is written.
      if (at !== was) style.setProperty("--at", `${at}px`);
      // What opens near the page's end makes the page longer, until that is closed or below the screen again.
      const long = Number.parseFloat(style.minHeight) || 0;
      const needs = at + height;
      const below = (changed ? document.documentElement.scrollHeight - window.scrollY : room.bottom) - window.innerHeight;
      if (changed && needs > room.height + 1) style.minHeight = `${needs}px`;
      else if (long) style.minHeight = room.height > long + 1 ? "" : `${Math.max(needs, long - Math.max(0, below))}px`;
    };
    const turn = () => {
      const now = window.scrollY;
      if (now === y) return;
      if (now > y !== down) {
        down = !down;
        settle();
      }
      y = now;
      clearTimeout(resting);
      resting = setTimeout(settle, REST);
    };
    const resize = () => {
      highest = MARGIN;
      settle();
    };
    // Before the browser scrolls back to where the page was left.
    const left = stood.get(page.current);
    if (left) style.setProperty("--at", left);
    settle(true);
    const observer = new ResizeObserver(() => settle(true));
    observer.observe(el);
    // The page beside it may have changed since; this comes before what the press does.
    column.addEventListener("click", () => settle(), true);
    window.addEventListener("scroll", turn, { passive: true });
    window.addEventListener("resize", resize);
    return () => {
      stood.set(page.current, style.getPropertyValue("--at"));
      clearTimeout(resting);
      observer.disconnect();
      window.removeEventListener("scroll", turn);
      window.removeEventListener("resize", resize);
    };
  }, []);
  return box;
}

/** The cards beside a page's own text, for a page about one thing; on a phone they fall in among its sections by `order`. */
export function Beside({ children }: { children: ReactNode }) {
  return (
    <aside data-side="" className={`${COLUMN} lg:self-stretch`}>
      <div ref={useStays<HTMLDivElement>()} className={`${STAYS} lg:flex lg:flex-col lg:gap-5`}>
        {children}
      </div>
    </aside>
  );
}

/**
 * One column on a phone: what leads, the first of the list, the cards that stand beside it, the older part. On a wide
 * screen the list keeps the left and `beside` the right, which stays in view. The widest screens stand it in two
 * columns, so the list is no wider there than it reads well; `beside` is then two stacks (STACK), each `contents` on a
 * phone.
 */
export function Columns({ lead, first, beside, older }: { lead?: ReactNode; first: ReactNode; beside: ReactNode; older?: ReactNode }) {
  return (
    <div className="flex flex-col pt-3 lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[auto_auto_1fr] lg:gap-x-8 lg:pt-6 xl:grid-cols-[minmax(0,1fr)_392px] xl:gap-x-14 min-[1700px]:grid-cols-[minmax(0,1fr)_804px]">
      {lead && <div className="lg:col-start-1 lg:row-start-1">{lead}</div>}
      <div className="relative order-1 lg:col-start-1 lg:row-start-2">{first}</div>
      <div data-side="" className={`${COLUMN} lg:col-start-2 lg:row-span-3 lg:row-start-1`}>
        <div ref={useStays<HTMLDivElement>()} className={`${STAYS} ${STACK} max-lg:[&>*]:order-2 max-lg:[&>*]:mb-4 min-[1700px]:grid-cols-2`}>
          {beside}
        </div>
      </div>
      {older && <div className="order-3 mt-4 lg:col-start-1 lg:row-start-3 lg:mt-0">{older}</div>}
    </div>
  );
}
