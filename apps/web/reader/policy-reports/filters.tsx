// What the reports, or one report, are narrowed to: a place and a topic. A choice applies as it is made; without scripts
// a button sends them.
import { useNavigate } from "react-router";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { toFilters } from "../parts/filters.tsx";
import { Link } from "../parts/link.tsx";
import { Swap } from "../parts/motion.tsx";
import { Select } from "../parts/select.tsx";
import { Icon } from "../shell/icons.tsx";
import { useLawReports } from "./frame.tsx";

/** The conditions of an address, for the links that carry them on. */
export function conditionsOf(asked: URLSearchParams): Record<string, string> {
  return Object.fromEntries(["jurisdiction", "theme"].flatMap((key) => (asked.get(key) ? [[key, asked.get(key)!]] : [])));
}
export const withQuery = (path: string, query: Record<string, string>) => {
  const search = new URLSearchParams(query).toString();
  return search ? `${path}?${search}` : path;
};

/** `keep`: what else stands in the address of `path` and stays there. */
export function ReportFilters({
  path,
  asked,
  places,
  keep,
}: {
  path: string;
  asked: URLSearchParams;
  places: ReadonlyArray<{ value: string; name: string }>;
  keep: Record<string, string>;
}) {
  const { words, to } = useLawReports();
  const navigate = useNavigate();
  const chosen = conditionsOf(asked);
  const themes = Object.entries(words.themes).map(([value, name]) => ({ value, name }));
  const fields = [
    { key: "jurisdiction", label: words.place, any: words.anyPlace, options: places },
    { key: "theme", label: words.theme, any: words.anyTheme, options: themes },
  ];
  return (
    <form method="get" action={to(path)} aria-label={words.filters} className="flex flex-wrap items-center gap-2.5">
      {Object.entries(keep).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {fields.map(({ key, label, any, options }) => {
        const value = chosen[key] ?? "";
        const choose = (next: string) => {
          const { [key]: _, ...others } = chosen;
          navigate(to(withQuery(path, { ...keep, ...others, ...(next && { [key]: next }) })), { preventScrollReset: true });
        };
        return (
          <Select
            key={key}
            name={key}
            data-filters={key === "jurisdiction" ? "" : undefined}
            label={label}
            shown={<Swap id={value}>{value ? (options.find((option) => option.value === value)?.name ?? value) : any}</Swap>}
            look={value ? "chosen" : "pill"}
            value={value}
            onChange={(event) => choose(event.currentTarget.value)}
            className="max-w-[240px]"
          >
            <option value="">{any}</option>
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.name}
              </option>
            ))}
          </Select>
        );
      })}
      {Object.keys(chosen).length > 0 && (
        <Link to={to(withQuery(path, keep))} preventScrollReset onClick={toFilters} className={`${TEXT_BUTTON} fade-in`}>
          <Icon name="close" size={16} />
          {words.clear}
        </Link>
      )}
      <button type="submit" className="hidden min-h-11 rounded-full bg-accent px-5 text-[15px] font-semibold text-accent-contrast noscript:block">
        {words.apply}
      </button>
    </form>
  );
}
