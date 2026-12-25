// A choice shows where it was made the moment it is made; the page it leads to may take a moment longer.
import { useMemo } from "react";
import { useLocation, useNavigation } from "react-router";

/** The conditions of this page: those just asked for while they are on their way, or else the ones it was read with. */
export function useAsked(): { params: URLSearchParams; pending: boolean } {
  const { pathname, search } = useLocation();
  const next = useNavigation().location;
  const asked = next?.pathname === pathname ? next.search : null;
  return useMemo(() => ({ params: new URLSearchParams(asked ?? search), pending: asked !== null }), [asked, search]);
}

/** The path the reader is on, or on the way to. */
export function useAskedPath(): string {
  const { pathname } = useLocation();
  return useNavigation().location?.pathname ?? pathname;
}
