// 反馈: a few words to the operator, with an address for the answer and a picture where they help. What is typed is kept in
// this browser from the first letter until it has been received (copy/feedback-draft.ts).
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { FEEDBACK_LIMITS, isEmailAddress } from "@amp/contracts/feedback-limits";
import { type Draft, readDraft, writeDraft } from "../copy/feedback-draft.ts";
import { type FeedbackWords, feedbackWords } from "../copy/feedback-words.ts";
import { fill, type Locale, localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { localFeedbackOrigin } from "../lib/feedback-origin.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { BackButton } from "../parts/back.tsx";
import { Link } from "../parts/link.tsx";
import { Collapse, LoadingDots, Settle } from "../parts/motion.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { Icon } from "../shell/icons.tsx";
import { ListBar, SearchButton } from "../shell/Phone.tsx";
import type { Route } from "./+types/feedback";

/** Shared caches may keep this page for five minutes. */
export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=600" };
}

export function meta({ location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const { title, description } = feedbackWords(locale);
  return pageMeta({ base: siteAddress(), locale, title, description, path: "/feedback", image: "/og/pages/feedback.png", noindex: true });
}

const { screenshotBytes: LARGEST, minText: LEAST, maxText: MOST } = FEEDBACK_LIMITS;
const EMPTY: Draft = { content: "", email: "", pageUrl: "" };

type Sent = { is: "idle" | "sending" } | { is: "failed"; why: string } | { is: "received"; id: number };

/** The same message sent again keeps its key, so that one that did arrive the first time is not taken for another. */
async function keyed(draft: Draft, pageUrl: string, picture: File | null): Promise<Draft> {
  const digest = picture && new Uint8Array(await crypto.subtle.digest("SHA-256", await picture.arrayBuffer()));
  const hash = digest && [...digest].map((value) => value.toString(16).padStart(2, "0")).join("");
  const signature = JSON.stringify([draft.content, draft.email, pageUrl, picture?.type ?? null, hash]);
  return draft.submission?.signature === signature ? draft : { ...draft, submission: { key: crypto.randomUUID(), signature } };
}

const CARD = "card rounded-panel p-5 lg:p-7";
const LABEL = "mb-2 block text-[15px] font-semibold leading-[20px]";
const FIELD =
  "block w-full rounded-card bg-bg px-4 text-[17px] text-ink outline-none ring-1 ring-inset ring-line placeholder:text-ink-4 hover:ring-line-strong focus:ring-2 focus:ring-accent";

export default function FeedbackPage() {
  const locale = localeOf(useLocation().pathname);
  const words = feedbackWords(locale);
  const [params] = useSearchParams();
  const from = localFeedbackOrigin(params.get("from"));
  const [draft, setDraft] = useState<Draft>({ ...EMPTY, pageUrl: from });
  const [picture, setPicture] = useState<{ file: File; url: string } | null>(null);
  const [sent, setSent] = useState<Sent>({ is: "idle" });
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const kept = readDraft() ?? EMPTY;
    const before = document.referrer.startsWith(`${location.origin}/`) ? document.referrer : "";
    setDraft((now) => ({ ...(now.content || now.email ? now : kept), pageUrl: from || kept.pageUrl || before }));
  }, [from]);
  const write = (change: Partial<Draft>) => {
    const next = { ...draft, ...change };
    setDraft(next);
    writeDraft(next.content || next.email ? next : null);
    if (sent.is === "failed") setSent({ is: "idle" });
  };

  useEffect(() => {
    if (picture) return () => URL.revokeObjectURL(picture.url);
  }, [picture]);
  const fail = (why: string) => setSent({ is: "failed", why });
  const pick = (chosen: File | null | undefined) => {
    if (!chosen || sent.is === "sending") return;
    if (chosen.type && !/^image\/(png|jpeg|jpg|webp|gif)$/.test(chosen.type)) return fail(words.wrongPicture);
    if (chosen.size > LARGEST) return fail(words.largePicture);
    setPicture({ file: chosen, url: URL.createObjectURL(chosen) });
    setSent({ is: "idle" });
  };
  const picking = useRef(pick);
  picking.current = pick;
  useEffect(() => {
    const paste = (event: ClipboardEvent) => picking.current([...(event.clipboardData?.files ?? [])].find(({ type }) => type.startsWith("image/")));
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, []);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const email = draft.email.trim();
    if (length < LEAST || length > MOST) return fail(words.wrongLength);
    if (email && !isEmailAddress(email)) return fail(words.wrongEmail);
    if (!navigator.onLine) return fail(words.offline);
    setSent({ is: "sending" });
    try {
      const pageUrl = draft.pageUrl ? new URL(draft.pageUrl, location.origin).href : "";
      const message = await keyed(draft, pageUrl, picture?.file ?? null);
      setDraft(message);
      writeDraft(message);
      const body = new FormData();
      body.set("content", message.content);
      body.set("email", message.email);
      body.set("pageUrl", pageUrl);
      if (picture) body.set("screenshot", picture.file);
      const response = await fetch("/api/site/feedback", { method: "POST", headers: { "Idempotency-Key": message.submission!.key }, body });
      const answer = await response.json().catch(() => ({}));
      // The server says why in Chinese.
      if (!response.ok) return fail((locale === "zh" && answer.detail) || (response.status === 429 ? words.tooMany : words.refused));
      writeDraft(null);
      setDraft(EMPTY);
      setPicture(null);
      setSent({ is: "received", id: answer.id });
    } catch {
      fail(words.unsure);
    }
  };

  const length = draft.content.trim().length;
  const sending = sent.is === "sending";
  const bar = (
    <ListBar
      leading={<BackButton to="/" />}
      center={null}
      actions={<SearchButton locale={locale} words={wordsFor(locale)} />}
      locale={locale}
      words={wordsFor(locale)}
    />
  );
  if (sent.is === "received")
    return (
      <>
        {bar}
        <Received id={sent.id} words={words} locale={locale} onAnother={() => setSent({ is: "idle" })} />
      </>
    );
  return (
    <div className="pb-12">
      {bar}
      <header className="pt-5 lg:pt-1">
        <h1 data-page-title="" className="text-[34px] font-bold leading-[41px]">
          {words.heading}
        </h1>
        <p className="mt-2 text-[17px] leading-[25px] text-ink-2">{words.lead}</p>
      </header>
      <div className="mt-6 grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:mt-7 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-5 xl:grid-cols-[minmax(0,1fr)_392px]">
        <form
          onSubmit={send}
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            pick(event.dataTransfer.files[0]);
          }}
          className={CARD}
        >
          <div data-waiting={sending} className="waiting space-y-6">
            <div>
              <label htmlFor="fb-content" className={LABEL}>
                {words.content}
              </label>
              <textarea
                id="fb-content"
                aria-describedby="fb-content-hint"
                required
                rows={8}
                minLength={LEAST}
                maxLength={MOST}
                readOnly={sending}
                value={draft.content}
                onChange={(event) => write({ content: event.target.value })}
                placeholder={words.example}
                className={`${FIELD} resize-y py-3 leading-[27px]`}
              />
              <div className="mt-2 flex justify-between gap-4 text-[13px] leading-[18px] text-ink-3">
                <p id="fb-content-hint" aria-live="polite">
                  {words.least}
                  {length < LEAST && fill(words.missing, { count: LEAST - length })}
                </p>
                <span className="num text-ink-4">
                  {draft.content.length} / {MOST}
                </span>
              </div>
            </div>
            <div>
              <label htmlFor="fb-email" className={LABEL}>
                {words.email}
                <span className="font-normal text-ink-3">{words.optional}</span>
              </label>
              <input
                id="fb-email"
                type="email"
                maxLength={FEEDBACK_LIMITS.maxEmail}
                readOnly={sending}
                value={draft.email}
                onChange={(event) => write({ email: event.target.value })}
                placeholder={words.emailHint}
                className={`${FIELD} h-12`}
              />
            </div>
            <div>
              <span className={LABEL}>
                {words.picture}
                <span className="font-normal text-ink-3">{words.optional}</span>
              </span>
              <Settle id={picture ? "picture" : "none"}>
                {picture ? (
                  <div className="fade-in flex items-center gap-4 rounded-card bg-bg p-3">
                    <img src={picture.url} alt={words.preview} className="h-16 w-24 shrink-0 rounded-control bg-surface object-cover" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[15px] font-semibold leading-[22px]">{picture.file.name}</div>
                      <div className="num text-[13px] leading-[18px] text-ink-3">{(picture.file.size / 1024 / 1024).toFixed(2)} MB</div>
                    </div>
                    <button
                      type="button"
                      aria-label={words.removePicture}
                      disabled={sending}
                      onClick={() => setPicture(null)}
                      className="press grid size-11 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-bg-sunk hover:text-ink"
                    >
                      <Icon name="close" size={17} />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => file.current?.click()}
                    className={`press-row flex w-full items-center gap-4 rounded-card border border-dashed px-4 py-3.5 text-left ${over ? "border-accent bg-accent-softer" : "border-line-strong hover:border-ink-4 hover:bg-bg"}`}
                  >
                    <Icon name="image" size={22} className={`shrink-0 ${over ? "text-accent" : "text-ink-3"}`} />
                    <span className="min-w-0">
                      <span className="block text-[15px] font-semibold leading-[22px]">{words.addPicture}</span>
                      <span className="mt-0.5 block text-[13px] leading-[20px] text-ink-3">{words.pictureHint}</span>
                    </span>
                  </button>
                )}
              </Settle>
              <input
                ref={file}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                hidden
                onChange={(event) => {
                  pick(event.target.files?.[0]);
                  // The same picture can be chosen again after it was taken away.
                  event.target.value = "";
                }}
              />
            </div>
          </div>
          <Collapse open={sent.is === "failed"}>
            <p role="alert" className="mt-6 rounded-control bg-hot-soft px-4 py-3 text-[15px] leading-[22px] text-hot">
              {sent.is === "failed" && sent.why}
            </p>
          </Collapse>
          <div className="mt-6 flex flex-col-reverse gap-4 border-t border-line pt-5 lg:flex-row lg:items-center lg:justify-between lg:gap-8">
            <p className="text-[13px] leading-[20px] text-ink-3">
              {words.kept}
              <Link to={localizedPath("/privacy", locale)} className="hit text-accent hover:underline">
                {words.privacy}
              </Link>
              {words.keptEnd}
            </p>
            <button
              type="submit"
              disabled={sending || length < LEAST || length > MOST}
              className={`${ACTION} shrink-0 bg-accent text-accent-contrast hover:bg-accent-ink noscript:hidden ${sending ? "" : "disabled:opacity-40"}`}
            >
              {words.send}
              {sending && <LoadingDots />}
            </button>
            <noscript>
              <p className="shrink-0 text-[15px] font-semibold leading-[22px] lg:max-w-[16em]">{words.scripts}</p>
            </noscript>
          </div>
        </form>
        <div className="grid gap-4 lg:gap-5">
          <Beside title={words.tips}>
            <ol className="list-decimal space-y-2 pl-5 marker:text-ink-4">
              {words.tip.map((tip) => (
                <li key={tip}>{tip}</li>
              ))}
            </ol>
          </Beside>
          <Beside title={words.owners}>
            <p>{words.ownersText}</p>
          </Beside>
        </div>
      </div>
    </div>
  );
}

function Beside({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={CARD}>
      <h2 className="text-[17px] font-bold leading-6">{title}</h2>
      <div className="mt-3 text-[15px] leading-[24px] text-ink-2">{children}</div>
    </section>
  );
}

/** In the form's place once the message has been received. */
function Received({ id, words, locale, onAnother }: { id: number; words: FeedbackWords; locale: Locale; onAnother: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <div className="fade-in mx-auto max-w-[520px] px-2 py-14 text-center lg:py-24">
      <span aria-hidden="true" className="pop-in mx-auto grid size-14 place-items-center rounded-full bg-accent text-accent-contrast">
        <Icon name="check" size={26} />
      </span>
      <h1 ref={title} tabIndex={-1} data-page-title="" className="mt-6 scroll-mt-40 text-[22px] font-bold leading-[30px] outline-none">
        {words.received}
      </h1>
      <p className="mt-2 text-[15px] leading-6 text-ink-3">{fill(words.number, { id: `#${id}` })}</p>
      <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
        <button type="button" onClick={onAnother} className={`${ACTION} bg-surface text-ink shadow-[var(--shadow-card)]`}>
          {words.another}
        </button>
        <Link to={localizedPath("/", locale)} className={`${ACTION} bg-accent text-accent-contrast`}>
          {words.picks}
        </Link>
      </div>
    </div>
  );
}
