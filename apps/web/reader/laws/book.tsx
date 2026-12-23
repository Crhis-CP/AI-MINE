// The rules as they stand (TASK-1071): a card for each set of rules, by country, with the rules asked for most and what
// changed among them within a year; searched, the single rules that answer.
import type { LawSetCard, V3LawRuleSets } from "@amp/contracts/http/laws";
import { IntentLink } from "../feed/ui.tsx";
import { useEntryState } from "../lib/entry-state.ts";
import { useReveal } from "../lib/reveal.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { ROW_CARD, ROWS, Said } from "../parts/list.tsx";
import { Icon } from "../shell/icons.tsx";
import { type LawFilters, rulePath, ruleSetPath } from "./address.ts";
import { ToList } from "./common.tsx";
import { newsSince, type Province, setsByCountry } from "./lists.ts";
import { lapsedOn } from "./model.ts";
import { Announced, Lapsed, Months, Wording } from "./parts.tsx";
import { useLawView } from "./view.tsx";

export type RuleMatch = NonNullable<V3LawRuleSets["matches"]>[number];

type Fact = LawSetCard["facts"][number] | RuleMatch;
const isNews = (fact: Fact, today: string): boolean => !lapsedOn(fact.until, today) && fact.changed_on !== null && fact.changed_on > newsSince(today);

/** What a rule says, what it said until lately, and what has been announced to follow. */
function Says({ fact }: { fact: Fact }) {
  const { words, contentLang, today } = useLawView();
  const lapsed = lapsedOn(fact.until, today),
    was = isNews(fact, today) && fact.before_state === "earlier" ? fact.before : null;
  return (
    <>
      <span className={`block text-[17px] font-semibold leading-[26px] ${lapsed ? "text-ink-4" : "text-ink"}`}>
        {fact.now ? <Wording now={fact.now} before={was} /> : words.change.removed}
      </span>
      {lapsed && <Lapsed on={lapsed} />}
      {was && (
        <span className="block text-[15px] leading-6 text-ink-3">
          {words.was} <span lang={contentLang}>{was}</span>
        </span>
      )}
      {fact.next && <Announced next={fact.next} />}
    </>
  );
}

/** A gold bead stands before a rule that changed within a year. */
function Item({ fact }: { fact: Fact }) {
  const { contentLang, today } = useLawView();
  return (
    <>
      {isNews(fact, today) && <i className="law-dot mr-1.5 inline-block align-[1px]" aria-hidden="true" />}
      <span lang={contentLang}>{fact.item}</span>
    </>
  );
}

/** Rules on a card; a phone shows two of them, so that the next set is never far. */
const PHONE_FACTS = 2;
function SetCard({ set }: { set: LawSetCard }) {
  const { words, english, day, to } = useLawView();
  const province = set.place.parent && (english ? set.place.label_en : set.place.label);
  return (
    <li className="relative flex flex-col rounded-panel bg-surface px-[18px] py-[18px] shadow-[var(--shadow-card)] transition-shadow duration-200 hover:shadow-[var(--shadow-card-hover)] lg:px-[22px] lg:py-5">
      <h3 className="flex items-start justify-between gap-3 text-[17px] font-bold leading-6">
        {/* The whole card leads there; the link itself is the name. */}
        <IntentLink to={to(ruleSetPath(set.id))} className="transition-colors after:absolute after:inset-0 after:rounded-panel hover:text-accent">
          {english ? set.name_en : set.name}
        </IntentLink>
        <Icon name="chevronRight" size={18} className="mt-[3px] shrink-0 text-ink-4" />
      </h3>
      <dl className="mb-4 mt-3 grid gap-3">
        {set.facts.map((fact, i) => (
          <div key={fact.rule} className={i >= PHONE_FACTS ? "max-lg:hidden" : undefined}>
            <dt className="text-[13px] leading-[18px] text-ink-4">
              <Item fact={fact} />
            </dt>
            <dd className="mt-0.5">
              <Says fact={fact} />
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[13px] leading-[18px] text-ink-4">
        <span className="num">
          {province && `${province} · `}
          {set.last_changed ? words.changedDay(day(set.last_changed)) : words.notChanged}
          {set.consultations > 0 && ` · ${words.consulting(set.consultations)}`}
        </span>
        <Months changed={set.changed_months} named />
      </p>
    </li>
  );
}

function Match({ match }: { match: RuleMatch }) {
  const { words, english, place, to } = useLawView();
  const { set, document } = match;
  return (
    <li>
      <IntentLink
        to={to(rulePath(set.id, match.rule))}
        className="grid grid-cols-[minmax(0,1fr)_20px] gap-x-3 px-4 py-4 transition-colors hover:bg-accent-softer lg:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)_minmax(0,1fr)_20px] lg:gap-x-6 lg:px-[22px]"
      >
        <span className="col-start-1 text-[15px] leading-6 text-ink-3">
          <Item fact={match} />
        </span>
        <span className="col-start-1 lg:col-start-2">
          <Says fact={match} />
        </span>
        <span className="col-start-1 mt-1 text-[13px] leading-[18px] text-ink-4 lg:col-start-3 lg:mt-[3px]">
          {place(match.place)} · {english ? set.name_en : set.name}
          {document && <span className="block">{document.label}</span>}
          {document?.original_changed && <span className="block">{words.rechecking}</span>}
        </span>
        <Icon name="chevronRight" size={18} className="col-start-2 row-span-3 row-start-1 self-center text-ink-4 lg:col-start-4 lg:row-span-1" />
      </IntentLink>
    </li>
  );
}

const MATCHES_SHOWN = 20;
/** The single rules that answer what was searched for, the closest first; `total` of them, however many are here. */
export function Matches({ q, matches, total, filters }: { q: string; matches: RuleMatch[]; total: number; filters: LawFilters }) {
  const { words } = useLawView();
  const [whole, setWhole] = useEntryState(`matches|${q}`, false);
  const { list, revealFrom } = useReveal<HTMLUListElement>();
  // One more than the limit is not worth a button.
  const shown = whole || matches.length <= MATCHES_SHOWN + 1 ? matches : matches.slice(0, MATCHES_SHOWN);
  const inDocuments = (
    <ToList list="documents" filters={filters}>
      {words.searchDocumentsFor(q)}
    </ToList>
  );
  if (matches.length === 0)
    return (
      <Said title={words.noneFound(q)} action={inDocuments}>
        {words.noRuleFoundText}
      </Said>
    );
  return (
    <section aria-labelledby="law-found">
      <h2 id="law-found" className="num pb-3 text-[22px] font-bold leading-7">
        {words.found(q, total)}
      </h2>
      <div className={ROW_CARD}>
        <ul ref={list} className={ROWS}>
          {shown.map((match) => (
            <Match key={`${match.set.id}|${match.rule}`} match={match} />
          ))}
        </ul>
        {shown.length < matches.length && (
          <div className="flex justify-center border-t border-line-soft p-1">
            <button
              type="button"
              onClick={() => {
                revealFrom(shown.length);
                setWhole(true);
              }}
              className={`${TEXT_BUTTON} !my-0 px-4`}
            >
              {words.moreRules(matches.length - shown.length)} <Icon name="chevronDown" size={16} />
            </button>
          </div>
        )}
      </div>
      {total > matches.length && shown.length === matches.length && (
        <p className="mt-3 text-[15px] leading-[22px] text-ink-3">{words.closestOnly(matches.length)}</p>
      )}
      <p className="mt-2">{inDocuments}</p>
    </section>
  );
}

function Shelf({ id, name, sets }: { id: string; name: string; sets: LawSetCard[] }) {
  const { words } = useLawView();
  if (sets.length === 0) return null;
  return (
    <section aria-labelledby={`law-book-${id}`} className="mb-9 lg:mb-11">
      <h2 id={`law-book-${id}`} className="num flex items-baseline gap-3 pb-3.5 text-[22px] font-bold leading-7">
        {name}
        <span className="shrink-0 text-[15px] font-normal text-ink-3">{words.setCount(sets.length)}</span>
      </h2>
      <ul className="grid gap-4 lg:grid-cols-[repeat(auto-fill,minmax(400px,1fr))] lg:gap-5">
        {sets.map((set) => (
          <SetCard key={set.id} set={set} />
        ))}
      </ul>
    </section>
  );
}

interface RuleBookProps {
  sets: LawSetCard[];
  nationwide: LawSetCard[];
  province: Province | null;
  filters: LawFilters;
}
/** Every set of rules, by country; narrowed to a province, its own and then those of the whole country. */
export function RuleBook({ sets, nationwide, province, filters }: RuleBookProps) {
  const { words, english } = useLawView();
  return (
    <>
      {sets.length === 0 && (
        <div className="mb-9 lg:mb-11">
          <Said title={words.noSets(province?.name)} action={<ToList list="documents" filters={filters} />}>
            {words.noSetsText}
          </Said>
        </div>
      )}
      {province ? (
        <>
          <Shelf id="own" name={province.name} sets={sets} />
          <Shelf id="nationwide" name={words.nationwideToo(province.name)} sets={nationwide} />
        </>
      ) : (
        setsByCountry(sets).map(({ country, sets: own }) => (
          <Shelf key={country.code} id={country.code} name={english ? country.label_en : country.label} sets={own} />
        ))
      )}
    </>
  );
}
