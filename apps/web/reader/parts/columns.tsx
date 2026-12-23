// The two columns of a page that is read in one go (TASK-1043): what it lists on the left, what stands beside it on the
// right. The home page and the laws' pages share them.
import { type ReactNode, useLayoutEffect, useRef } from "react";

/** Cards one under another, on a wide screen. */
export const STACK = "lg:grid lg:grid-cols-[minmax(0,1fr)] lg:content-start lg:gap-5";

/**
 * What stands beside a long column stays in view on a wide screen: its end once that is reached, its beginning where it
 * is shorter than the window. CSS cannot ask an element for its own height, so `useOwnHeight` tells it.
 */
const STAYS = "lg:sticky lg:top-[min(24px,calc(100dvh-var(--own-height,9999px)-24px))] lg:self-start";
function useOwnHeight<T extends HTMLElement>() {
  const box = useRef<T>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => element.style.setProperty("--own-height", `${element.offsetHeight}px`));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return box;
}

/** The cards beside a page's own text, for a page about one thing; on a phone they fall in among its sections by `order`. */
export function Beside({ children }: { children: ReactNode }) {
  return (
    <aside ref={useOwnHeight()} className={`contents lg:flex lg:min-w-0 lg:flex-col lg:gap-5 ${STAYS}`}>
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
        ref={useOwnHeight<HTMLDivElement>()}
        className={`contents ${STACK} ${STAYS} max-lg:[&>*]:order-2 max-lg:[&>*]:mb-4 lg:col-start-2 lg:row-span-3 lg:row-start-1 min-[1700px]:grid-cols-2`}
      >
        {beside}
      </div>
      {older && <div className="order-3 mt-4 lg:col-start-1 lg:row-start-3 lg:mt-0">{older}</div>}
    </div>
  );
}
