// What the server reads for the home page (TASK-1043), all from the public v3 answers: the picks, read on until the
// event that leads the last day is certain, what is known of their events, the days ahead. Two things come from the
// site's own answers: the hot ranking (AC-OUT-22) and a chosen place's name. Each read beside the list fails on its
// own, and a list that cannot be read leaves the rest of the page standing.
import type { z } from "zod";
import { V3Feed, V3Milestones, V3Stories, V3Timeline } from "@amp/contracts/http/v3";
import type { CategoryFilterKey } from "@amp/contracts/taxonomy";
import { addCalendarMonths, beijingDate } from "@amp/contracts/time";
import type { Card } from "../feed/card.tsx";
import type { HotEntry } from "../feed/hot.tsx";
import { type NamedPlace, readHot, readPlace, readQuotes } from "../feed/reads.server.ts";
import type { Locale } from "../i18n/locale.ts";
import type { QuotedText } from "../item/body.ts";
import { readSite } from "../lib/api.server.ts";
import { headlineParts } from "../story/title.server.ts";
import type { ToldLead } from "./lead.tsx";
import type { PicksFilters, PicksPage } from "./list.ts";
import { type EventLines, eventLine, eventsOf, leadOf, leadOpen, leadSince, leadStory, rowKey, rowsOf } from "./model.ts";
import { MILESTONES, type Milestones } from "./reads.ts";
import { copyOf } from "./view.tsx";

/** A read beside the list gives up sooner than the page. */
const SIDE_MS = 3000;

export interface HomeData {
  /** The Beijing day the page was made. */
  today: string;
  filters: PicksFilters & { category: CategoryFilterKey | null };
  unfiltered: boolean;
  place: NamedPlace | null;
  /** Null when there is none to draw: it could not be read (`failed`), or no pick exists yet. */
  list: {
    timeline: PicksPage;
    /** When the last 24 hours began. */
    since: string;
    /** What the server found to lead the page, and all it tells of it. */
    lead: ToldLead | null;
    /** Null when they could not be read. */
    events: EventLines | null;
    quoted: Record<string, QuotedText>;
    /** The first day a card's folded reports are listed from. */
    groupFrom: string;
  } | null;
  failed: boolean;
  /** No pick exists yet, and `latest` is the newest of 全部动态 in their place, where there is any. */
  waiting: boolean;
  latest: { cards: Card[]; page_count: number; today_count: number; quoted: Record<string, QuotedText> } | null;
  /** Null when they could not be read, or are not shown. */
  milestones: Milestones | null;
  hot: HotEntry[] | null;
}

type Timeline = z.infer<typeof V3Timeline>;
/** Pages read before the page is made, when the first does not reach back over the last 24 hours. */
const FIRST_PAGES = 3;

async function readTimeline(request: Request, filters: PicksFilters, leads: boolean): Promise<{ body: Timeline; upstream: Headers }> {
  const query = { category: filters.category, tag: filters.tag, jurisdiction: filters.jurisdiction };
  const { body: first, upstream } = await readSite(request, "/api/v3/timeline", V3Timeline, query);
  let body = first;
  const since = leadSince(first.generated_at);
  for (let page = 2; leads && page <= FIRST_PAGES && leadOpen(body.cards, since, body.day_counts, body.next_cursor !== null); page++) {
    const next = await readSite(request, "/api/v3/timeline", V3Timeline, { ...query, cursor: body.next_cursor }, SIDE_MS).then(
      (read) => read.body,
      () => null,
    );
    if (!next) break;
    const listed = new Set(body.cards.map((card) => card.key));
    body = {
      ...body,
      cards: [...body.cards, ...next.cards.filter((card) => !listed.has(card.key))],
      next_cursor: next.next_cursor,
      day_counts: { ...body.day_counts, ...next.day_counts },
    };
  }
  return { body, upstream };
}

/** What the rows say of their events, and the whole card of the one that leads. */
async function readList(request: Request, body: Timeline, { leads, today, english }: { leads: boolean; today: string; english: boolean }) {
  const cards: Card[] = body.cards;
  const since = leadSince(body.generated_at);
  const ids = eventsOf(cards);
  const [stories, quoted] = await Promise.all([
    ids.length
      ? readSite(request, "/api/v3/stories", V3Stories, { ids: ids.slice(0, 60).join(",") }, SIDE_MS).then(
          (read) => read.body,
          () => null,
        )
      : ({ items: [], moved: [] } satisfies Partial<z.infer<typeof V3Stories>>),
    readQuotes(request, cards),
  ]);
  const events: EventLines | null = stories && {
    lines: Object.fromEntries(stories.items.map((story) => [story.id, eventLine(story, today)])),
    moved: Object.fromEntries(stories.moved.map(({ from, to }) => [from, to])),
  };
  const row = leads ? leadOf(rowsOf(cards, { moved: events?.moved ?? {} }), since) : null;
  const story = row?.event ? stories?.items.find((item) => item.id === row.event) : undefined;
  const lead: ToldLead | null = row && {
    key: rowKey(row),
    title: headlineParts(story?.title ?? copyOf(row.top.item, english).title),
    story: story ? leadStory(story, today) : null,
  };
  return {
    timeline: { cards, next_cursor: body.next_cursor, day_counts: body.day_counts },
    since,
    lead,
    events,
    quoted,
    // A date, so the same list makes the same page all day.
    groupFrom: addCalendarMonths(beijingDate(body.generated_at), -3),
  };
}

/** The newest of 全部动态 while no pick exists; null when there is none (DR-85). */
async function readLatest(request: Request): Promise<HomeData["latest"]> {
  const { cards, page_count, today_count } = (await readSite(request, "/api/v3/feed", V3Feed)).body;
  return cards.length ? { cards, page_count, today_count, quoted: await readQuotes(request, cards) } : null;
}

const readMilestones = (request: Request): Promise<Milestones | null> =>
  readSite(request, "/api/v3/milestones", V3Milestones, MILESTONES, SIDE_MS).then(
    (read) => read.body.items,
    () => null,
  );

/** Whether a read failed because the service did (readSite), which a page can stand; a refused address is an answer. */
const unavailable = (error: unknown): boolean => (error as { init?: { status?: number } } | null)?.init?.status === 503;

/** `whole`: every read came back, so the page may be kept for others. */
export async function readHome(
  request: Request,
  { filters, locale }: { filters: HomeData["filters"]; locale: Locale },
): Promise<{ data: HomeData; refreshAt: string | null; upstream?: Headers; whole: boolean }> {
  const unfiltered = !filters.category && !filters.tag && !filters.jurisdiction;
  const today = beijingDate(new Date());
  let failure: unknown = null;
  const [timeline, milestones, hot, place] = await Promise.all([
    readTimeline(request, filters, unfiltered).catch((error: unknown) => {
      if (request.signal.aborted || !unavailable(error)) throw error;
      failure = error;
      return null;
    }),
    unfiltered ? readMilestones(request) : null,
    readHot(request),
    filters.jurisdiction ? readPlace(request, filters.jurisdiction, locale) : null,
  ]);
  const page: HomeData = { today, filters, unfiltered, place, list: null, failed: false, waiting: false, latest: null, milestones, hot };
  if (!timeline) {
    // With nothing beside it read either there is no page to stand on.
    if (!milestones && !hot) throw failure;
    return { data: { ...page, failed: true }, refreshAt: null, whole: false };
  }
  const { body, upstream } = timeline;
  const beside = hot !== null && (!unfiltered || milestones !== null);
  const answer = (found: Partial<HomeData>, whole = true) => ({ data: { ...page, ...found }, refreshAt: body.refresh_at, upstream, whole: whole && beside });
  // An empty three-month window is not "no picks yet": while older ones exist the page stays the way to the picks.
  if (unfiltered && !body.cards.length) {
    if (body.featured_started === null) return answer({ failed: true }, false);
    if (!body.featured_started)
      return readLatest(request).then(
        (latest) => answer({ waiting: true, latest }),
        (error: unknown) => {
          if (request.signal.aborted) throw error;
          return answer({ waiting: true, failed: true }, false);
        },
      );
  }
  const list = await readList(request, body, { leads: unfiltered, today, english: locale === "en" });
  return answer({ list }, list.events !== null);
}
