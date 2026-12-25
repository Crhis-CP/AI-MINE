// The phone search layer's opener (TASK-0715, TASK-0908):
// the layer is no part of any page's first download: a phone reads it once the page is up and quiet, or at the first
// open (./panel.tsx). What is typed while it is on its way goes into it, and where it cannot come that is said.
import { createContext, type ComponentType, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { localeOf, wordsFor } from "../i18n/locale.ts";
import { letGo } from "../parts/link.tsx";
import { useSay } from "../parts/toast.tsx";
import { LoadingLine } from "../shell/Chrome.tsx";

/** Opens phone search with a query to start from; focus goes back to the trigger when it closes. */
export type OpenSearch = (query?: string, trigger?: HTMLElement) => void;
type Panel = ComponentType<{ register: (open: OpenSearch | null) => void }>;
type Pending = { trigger: HTMLElement | undefined; field: HTMLInputElement };

const SearchContext = createContext<OpenSearch | null>(null);
export const useOpenSearch = () => useContext(SearchContext);

const load = () => import("./panel.tsx");
/** How long after a page is up it is fetched, so that it takes nothing from the page. */
const QUIET = 3000;

/**
 * Phone browsers open the software keyboard only for a field focused during the tap, and on the first open the
 * panel's own field does not exist yet: a transparent stand-in takes focus during the tap and hands it on, with what was typed.
 */
function holdKeyboard(query: string): HTMLInputElement {
  const field = document.createElement("input");
  field.value = query;
  field.setAttribute("aria-hidden", "true");
  field.tabIndex = -1;
  field.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;pointer-events:none";
  document.body.append(field);
  field.focus({ preventScroll: true });
  return field;
}

export function SearchProvider({ children }: { children: ReactNode }) {
  const [Panel, setPanel] = useState<Panel | null>(null);
  const [waiting, setWaiting] = useState(false);
  const panelOpen = useRef<OpenSearch | null>(null);
  const pending = useRef<Pending | null>(null);
  const vain = useRef(0);
  const words = wordsFor(localeOf(useLocation().pathname));
  const say = useSay();
  /** It is over with the stand-in: the layer has come, or cannot. */
  const settle = useCallback((): Pending | null => {
    const request = pending.current;
    pending.current = null;
    letGo();
    setWaiting(false);
    return request;
  }, []);
  const open = useCallback<OpenSearch>(
    (query = "", trigger) => {
      // A wide screen has its search in the header.
      if (matchMedia("(min-width: 961px)").matches) return document.getElementById("header-search")?.focus();
      if (panelOpen.current) return panelOpen.current(query, trigger);
      if (pending.current) return pending.current.field.focus({ preventScroll: true });
      const opener = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
      pending.current = { trigger: opener, field: holdKeyboard(query) };
      trigger?.setAttribute("data-going", "");
      setWaiting(true);
      load().then(
        (module) => setPanel(() => module.SearchPanel),
        () => {
          const request = settle();
          request?.field.remove();
          request?.trigger?.focus({ preventScroll: true });
          const turn = ++vain.current;
          if (!navigator.onLine) return say(words.offlinePressed, { alert: true, turn });
          say(words.searchFailed, { alert: true, turn, action: { label: words.retry, act: () => open(request?.field.value, request?.trigger) } });
        },
      );
    },
    [settle, say, words],
  );
  const register = useCallback(
    (panel: OpenSearch | null) => {
      panelOpen.current = panel;
      if (!panel || !pending.current) return;
      const { field, trigger } = settle()!;
      panel(field.value, trigger);
      // Once the panel's own field has the focus.
      queueMicrotask(() => field.remove());
    },
    [settle],
  );
  useEffect(() => {
    // A wide screen has its search in the header.
    if (!matchMedia("(max-width: 960px)").matches) return;
    const timer = setTimeout(() => load().catch(() => {}), QUIET);
    return () => clearTimeout(timer);
  }, []);
  return (
    <SearchContext.Provider value={open}>
      <LoadingLine active={waiting} />
      {children}
      {Panel && <Panel register={register} />}
    </SearchContext.Provider>
  );
}
