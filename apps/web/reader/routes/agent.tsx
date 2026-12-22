// Agent 接入 (TASK-1011): a reader picks what they follow and copies one sentence for their own AI, which then reads the
// daily brief (/api/v1/agent/brief, TASK-1010) on its own schedule. The choices live in this page's address only; the
// server keeps none and gains no write. The preview is read in the browser from /api/v3/brief as the choices change, so
// the page itself is the same for every reader and can be cached. Design: docs/design (reader standard), mock-ups of
// 2026-12-08 in the project's agent-access folder.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { data, Link, type ShouldRevalidateFunctionArgs, useLocation, useNavigate, useNavigation } from "react-router";
import { AGENT_BRIEF_MAX, type AgentMetal } from "@amp/contracts/http/agent";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { copyText } from "../../app/lib/clipboard.ts";
import { localeOf, type Locale, localizedPath, navLabel, wordsFor } from "../i18n/locale.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import {
  ALL_COUNTRIES,
  ALL_METALS,
  briefAddress,
  type Choices,
  choicesOf,
  choicesSearch,
  countryName,
  feedAddress,
  FIRST_COUNTRIES,
  FIRST_METALS,
  metalName,
  sentence,
  TIMES,
} from "../agent/choices.ts";
import { type AgentWords, agentWords } from "../agent/words.ts";
import { Icon } from "../shell/icons.tsx";
import { ThemeToggle } from "../shell/ThemeToggle.tsx";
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
  news: { id: string; title: string; source: string; published_at: string | null; url: string }[];
  laws: { id: string; title: string; authority: string; published: string; important: boolean; url: string }[] | null;
  laws_unavailable: boolean;
}
type PreviewState = Preview | "loading" | "failed";

/** Reads the preview for the current choices; a newer choice cancels the read before it. */
function usePreview(c: Choices): PreviewState {
  const [state, setState] = useState<PreviewState>("loading");
  const key = choicesSearch({ ...c, at: 8 });
  useEffect(() => {
    const controller = new AbortController();
    setState("loading");
    const timer = setTimeout(() => {
      const query = new URLSearchParams(key.slice(1));
      query.set("limit", "5");
      fetch(`/api/v3/brief?${query.toString().replaceAll("%2C", ",")}`, { signal: controller.signal, headers: { accept: "application/json" } })
        .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
        .then(
          (body: Preview) => setState(body),
          () => !controller.signal.aborted && setState("failed"),
        );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key]);
  return state;
}

function Chip({ on, disabled, onClick, children }: { on: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`press inline-flex h-11 items-center gap-1 rounded-full px-4 text-[15px] transition-colors disabled:opacity-40 ${
        on ? "bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_var(--accent)]" : "bg-bg text-ink-2 hover:bg-bg-sunk"
      }`}
    >
      {on && <Icon name="check" size={16} />}
      {children}
    </button>
  );
}

/** One row of chips: “all” clears it, the first few show, the rest open with “more”. */
function Picks<T extends string>({
  label,
  first,
  all,
  chosen,
  name,
  set,
  words,
}: {
  label: string;
  first: readonly T[];
  all: readonly T[];
  chosen: T[];
  name: (value: T) => string;
  set: (next: T[]) => void;
  words: AgentWords;
}) {
  const [open, setOpen] = useState(chosen.some((value) => !first.includes(value)));
  const full = chosen.length >= AGENT_BRIEF_MAX.country;
  const shown = open ? all : first;
  return (
    <fieldset className="mt-6">
      <legend className="mb-3 text-[15px] font-semibold text-ink-3">
        {label}
        {full && <span className="ml-2 font-normal">{words.limit}</span>}
      </legend>
      <div className="flex flex-wrap gap-2">
        <Chip on={chosen.length === 0} onClick={() => set([])}>
          {words.all}
        </Chip>
        {shown.map((value) => {
          const on = chosen.includes(value);
          return (
            <Chip key={value} on={on} disabled={!on && full} onClick={() => set(on ? chosen.filter((v) => v !== value) : [...chosen, value])}>
              {name(value)}
            </Chip>
          );
        })}
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="h-11 px-2 text-[15px] font-medium text-accent-ink">
          {open ? words.fewer : words.more}
        </button>
      </div>
    </fieldset>
  );
}

function Segmented<T extends string | number>({ label, value, options, set }: { label: string; value: T; options: [T, string][]; set: (v: T) => void }) {
  // Native radios, so arrow keys move the choice and a screen reader says "1 of 2" with no script of our own.
  return (
    <fieldset className="mt-6">
      <legend className="mb-3 text-[15px] font-semibold text-ink-3">{label}</legend>
      <div className="inline-flex rounded-full bg-bg-sunk p-[3px]">
        {options.map(([key, text]) => (
          <label
            key={String(key)}
            className={`flex min-h-11 cursor-pointer items-center rounded-full px-4 text-[15px] transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${value === key ? "bg-surface font-semibold text-ink shadow-[var(--shadow-card)]" : "text-ink-2"}`}
          >
            <input type="radio" name={`agent-${label}`} className="sr-only" checked={value === key} onChange={() => set(key)} />
            {text}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Came here from another page of the site: that page is a document of its own (reader-impl.ts), so go back to it. */
function cameFromSite() {
  try {
    return window.history.length > 1 && !!document.referrer && new URL(document.referrer).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** The phone's top row: back to the page the reader came from, or up to 我的 (where this page is listed) on a direct visit. */
function PhoneBar({ locale, back }: { locale: Locale; back: string }) {
  const [returns, setReturns] = useState(false);
  useEffect(() => setReturns(cameFromSite()), []);
  const parent = localizedPath("/more", locale);
  const className = "-ml-1.5 inline-flex h-11 items-center gap-1.5 rounded-full px-1.5 text-[15px] text-ink-2";
  return (
    <div
      data-phone-bar=""
      className="sticky top-0 z-30 -mx-4 flex h-12 items-center border-b border-line-soft bg-bg/80 px-4 backdrop-blur-xl backdrop-saturate-150 lg:hidden"
    >
      {returns ? (
        <button type="button" onClick={() => window.history.back()} className={className}>
          <Icon name="arrowLeft" size={16} /> {back}
        </button>
      ) : (
        <Link to={parent} className={className}>
          <Icon name="arrowLeft" size={16} /> {navLabel("/more", locale)}
        </Link>
      )}
      <span className="flex-1" />
      <ThemeToggle words={wordsFor(locale)} />
    </div>
  );
}

/** Copies text and says which copy was made or refused, so that the answer shows beside the button that was pressed. */
function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const copy = (text: string, key: string) =>
    copyText(text).then(
      () => {
        setFailed(null);
        setCopied(key);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(null), 2400);
      },
      () => {
        setCopied(null);
        setFailed(key);
      },
    );
  return { copied, failed, copy };
}

function PreviewList({ state, words, locale }: { state: PreviewState; words: AgentWords; locale: Locale }) {
  if (state === "loading")
    return (
      <div aria-busy="true" className="mt-3 space-y-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-12 animate-pulse rounded-tile bg-bg-sunk" />
        ))}
      </div>
    );
  if (state === "failed") return <p className="mt-3 text-[15px] text-ink-3">{words.previewFailed}</p>;
  const laws = state.laws ?? [];
  if (!state.news.length && !laws.length)
    return <p className="mt-3 text-[15px] text-ink-3">{state.laws_unavailable ? words.previewFailed : words.previewEmpty}</p>;
  const time = (at: string | null) =>
    at
      ? new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "zh-CN", {
          month: "numeric",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "Asia/Shanghai",
        }).format(new Date(at))
      : "";
  return (
    <ul className="mt-2">
      {state.news.map((item) => (
        <li key={item.id} className="grid grid-cols-[8px_1fr] gap-3 border-t border-line py-3 first:border-t-0">
          <span aria-hidden="true" className="mt-[7px] size-2 rounded-full bg-accent" />
          <a href={item.url} className="min-w-0 hover:text-accent-ink">
            <span className="block text-[17px] leading-snug">{item.title}</span>
            <span className="mt-1 block text-[13px] text-ink-3">
              {item.source} · {time(item.published_at)}
            </span>
          </a>
        </li>
      ))}
      {laws.map((law) => (
        <li key={law.id} className="grid grid-cols-[8px_1fr] gap-3 border-t border-line py-3 first:border-t-0">
          <span aria-hidden="true" className="mt-[7px] size-2 rounded-full bg-ink-3" />
          <a href={law.url} className="min-w-0 hover:text-accent-ink">
            <span className="block text-[17px] leading-snug">
              <span className="mr-2 rounded-mark bg-accent-soft px-1.5 font-semibold text-accent-ink">{law.important ? words.important : words.law}</span>
              {law.title}
            </span>
            <span className="mt-1 block text-[13px] text-ink-3">
              {law.authority} · {law.published}
            </span>
          </a>
        </li>
      ))}
      {state.laws_unavailable && <li className="border-t border-line py-3 text-[13px] text-ink-3">{words.lawsUnavailable}</li>}
    </ul>
  );
}

function OtherWay({
  title,
  body,
  address,
  action,
  words,
  copy,
}: {
  title: string;
  body: string;
  address: string;
  action: "copy" | "open";
  words: AgentWords;
  copy: ReturnType<typeof useCopy>;
}) {
  return (
    <div className="card flex min-w-0 flex-col gap-2 rounded-panel p-6">
      <h3 className="text-[17px] font-semibold">{title}</h3>
      <p className="text-[15px] text-ink-2">{body}</p>
      {/* The whole address, on as many lines as it takes: a reader checks their choices in it, or selects it by hand. */}
      <div className="mt-auto flex min-h-11 items-center gap-2 rounded-tile bg-bg pl-3.5 pr-1">
        <span className="mono min-w-0 flex-1 select-all py-2 text-[13px] text-ink-2 [overflow-wrap:anywhere]">{address}</span>
        {action === "copy" ? (
          <button
            type="button"
            onClick={() => copy.copy(address, address)}
            aria-label={`${words.copyAddress}：${title}`}
            className="press grid size-11 place-items-center rounded-control text-accent-ink"
          >
            <Icon name={copy.copied === address ? "check" : "copy"} size={18} />
          </button>
        ) : (
          <a href={address} aria-label={`${words.open}：${title}`} className="grid size-11 place-items-center rounded-control text-accent-ink">
            <Icon name="external" size={18} />
          </a>
        )}
      </div>
      {action === "copy" && (
        <p role="status" className={`text-[13px] text-ink-3 ${copy.failed === address ? "" : "-mt-2"}`}>
          {copy.failed === address ? words.copyFailed : ""}
        </p>
      )}
    </div>
  );
}

export default function AgentPage({ loaderData }: Route.ComponentProps) {
  const location = useLocation();
  const locale = localeOf(location.pathname);
  const words = agentWords(locale);
  const { base } = loaderData;
  // The page's address is the only place the choices are kept: Back, a reload and the links built from the address (the
  // other language, 反馈) all agree with what is shown.
  const c = useMemo(() => choicesOf(new URLSearchParams(location.search)), [location.search]);
  const navigate = useNavigate();
  const leavingTo = useNavigation().location?.pathname;
  const set = (patch: Partial<Choices>) => {
    // On the way to another page or language, a late tap must not call that navigation off.
    if (leavingTo && leavingTo !== location.pathname) return;
    // Read from the browser, which is already up to date when a tap in another row comes before the page has drawn the first.
    const now = choicesOf(new URLSearchParams(window.location.search));
    void navigate({ search: choicesSearch({ ...now, ...patch }) }, { replace: true, preventScrollReset: true });
  };
  const line = useMemo(() => sentence(c, words, locale, base), [c, words, locale, base]);
  const address = briefAddress(base, c);
  const [before, after] = [line.slice(0, line.indexOf(address)), line.slice(line.indexOf(address) + address.length)];
  const preview = usePreview(c);
  const copy = useCopy();
  return (
    <div className="pb-12">
      <PhoneBar locale={locale} back={words.back} />
      <header className="pt-2">
        <h1 data-page-title="" className="text-[28px] font-bold leading-tight lg:text-[34px]">
          {words.title}
        </h1>
        <p className="mt-2 text-[17px] text-ink-2">{words.lead}</p>
      </header>

      <div className="mt-6 grid grid-cols-1 items-start gap-4 lg:mt-7 lg:grid-cols-2 lg:gap-5">
        <section aria-labelledby="agent-step-1" className="card rounded-panel p-5 lg:p-7">
          <h2 id="agent-step-1" className="flex items-center gap-3 text-[22px] font-bold">
            <span aria-hidden="true" className="grid size-7 place-items-center rounded-full bg-accent text-[15px] text-accent-contrast">
              1
            </span>
            {words.step1}
          </h2>
          <Picks
            label={words.countries}
            first={FIRST_COUNTRIES}
            all={ALL_COUNTRIES}
            chosen={c.countries}
            name={(code) => countryName(code, locale)}
            set={(countries) => set({ countries })}
            words={words}
          />
          <Picks<AgentMetal>
            label={words.metals}
            first={FIRST_METALS}
            all={ALL_METALS}
            chosen={c.metals}
            name={(code) => metalName(code, locale)}
            set={(metals) => set({ metals })}
            words={words}
          />
          <Segmented
            label={words.content}
            value={c.mode}
            options={[
              ["selected", words.selected],
              ["all", words.everything],
            ]}
            set={(mode) => set({ mode })}
          />
          <Segmented label={words.when} value={c.at} options={TIMES.map((t) => [t, `${t}:00`])} set={(at) => set({ at })} />
          <div className="mt-6 flex items-center justify-between gap-4 border-t border-line pt-5">
            <div>
              <p className="text-[17px] font-semibold" id="agent-laws">
                {words.laws}
              </p>
              <p className="mt-0.5 text-[15px] text-ink-3">{words.lawsNote}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={c.law}
              aria-labelledby="agent-laws"
              onClick={() => set({ law: !c.law })}
              className={`relative h-[31px] w-[51px] shrink-0 rounded-full transition-colors ${c.law ? "bg-accent" : "bg-bg-sunk shadow-[inset_0_0_0_1px_var(--line)]"}`}
            >
              <span
                className={`absolute top-[2px] size-[27px] rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,.18)] transition-[left] ${c.law ? "left-[22px]" : "left-[2px]"}`}
              />
            </button>
          </div>
        </section>

        <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-24 lg:gap-5">
          <section aria-labelledby="agent-step-2" className="card rounded-panel p-5 lg:p-7">
            <h2 id="agent-step-2" className="flex items-center gap-3 text-[22px] font-bold">
              <span aria-hidden="true" className="grid size-7 place-items-center rounded-full bg-accent text-[15px] text-accent-contrast">
                2
              </span>
              {words.step2}
            </h2>
            <p className="mt-5 select-all rounded-[20px_20px_20px_6px] bg-bg px-5 py-4 text-[17px] leading-[28px] [overflow-wrap:anywhere]">
              {before}
              <span className="mono rounded-mark bg-surface px-1.5 py-0.5 text-[15px] text-ink-2">{address}</span>
              {after}
            </p>
            <button
              type="button"
              onClick={() => copy.copy(line, "sentence")}
              className="press mt-4 flex h-[52px] w-full items-center justify-center gap-2 rounded-full bg-accent text-[17px] font-semibold text-accent-contrast"
            >
              <Icon name={copy.copied === "sentence" ? "check" : "copy"} size={20} />
              {words.copy}
            </button>
            <p role="status" className="mt-2 min-h-[18px] text-center text-[13px] text-ink-3">
              {copy.failed === "sentence" ? words.copyFailed : copy.copied === "sentence" ? words.copied : ""}
            </p>
            <p className="mt-2 flex flex-wrap gap-x-3.5 gap-y-1 text-[15px] text-ink-3">
              {words.fits.map((name) => (
                <span key={name}>{name}</span>
              ))}
            </p>
            <p className="mt-3 text-[13px] text-ink-3">{words.scheduleNote}</p>
          </section>

          <section aria-labelledby="agent-preview" aria-live="polite" className="card rounded-panel p-5 lg:px-7 lg:py-6">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id="agent-preview" className="text-[17px] font-semibold">
                {words.preview}
              </h2>
              <span className="text-[13px] text-ink-3">{words.previewNote}</span>
            </div>
            <PreviewList state={preview} words={words} locale={locale} />
          </section>
        </div>
      </div>

      <h2 className="mt-12 text-[22px] font-bold">{words.others}</h2>
      <div className="mt-4 grid grid-cols-1 gap-3 lg:mt-5 lg:grid-cols-3 lg:gap-5">
        <OtherWay title={words.mcpTitle} body={words.mcpBody} address={`${base}/api/mcp`} action="copy" words={words} copy={copy} />
        <OtherWay title={words.rssTitle} body={words.rssBody} address={feedAddress(base, c)} action="copy" words={words} copy={copy} />
        <OtherWay title={words.apiTitle} body={words.apiBody} address={`${base}/openapi-v3.json`} action="open" words={words} copy={copy} />
      </div>
      <p className="mt-6 text-[13px] text-ink-3">
        <a href="/skill.md" className="underline hover:text-accent-ink">
          skill.md
        </a>
        {" · "}
        <a href="/llms.txt" className="underline hover:text-accent-ink">
          llms.txt
        </a>
      </p>
    </div>
  );
}
