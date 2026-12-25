import { useEffect, useRef, useState, type ReactNode } from "react";

/** How long what is gone stays to fade out: the leaving styles in admin.css take this long. */
export const LEAVE_MS = 200;

/** Shows `children` while `show`, then as they last were, marked `data-leaving` and out of reach, until they have faded out. */
export function Leaving({ show, children }: { show: boolean; children: ReactNode }) {
  const [here, setHere] = useState(show);
  const last = useRef(children);
  if (show) last.current = children;
  useEffect(() => {
    if (show) {
      setHere(true);
      return;
    }
    const timer = setTimeout(() => setHere(false), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [show]);
  if (!show && !here) return null;
  return (
    <>
      {/* A second press of the button that closed it lands here, not on the page beneath. */}
      {!show && <div className="fixed inset-0 z-[75]" />}
      <div className="contents" data-leaving={show ? undefined : ""} inert={!show}>
        {last.current}
      </div>
    </>
  );
}
