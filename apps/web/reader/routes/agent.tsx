// Agent 接入 (TASK-1011): a reader picks what they follow and copies one sentence for their own AI, which then reads the
// daily brief (/api/v1/agent/brief, TASK-1010) on its own schedule. The choices live in this page's address only; the
// server keeps none and gains no write. The preview is read in the browser from /api/v3/brief as the choices change, so
// the page itself is the same for every reader and can be cached. Design: docs/design (reader standard), mock-ups of
// 2026-12-08 in the project's agent-access folder.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { data, type ShouldRevalidateFunctionArgs, useLocation, useNavigate, useNavigation } from "react-router";
import { AGENT_BRIEF_MAX, type AgentMetal } from "@amp/contracts/http/agent";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { copyText } from "../../app/lib/clipboard.ts";
import { dateFormatFor } from "../../app/lib/format.ts";
import { apiFetch } from "../../app/lib/http.ts";
import {
  ALL_COUNTRIES,
  ALL_METALS,
  briefAddress,
  type Choices,
  choicesOf,
  choicesSearch,
  feedAddress,
  FIRST_COUNTRIES,
  FIRST_METALS,
  metalName,
  sentence,
  type Time,
  TIMES,
} from "../agent/choices.ts";
import { type AgentWords, agentWords } from "../agent/words.ts";
import { type Locale, localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { useAsked } from "../lib/asked.ts";
import { countryName } from "../lib/countries.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { glide } from "../lib/motion.ts";
import { BackButton } from "../parts/back.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Choice } from "../parts/choice.tsx";
import { Link } from "../parts/link.tsx";
import { Knob } from "../parts/list.tsx";
import { Collapse, Faces, Settle, Swap } from "../parts/motion.tsx";
import { Icon } from "../shell/icons.tsx";
import { useRetrying } from "../shell/Offline.tsx";
import { ListBar, SearchButton } from "../shell/Phone.tsx";
import type { Route } from "./+types/agent";

export function loader() {
  return data({ base: siteAddress() }, { headers: readerPageHeaders() });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

/** A choice changes only the address's query, and nothing on the server depends on it: nothing is read again. */
export function shouldRevalidate({ currentUrl, nextUrl, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  return currentUrl.pathname === nextUrl.pathname && currentUrl.search !== nextUrl.search ? false : defaultShouldRevalidate;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const words = agentWords(locale);
  if (!loaderData) return [{ title: words.title }];
  return pageMeta({ base: loaderData.base, locale, title: words.title, description: words.lead, path: "/agent", image: "/og/pages/agent.png" });
}

/** What /api/v3/brief returns, the parts the preview shows. */
interface Preview {
  news: { id: string; title: string; source: string; published_at: string | null }[];
  laws: { id: string; title: string; authority: string; published: string; important: boolean }[] | null;
  laws_unavailable: boolean;
}

async function readPreview(search: string, leaving: AbortSignal): Promise<Preview> {
  const response = await apiFetch(`/api/v3/brief${search ? `${search}&` : "?"}limit=5`, { signal: AbortSignal.any([leaving, AbortSignal.timeout(15_000)]) });
  if (!response.ok) throw new Error(String(response.status));
  const preview: Preview = await response.json();
  if (preview.laws_unavailable && !preview.news.length) throw new Error("nothing could be read");
  return preview;
}

type Reading = { search: string; preview: Preview | null };
/** The last one read, for a reader who follows an entry and comes back. */
let last: Reading | null = null;

/**
 * What an AI would be sent for these choices. The last answer stays until the next is here; `waiting` says that it is
 * not the one asked for. `read.preview` is null where it could not be read: it is then tried again by itself.
 */
function usePreview(c: Choices) {
  const search = choicesSearch({ ...c, at: 8 });
  const area = useRef<HTMLDivElement>(null);
  const [read, setRead] = useState(() => (last?.search === search ? last : null));
  const [turn, setTurn] = useState({ n: 0, asked: false });
  const [trying, setTrying] = useState(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each turn reads it again.
  useEffect(() => {
    const leaving = new AbortController();
    setTrying(true);
    const ask = async () => {
      let preview: Preview | null = null;
      // One choice is often followed by the next, and one lost answer is not a failure yet.
      for (const pause of [150, 1200]) {
        await new Promise((done) => setTimeout(done, pause));
        if (!preview && !leaving.signal.aborted) preview = await readPreview(search, leaving.signal).catch(() => null);
        if (leaving.signal.aborted) return;
        if (preview) break;
      }
      last = { search, preview };
      glide(area.current, () => {
        setRead(last);
        setTrying(false);
      });
    };
    void ask();
    return () => leaving.abort();
  }, [search, turn]);
  const again = (asked: boolean) => setTurn(({ n }) => ({ n: n + 1, asked }));
  useRetrying(!trying && read?.preview === null, () => again(false));
  return { area, read, waiting: read !== null && (read.search !== search || (trying && turn.asked)), again: () => again(true) };
}

/** Chosen is said by colour and an outline alone, so that no press moves another chip from under the finger. */
function Chip({ on, full = false, onClick, children }: { on: boolean; full?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-disabled={full || undefined}
      onClick={onClick}
      className={`press inline-flex h-11 items-center rounded-full px-4 text-[15px] font-medium aria-disabled:opacity-40 aria-disabled:active:opacity-40 ${
        on ? "bg-accent-soft text-accent-ink shadow-[inset_0_0_0_1px_var(--accent)]" : "bg-bg text-ink-2 hover:bg-bg-sunk"
      }`}
    >
      {children}
    </button>
  );
}

const LABEL = "mb-3 text-[15px] font-semibold leading-[20px] text-ink-3";

/**
 * One kind of choice. “全部” clears it, and pressed again brings back what it cleared. The first few show; the rest open
 * under them, and what is chosen among the rest stays in sight when they are folded away.
 */
function Picks<T extends string>({
  label,
  first,
  all,
  max,
  chosen,
  name,
  set,
  words,
}: {
  label: string;
  first: readonly T[];
  all: readonly T[];
  max: number;
  chosen: T[];
  name: (value: T) => string;
  set: (change: (now: T[]) => T[]) => void;
  words: AgentWords;
}) {
  const rest = all.filter((value) => !first.includes(value));
  const [open, setOpen] = useState(false);
  // Those once shown stay where they are until the next time, so that a press on one can be taken back.
  const [kept, setKept] = useState<T[]>([]);
  const missing = open ? [] : rest.filter((value) => chosen.includes(value) && !kept.includes(value));
  if (missing.length) setKept([...kept, ...missing]);
  const cleared = useRef<T[]>([]);
  const [refused, setRefused] = useState(0);
  const full = chosen.length >= max;
  const chips = (values: readonly T[]) =>
    values.map((value) => {
      const on = chosen.includes(value);
      const press = () => {
        if (full && !on) return setRefused(refused + 1);
        cleared.current = [];
        set((now) => (now.includes(value) ? now.filter((other) => other !== value) : [...now, value]));
      };
      return (
        <Chip key={value} on={on} full={full && !on} onClick={press}>
          {name(value)}
        </Chip>
      );
    });
  return (
    <fieldset className="mt-6">
      <legend className={LABEL}>
        {label}
        {full && (
          <span key={refused} className={`ml-2 font-normal ${refused ? "nudge" : "fade-in"}`}>
            {words.limit}
          </span>
        )}
      </legend>
      <div className="flex flex-wrap gap-2">
        <Chip
          on={chosen.length === 0}
          onClick={() => {
            const back = cleared.current;
            cleared.current = chosen;
            if (chosen.length || back.length) set(() => (chosen.length ? [] : back));
          }}
        >
          {words.all}
        </Chip>
        {chips(first)}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            if (open) setKept(rest.filter((value) => chosen.includes(value)));
            setOpen(!open);
          }}
          className={`${TEXT_BUTTON} my-0 px-2`}
        >
          <Swap id={open ? 1 : 0}>{open ? words.fewer : words.more}</Swap>
        </button>
      </div>
      <Collapse open={open}>
        <div className="flex flex-wrap gap-2 pt-2">{chips(rest)}</div>
      </Collapse>
      <Collapse open={!open && kept.length > 0}>
        <div className="flex flex-wrap gap-2 pt-2">{chips(kept)}</div>
      </Collapse>
    </fieldset>
  );
}

/** Copies a text and says how that went: for a moment that it is done, or until the next try that it could not be. */
function useCopy() {
  const [said, setSaid] = useState<{ text: string; done: boolean; turn: number } | null>(null);
  useEffect(() => {
    if (!said?.done) return;
    const timer = setTimeout(() => setSaid(null), 2400);
    return () => clearTimeout(timer);
  }, [said]);
  const copy = (text: string) => {
    const say = (done: boolean) => setSaid((last) => ({ text, done, turn: (last?.turn ?? 0) + 1 }));
    void copyText(text).then(
      () => say(true),
      () => say(false),
    );
  };
  /** What was said about this text; a choice makes another text of it, which has not been copied. */
  return { copy, about: (text: string) => (said?.text === text ? said : null) };
}
type Copying = ReturnType<typeof useCopy>;

/** Says aloud that it was copied, which the button shows, and under the button what to do where it could not be. */
function CopySaid({ text, done, copying, words, className }: { text: string; done: string; copying: Copying; words: AgentWords; className: string }) {
  const said = copying.about(text);
  return (
    <div role="status" className="text-[13px] leading-[18px] text-ink-3">
      {said?.done && <span className="sr-only">{done}</span>}
      <Collapse open={said?.done === false}>
        <p className={className}>
          <span key={said?.turn} className={(said?.turn ?? 0) > 1 ? "nudge" : undefined}>
            {words.copyFailed}
          </span>
        </p>
      </Collapse>
    </div>
  );
}

function PreviewList({ c, onEverything, words, locale }: { c: Choices; onEverything: () => void; words: AgentWords; locale: Locale }) {
  const { area, read, waiting, again } = usePreview(c);
  const { sourceMonthDayTime } = dateFormatFor(locale === "en");
  const preview = read?.preview;
  const rows = [
    ...(preview?.news ?? []).map(({ id, title, source, published_at }) => ({
      to: `/items/${encodeURIComponent(id)}`,
      title,
      tag: null,
      note: [source, published_at && sourceMonthDayTime(published_at)],
    })),
    ...(preview?.laws ?? []).map(({ id, title, authority, published, important }) => ({
      to: `/policies/${encodeURIComponent(id)}`,
      title,
      tag: important ? words.important : words.law,
      note: [authority, published],
    })),
  ];
  return (
    <Settle id={preview ? read.search : read ? "failed" : "reading"} className="-mx-3 mt-2 px-3">
      <div ref={area} data-waiting={waiting} aria-busy={waiting || !read} className="waiting relative">
        {!read ? (
          <ul className="animate-pulse divide-y divide-line">
            {[72, 56, 64, 48, 60].map((width) => (
              <li key={width} className="py-3">
                <div className="h-[23px] rounded-mark bg-bg-sunk" style={{ width: `${width}%` }} />
                <div className="mt-1 h-[18px] w-1/4 rounded-mark bg-bg-sunk" />
              </li>
            ))}
          </ul>
        ) : !preview ? (
          <p className="fade-in text-[15px] leading-[22px] text-ink-3">
            {words.previewFailed}
            <button type="button" onClick={again} className={`${TEXT_BUTTON} px-2`}>
              {wordsFor(locale).retry}
            </button>
          </p>
        ) : (
          <>
            {rows.length ? (
              <ul className="divide-y divide-line">
                {rows.map(({ to, title, tag, note }) => (
                  <li key={to} data-glide={to}>
                    <Link
                      to={localizedPath(to, locale)}
                      className="press-row -mx-3 grid grid-cols-[8px_minmax(0,1fr)] gap-3 rounded-tile px-3 py-3 hover:text-accent-ink"
                    >
                      <span aria-hidden="true" className={`mt-2 size-2 rounded-full ${tag ? "bg-ink-3" : "bg-accent"}`} />
                      <span className="min-w-0">
                        <span className="block text-[17px] leading-6">
                          {tag && <span className="mr-2 rounded-mark bg-accent-soft px-1.5 font-semibold text-accent-ink">{tag}</span>}
                          {title}
                        </span>
                        <span className="mt-1 block text-[13px] leading-[18px] text-ink-3">{note.filter(Boolean).join(" · ")}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="fade-in text-[15px] leading-[22px] text-ink-3">
                <p className="pt-1">{words.previewEmpty}</p>
                {c.mode === "selected" && (
                  <button type="button" onClick={onEverything} className={`${TEXT_BUTTON} mt-1`}>
                    {words.toEverything}
                  </button>
                )}
              </div>
            )}
            {preview.laws_unavailable && <p className="border-t border-line pt-3 text-[13px] leading-[18px] text-ink-3">{words.lawsUnavailable}</p>}
          </>
        )}
      </div>
    </Settle>
  );
}

const ADDRESS_ACTION = "grid *:[grid-area:1/1] min-h-11 shrink-0 place-items-center px-2.5 text-[15px] font-semibold text-accent hover:text-accent-ink";

/** Another way in: its address, whole, on as many lines as it takes, to be checked, copied, or (without `copying`) opened. */
function OtherWay({ title, body, address, copying, words }: { title: string; body: string; address: string; copying?: Copying; words: AgentWords }) {
  const said = copying?.about(address);
  return (
    <div className="card flex min-w-0 flex-col rounded-panel p-6">
      <h3 className="text-[17px] font-semibold leading-[22px]">{title}</h3>
      <p className="mb-2 mt-2 text-[15px] leading-[22px] text-ink-2">{body}</p>
      <div className="mt-auto flex min-h-11 items-center rounded-tile bg-bg pl-3.5 pr-1">
        <span className="mono min-w-0 flex-1 select-all py-2 text-[13px] text-ink-2 [overflow-wrap:anywhere]">{address}</span>
        {copying ? (
          <button type="button" onClick={() => copying.copy(address)} aria-label={`${words.copyAddress}：${title}`} className={`press ${ADDRESS_ACTION}`}>
            <Swap id={said?.done ? said.turn : 0}>{said?.done ? words.copiedShort : words.copyShort}</Swap>
            {/* Room for the longer word, so that the address stays as it is. */}
            <span aria-hidden="true" className="invisible">
              {words.copiedShort}
            </span>
          </button>
        ) : (
          <a href={address} aria-label={`${words.open}：${title}`} className={ADDRESS_ACTION}>
            {words.open}
          </a>
        )}
      </div>
      {copying && <CopySaid text={address} done={words.copiedShort} copying={copying} words={words} className="pt-2" />}
    </div>
  );
}

/** A piece of the sentence. From where a choice has changed it, it comes in anew; what stands before that stays. */
function Piece({ text }: { text: string }) {
  const [now, setNow] = useState({ text, kept: text.length });
  if (now.text !== text) {
    let kept = 0;
    while (kept < text.length && text[kept] === now.text[kept]) kept++;
    setNow({ text, kept });
  }
  return (
    <>
      {text.slice(0, now.kept)}
      <span key={text} className="fade-in">
        {text.slice(now.kept)}
      </span>
    </>
  );
}

function Step({ n, id, children }: { n: number; id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="flex items-center gap-3 text-[22px] font-bold leading-[28px]">
      <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-[15px] text-accent-contrast">
        {n}
      </span>
      {children}
    </h2>
  );
}

export default function AgentPage({ loaderData }: Route.ComponentProps) {
  const location = useLocation();
  const locale = localeOf(location.pathname);
  const words = agentWords(locale);
  const { base } = loaderData;
  // The page's address is the only place the choices are kept: Back, a reload and the links built from the address (the
  // other language, 反馈) all agree with what is shown.
  const { params } = useAsked();
  const c = useMemo(() => choicesOf(params), [params]);
  const navigate = useNavigate();
  const leavingTo = useNavigation().location?.pathname;
  const set = (change: (now: Choices) => Partial<Choices>) => {
    // On the way to another page or language, a late tap must not call that navigation off.
    if (leavingTo && leavingTo !== location.pathname) return;
    // Read from the browser, which is already up to date when a tap comes before the page has drawn the one before it.
    const now = choicesOf(new URLSearchParams(window.location.search));
    void navigate({ search: choicesSearch({ ...now, ...change(now) }) }, { replace: true, preventScrollReset: true });
  };
  const line = useMemo(() => sentence(c, words, locale, base), [c, words, locale, base]);
  const address = briefAddress(base, c);
  const [before, after] = [line.slice(0, line.indexOf(address)), line.slice(line.indexOf(address) + address.length)];
  const copying = useCopy();
  const said = copying.about(line);
  return (
    <div className="pb-12">
      <ListBar
        leading={
          <span className="pl-2.5">
            <BackButton to="/" />
          </span>
        }
        center={null}
        actions={<SearchButton locale={locale} words={wordsFor(locale)} />}
        locale={locale}
        words={wordsFor(locale)}
      />
      <header className="pt-5 lg:pt-1">
        <h1 data-page-title="" className="text-[34px] font-bold leading-[41px]">
          {words.title}
        </h1>
        <p className="mt-2 text-[17px] leading-[25px] text-ink-2">{words.lead}</p>
      </header>

      <div className="mt-6 grid grid-cols-1 items-start gap-4 lg:mt-7 lg:grid-cols-2 lg:gap-5">
        <section aria-labelledby="agent-step-1" className="card rounded-panel p-5 lg:p-7">
          <Step n={1} id="agent-step-1">
            {words.step1}
          </Step>
          <Picks
            label={words.countries}
            first={FIRST_COUNTRIES}
            all={ALL_COUNTRIES}
            max={AGENT_BRIEF_MAX.country}
            chosen={c.countries}
            name={(code) => countryName(code, locale)}
            set={(change) => set((now) => ({ countries: change(now.countries) }))}
            words={words}
          />
          <Picks<AgentMetal>
            label={words.metals}
            first={FIRST_METALS}
            all={ALL_METALS}
            max={AGENT_BRIEF_MAX.metal}
            chosen={c.metals}
            name={(code) => metalName(code, locale).replace(/^\w/, (letter) => letter.toUpperCase())}
            set={(change) => set((now) => ({ metals: change(now.metals) }))}
            words={words}
          />
          <p aria-hidden="true" className={`mt-6 ${LABEL}`}>
            {words.content}
          </p>
          <Choice
            label={words.content}
            value={c.mode}
            options={[
              ["selected", words.selected],
              ["all", words.everything],
            ]}
            onChange={(mode) => set(() => ({ mode }))}
          />
          <p aria-hidden="true" className={`mt-6 ${LABEL}`}>
            {words.when}
          </p>
          <Choice
            label={words.when}
            value={String(c.at)}
            options={TIMES.map((at) => [String(at), `${at}:00`] as const)}
            onChange={(at) => set(() => ({ at: Number(at) as Time }))}
          />
          <div className="mt-6 border-t border-line pt-5">
            <button
              type="button"
              role="switch"
              aria-checked={c.law}
              aria-labelledby="agent-laws"
              aria-describedby="agent-laws-note"
              onClick={() => set((now) => ({ law: !now.law }))}
              className="flex w-full items-center justify-between gap-4 text-left"
            >
              <span>
                <span id="agent-laws" className="block text-[17px] font-semibold leading-[22px]">
                  {words.laws}
                </span>
                <span id="agent-laws-note" className="mt-0.5 block text-[15px] leading-[20px] text-ink-3">
                  {words.lawsNote}
                </span>
              </span>
              <Knob on={c.law} />
            </button>
          </div>
        </section>

        <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-24 lg:gap-5">
          <section aria-labelledby="agent-step-2" className="card rounded-panel p-5 lg:p-7">
            <Step n={2} id="agent-step-2">
              {words.step2}
            </Step>
            <Settle id={line} className="mt-5 rounded-[20px_20px_20px_6px] bg-bg">
              <p className="select-all px-5 py-4 text-[17px] leading-[28px] [overflow-wrap:anywhere]">
                <Piece text={before} />
                <span className="mono rounded-mark bg-surface px-1.5 py-0.5 text-[15px] text-ink-2">
                  <Piece text={address} />
                </span>
                <Piece text={after} />
              </p>
            </Settle>
            <button
              type="button"
              onClick={() => copying.copy(line)}
              className="press mt-4 flex h-[52px] w-full items-center justify-center gap-2 rounded-full bg-accent text-[17px] font-semibold text-accent-contrast"
            >
              <Faces on={!!said?.done} off={<Icon name="copy" size={20} />} lit={<Icon name="check" size={20} />} />
              <Swap id={said?.done ? said.turn : 0}>{said?.done ? words.copied : words.copy}</Swap>
            </button>
            <CopySaid text={line} done={words.copied} copying={copying} words={words} className="pt-2 text-center" />
            <p className="mt-5 flex flex-wrap gap-x-3.5 gap-y-1 text-[15px] leading-[20px] text-ink-3">
              {words.fits.map((name) => (
                <span key={name}>{name}</span>
              ))}
            </p>
            <p className="mt-3 text-[13px] leading-[18px] text-ink-3">{words.scheduleNote}</p>
          </section>

          <section aria-labelledby="agent-preview" aria-live="polite" className="card rounded-panel p-5 lg:px-7 lg:py-6">
            <h2 id="agent-preview" className="text-[17px] font-semibold leading-[22px]">
              {words.preview}
            </h2>
            <PreviewList c={c} onEverything={() => set(() => ({ mode: "all" }))} words={words} locale={locale} />
          </section>
        </div>
      </div>

      <h2 className="mt-12 text-[22px] font-bold leading-[28px]">{words.others}</h2>
      <div className="mt-4 grid grid-cols-1 gap-3 lg:mt-5 lg:grid-cols-3 lg:gap-5">
        <OtherWay title={words.mcpTitle} body={words.mcpBody} address={`${base}/api/mcp`} copying={copying} words={words} />
        <OtherWay title={words.rssTitle} body={words.rssBody} address={feedAddress(base, c)} copying={copying} words={words} />
        <OtherWay title={words.apiTitle} body={words.apiBody} address={`${base}/openapi-v3.json`} words={words} />
      </div>
      <p className="mt-6 flex gap-5 text-[13px] leading-[18px] text-ink-3">
        <a href="/skill.md" className="hit underline hover:text-accent-ink">
          skill.md
        </a>
        <a href="/llms.txt" className="hit underline hover:text-accent-ink">
          llms.txt
        </a>
      </p>
    </div>
  );
}
