// The two columns of a page that is read in one go (TASK-1043): what it lists on the left, what stands beside it on the
// right. The home page and the laws' pages share them.
import { type ReactNode, useLayoutEffect, useRef } from "react";

/** Cards one under another, on a wide screen. */
export const STACK = "lg:grid lg:grid-cols-[minmax(0,1fr)] lg:content-start lg:gap-5";

/** What stands beside a long column stays in view on a wide screen; `useStays` sees to one taller than the window. */
const STAYS = "lg:sticky lg:top-6 lg:self-start";
const MARGIN = 24;
/**
 * A side column taller than the window goes along with the page until its end is reached, or, on the way up, its
 * beginning, and stays there. Whatever opens or closes in it, what was pressed stays under the pointer: CSS alone could
 * only hold the column by its end, and would move it with every change of its height.
 */
function useStays<T extends HTMLElement>() {
  const box = useRef<T>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    const column = el.parentElement!;
    let y = window.scrollY,
      down = true;
    const settle = () => {
      const { style } = el;
      const own = el.offsetHeight;
      const over = own + 2 * MARGIN - window.innerHeight;
      // On a phone its cards stand among the page's own.
      if (getComputedStyle(el).position !== "sticky" || over <= 0) {
        style.marginTop = style.top = style.bottom = "";
        return;
      }
      const at = el.getBoundingClientRect();
      const start = column.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(column).paddingTop);
      style.marginTop = "";
      // It never makes the page longer than what it stands beside.
      const room = Math.max(0, column.clientHeight - Number.parseFloat(getComputedStyle(column).paddingTop) - own);
      style.marginTop = `${Math.max(0, Math.min(at.top - start, room))}px`;
      style.top = down ? `${Math.min(MARGIN - over, at.top)}px` : "auto";
      style.bottom = down ? "auto" : `${Math.min(MARGIN - over, window.innerHeight - at.bottom)}px`;
    };
    const turn = () => {
      const now = window.scrollY;
      if (now === y) return;
      if (now > y !== down) {
        down = now > y;
        settle();
      }
      y = now;
    };
    settle();
    const observer = new ResizeObserver(settle);
    observer.observe(el);
    observer.observe(column);
    window.addEventListener("scroll", turn, { passive: true });
    window.addEventListener("resize", settle);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", turn);
      window.removeEventListener("resize", settle);
    };
  }, []);
  return box;
}

/** The cards beside a page's own text, for a page about one thing; on a phone they fall in among its sections by `order`. */
export function Beside({ children }: { children: ReactNode }) {
  return (
    <aside ref={useStays()} className={`contents lg:flex lg:min-w-0 lg:flex-col lg:gap-5 ${STAYS}`}>
      {children}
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
      <div
        ref={useStays<HTMLDivElement>()}
        className={`contents ${STACK} ${STAYS} max-lg:[&>*]:order-2 max-lg:[&>*]:mb-4 lg:col-start-2 lg:row-span-3 lg:row-start-1 min-[1700px]:grid-cols-2`}
      >
        {beside}
      </div>
      {older && <div className="order-3 mt-4 lg:col-start-1 lg:row-start-3 lg:mt-0">{older}</div>}
    </div>
  );
}
