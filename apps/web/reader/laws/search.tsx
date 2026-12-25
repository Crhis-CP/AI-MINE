// The search field over the laws' lists (TASK-1071).
import { SearchField } from "../parts/search-field.tsx";
import { type LawList, lawsPath } from "./address.ts";
import { useNarrowed } from "./top.tsx";
import { useLawView } from "./view.tsx";

export function LawSearch({ list, ...field }: { list: Exclude<LawList, "changes">; label: string; longest: number; found: string | null }) {
  const { words } = useLawView();
  const { filters } = useNarrowed(list);
  return <SearchField q={filters.q ?? ""} pathOf={(q) => lawsPath(list, filters, { q })} clearLabel={words.clearSearch} {...field} />;
}
