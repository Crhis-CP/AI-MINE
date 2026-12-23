// The two columns of a page that is read in one go (TASK-1043): what it lists on the left, what stands beside it on the
// right. The home page and the laws' pages share them.
import { type ReactNode, useLayoutEffect, useRef } from "react";

/** Cards one under another, on a wide screen. */
export const STACK = "lg:grid lg:grid-cols-[minmax(0,1fr)] lg:content-start lg:gap-5";

/**
 * One column on a phone: what leads, the first of the list, the cards that stand beside it, the older part. On a wide
 * screen the list keeps the left and `beside` the right, which stays in view: its end once that is reached, its
 * beginning where it is shorter than the window. The widest screens stand it in two columns, so the list is no wider
 * there than it reads well; `beside` is then two stacks (STACK), each `contents` on a phone.
 */
export function Columns({ lead, first, beside, older }: { lead?: ReactNode; first: ReactNode; beside: ReactNode; older?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => element.style.setProperty("--own-height", `${element.offsetHeight}px`));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="flex flex-col pt-3 lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[auto_auto_1fr] lg:gap-x-8 lg:pt-6 xl:grid-cols-[minmax(0,1fr)_392px] xl:gap-x-14 min-[1700px]:grid-cols-[minmax(0,1fr)_804px]">
      {lead && <div className="lg:col-start-1 lg:row-start-1">{lead}</div>}
      <div className="relative order-1 lg:col-start-1 lg:row-start-2">{first}</div>
      <div
        ref={box}
        className={`contents ${STACK} max-lg:[&>*]:order-2 max-lg:[&>*]:mb-4 lg:sticky lg:top-[min(24px,calc(100dvh-var(--own-height,9999px)-24px))] lg:col-start-2 lg:row-span-3 lg:row-start-1 lg:self-start min-[1700px]:grid-cols-2`}
      >
        {beside}
      </div>
      {older && <div className="order-3 mt-4 lg:col-start-1 lg:row-start-3 lg:mt-0">{older}</div>}
    </div>
  );
}
