// State that belongs to a history entry (TASK-1043): coming back to a page finds what was opened on it as it was left,
// so the place the browser scrolls back to is still the same place. In this tab's memory only, and never on the
// server: it is written by the reader's presses alone.
import { useState } from "react";
import { useLocation } from "react-router";

const kept = new Map<string, unknown>();

export function useEntryState<T>(name: string, initial: T): [T, (value: T) => void] {
  const key = `${useLocation().key}|${name}`;
  const read = () => (kept.has(key) ? (kept.get(key) as T) : initial);
  const [state, setState] = useState(() => ({ key, value: read() }));
  // The same page component showing another history entry starts from that entry's own state.
  const value = state.key === key ? state.value : read();
  return [
    value,
    (next) => {
      kept.set(key, next);
      setState({ key, value: next });
    },
  ];
}
