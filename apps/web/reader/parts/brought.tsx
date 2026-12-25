// What comes to a page that stands already comes in by itself; what the page opens with comes in with the page (lib/way.ts).
import { type ReactNode, useState } from "react";
import { useLocation } from "react-router";
import { isDrawn } from "../lib/way.ts";

export function Brought({ className = "", children }: { className?: string; children: ReactNode }) {
  const { pathname } = useLocation();
  const [late] = useState(() => isDrawn(pathname));
  return <div className={`${late ? "fade-in" : ""} ${className}`}>{children}</div>;
}
