// Whether something can be seen at all: what moves for ever stops while it cannot (`data-unseen`, styles/motion.css).
import { type RefObject, useEffect, useRef } from "react";

export function useSeen<T extends Element>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const watch = new IntersectionObserver(([entry]) => el.toggleAttribute("data-unseen", !entry?.isIntersecting));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return ref;
}
