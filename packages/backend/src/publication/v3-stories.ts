// TASK-1043: events as /api/v3 reads for the event page, the tracking board and the home page's calendar. The event page's
// read is the site's own (loadStoryDetail) under v3 names; a list of events is one batch read (readStorySummaries), never
// one page per event. The heat value stays in the site's web form (AC-OUT-22): here only counts and the rank.
import type { z } from "zod";
import type { V3MilestonesQuery, V3StoryCard } from "@amp/contracts/http/v3";
import type { StoryDetail, StoryNextMilestone, StoryReportView } from "@amp/contracts/site";
import { addDays, beijingDate, occurrenceDay } from "@amp/contracts/time";
import { readDigestDetail, storyStatusFor } from "../events/digest.ts";
import { milestoneDay } from "../events/milestone-day.ts";
import {
  loadStoryDetail,
  publicStoryVersion,
  readStoriesWithNext,
  readStorySummaries,
  resolveStory,
  type StoryStep,
  type StorySummary,
  survivingStories,
} from "./stories.ts";
import { eventCard, V3Moved } from "./v3-collections.ts";
import { unknownTime, v3Envelope } from "./v3.ts";
import { V3ReadError } from "./v3-error.ts";

const day = (at: Date | string | null) => beijingDate(at === null ? new Date() : new Date(at));
/** A stated next step with the calendar day its words name, read on the day they were written. */
const milestone = (next: StoryNextMilestone, written: Date | string | null) => ({
  what: next.what,
  when: next.when,
  day: milestoneDay(next.when, day(written)),
});

/** Each step with the day it is told under, newest day first; those of one day stay in the order they were reported. */
const byDay = <T extends { occurredAt: Date | string | null; firstReportAt: Date | string }>(steps: readonly T[]) =>
  steps.map((step) => ({ ...step, day: occurrenceDay(step.occurredAt, step.firstReportAt) })).sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));

/**
 * Where an event stands, in one line: its newest step, the one its page marks. A digest's own sentence follows the
 * newest report, which may be telling an older step again, so it speaks only for an event of a single step.
 */
const standing = (steps: readonly { title: string }[], latest: string | null) => (steps.length > 1 ? steps[0]!.title : (latest ?? steps[0]?.title ?? null));

/** Text as two writers would both set it: full and half width, spaces and thousands separators aside. */
const plain = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/[\s,、]/g, "")
    .toLowerCase();
/** `words` somewhere in plain text, a figure at its edge as a whole figure: 5万吨 is not in 12.5万吨. */
function mentions(words: string): (text: string) => boolean {
  const pattern = new RegExp(
    `${/^\d/.test(words) ? "(?<![\\d.])" : ""}${words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${/\d$/.test(words) ? "(?!\\.?\\d)" : ""}`,
  );
  return (text) => pattern.test(text);
}
const pairs = (text: string) => Array.from({ length: Math.max(0, text.length - 1) }, (_, i) => text.slice(i, i + 2));

/**
 * The report a stated change rests on: one that gives the new value, in its own words or, where the digest reworded it,
 * with every figure in it. Of several, one that gives the old value too, then the one closest to what changed, then the
 * first. Null when none does.
 */
function statedIn(change: { item: string; before: string; after: string }, reports: readonly StoryReportView[]): string | null {
  const texts = reports.map((r) => ({ id: r.id, at: Date.parse(r.publishedAt), text: plain(`${r.title} ${r.summary ?? ""}`) }));
  const value = plain(change.after),
    bare = value.replace(/\([^()]*\)/g, ""),
    figures = value.match(/\d+(?:\.\d+)?/g)?.map(mentions) ?? [];
  const gives = [
    mentions(value),
    ...(bare.length > 1 ? [mentions(bare)] : []),
    ...(figures.length ? [(text: string) => figures.every((figure) => figure(text))] : []),
  ].find((test) => texts.some(({ text }) => test(text)));
  if (!gives) return null;
  const before = mentions(plain(change.before)),
    item = pairs(plain(change.item));
  const closeness = (text: string) => (before(text) ? 1000 : 0) + item.filter((pair) => text.includes(pair)).length;
  return texts
    .filter(({ text }) => gives(text))
    .map((r) => ({ ...r, close: closeness(r.text) }))
    .sort((a, b) => b.close - a.close || a.at - b.at)[0]!.id;
}

function report(r: StoryReportView) {
  return {
    id: r.id,
    title: r.title,
    summary: r.summary,
    publisher: { id: r.source.id, name: r.source.name, first_party: r.source.firstParty },
    at: r.publishedAt,
    published_time: r.sourceTime ?? null,
    featured: r.selected,
    fact_id: r.factId,
    original_url: r.originalUrl,
  };
}

/** The fields of an event's page, from the site's own read of it. */
function storyFields(d: StoryDetail) {
  const steps = byDay(d.developments);
  const listed = new Set(d.timeline.map((r) => r.id)),
    earlierOfficial = d.officialReports.filter((r) => !listed.has(r.id));
  return {
    status: d.status,
    latest: standing(steps, d.latest),
    report_count: d.reportCount,
    source_count: d.sourceCount,
    official_count: d.officialCount ?? d.officialReports.length,
    first_report_at: d.firstReportAt!,
    latest_at: d.latestAt!,
    key_changes: (d.keyChanges ?? []).map((change) => ({ ...change, report_id: statedIn(change, [...d.timeline, ...earlierOfficial]) })),
    next: (d.next ?? []).map((next) => milestone(next, d.digestUpdatedAt)),
    summary_kind: d.digest ? ("digest" as const) : d.summary ? ("stated" as const) : null,
    summary_updated_at: d.digest ? d.digestUpdatedAt : null,
    excerpt: d.excerpt ? { text: d.excerpt.text, publisher_name: d.excerpt.sourceName } : null,
    developments: steps.map((step) => ({
      fact_id: step.factId,
      title: step.title,
      day: step.day,
      occurred_at: step.occurredAt,
      first_report_at: step.firstReportAt,
      first_public_at: step.firstPublicAt ?? null,
      report_count: step.reportCount,
      representative_id: step.representative.id,
    })),
    reports: d.timeline.map(report),
    earlier_official_reports: earlierOfficial.map(report),
    background: (d.background ?? []).map(({ relation, item }) => ({
      relation: relation === "SAME_OCCURRENCE" ? ("same_occurrence" as const) : ("same_story" as const),
      id: item.id,
      title: item.title,
      summary: item.summary,
      publisher_name: item.source.name,
      published_time: item.sourceTime,
      original_url: item.originalUrl,
    })),
    related: d.related.map((r) => ({ id: r.publicId, title: r.title, relation: r.relation, latest_at: r.latestAt })),
    activity: {
      outlets_48h: d.whyHot.participants48h,
      new_outlets_6h: d.whyHot.newParticipants6h,
      reports_24h: d.whyHot.recentReports24h,
      observation_complete: d.whyHot.observationComplete,
      hot_rank: d.whyHot.rank,
    },
  };
}

/** An event's answer from the site's own read of its page, without the envelope. */
export function storyAnswer(id: string, detail: StoryDetail, revision: number) {
  const event = eventCard(id, detail, revision),
    first = detail.developments.at(-1);
  return {
    id,
    title: event.title,
    summary: event.summary,
    events: [event],
    timeline: detail.developments.map((entry) => ({
      event_id: entry.factId,
      item_id: entry.representative.id,
      title: entry.title,
      relation: entry === first ? ("same_event" as const) : ("substantive_update" as const),
      time: unknownTime("event"),
    })),
    sources: [...new Map(detail.timeline.map((r) => [r.originalUrl, { name: r.source.name, url: r.originalUrl }])).values()],
    ...storyFields(detail),
  };
}

/** Official reports an answer carries at most, those among `reports` included. */
const OFFICIALS_LISTED = 100;
/** One event as its page shows it. */
export async function v3Story(id: string, now = new Date()) {
  const resolved = await resolveStory(id);
  if (resolved.kind === "merged") throw new V3Moved(resolved.target);
  const [detail, revision] =
    resolved.kind === "found"
      ? await Promise.all([loadStoryDetail(resolved.storyId, now, { heat: false, officials: OFFICIALS_LISTED }), publicStoryVersion(resolved.storyId)])
      : [null, 0];
  if (!detail) throw new V3ReadError(404, "not_found");
  return { ...(await v3Envelope()), ...storyAnswer(id, detail, revision) };
}

const step = (s: StoryStep & { day: string }) => ({
  fact_id: s.factId,
  title: s.title,
  day: s.day,
  occurred_at: s.occurredAt?.toISOString() ?? null,
  first_report_at: s.firstReportAt.toISOString(),
  first_public_at: s.firstPublicAt?.toISOString() ?? null,
  report_count: s.reportCount,
});
const STEPS_SHOWN = 12;

function storyCard(s: StorySummary, now: Date): z.infer<typeof V3StoryCard> {
  const steps = byDay(s.developments);
  return {
    id: s.publicId,
    title: s.title,
    status: storyStatusFor(s.latestAt, now.getTime()),
    latest: standing(steps, s.latest),
    report_count: s.reportCount,
    source_count: s.sourceCount,
    official_count: s.officialCount,
    first_report_at: s.firstReportAt.toISOString(),
    latest_at: s.latestAt.toISOString(),
    key_changes: s.keyChanges,
    next: s.next.map((next) => milestone(next, s.digestUpdatedAt)),
    development_count: steps.length,
    developments: steps.slice(0, STEPS_SHOWN).map(step),
    first_development: steps.length > STEPS_SHOWN ? step(steps.at(-1)!) : null,
  };
}

/** Several events at once (a page of the home list, a reader's tracked events), in the order asked. */
export async function v3Stories(asked: string[], now = new Date()) {
  const ids = [...new Set(asked)];
  const surviving = await survivingStories(ids);
  const summaries = await readStorySummaries(
    [...surviving.values()].map((story) => story.id),
    now,
  );
  const found = ids.map((id) => ({ id, story: summaries.get(surviving.get(id.toLowerCase())?.id ?? -1) ?? null }));
  return {
    ...(await v3Envelope(now)),
    items: [...new Set(found.flatMap(({ story }) => (story ? [story] : [])))].map((story) => storyCard(story, now)),
    moved: found.flatMap(({ id, story }) => (story && story.publicId !== id.toLowerCase() ? [{ from: id, to: story.publicId }] : [])),
    unavailable_ids: found.flatMap(({ id, story }) => (story ? [] : [id])),
  };
}

/** Events quiet for longer than this have left the lists; what they once announced is no longer news to wait for. */
const CALENDAR_ACTIVE_DAYS = 120;
/** Events read at once for the calendar, at least. */
const CALENDAR_BATCH = 20;

/**
 * What comes next, by the day the reports name: events with a featured report only, so the calendar reads the same
 * matters as the lists. The stored next steps are read first and narrowed to dated ones, then only those events are
 * checked the way their pages are, so a step whose digest waits for a rewrite is not announced.
 */
export async function v3Milestones(q: z.infer<typeof V3MilestonesQuery>, now = new Date()) {
  const today = beijingDate(now),
    last = addDays(today, q.days);
  const rows = await readStoriesWithNext(new Date(now.getTime() - CALENDAR_ACTIVE_DAYS * 86_400_000), now);
  const within = (named: ReturnType<typeof milestone>["day"]) => named !== null && (named.end ?? named.start) >= today && named.start <= last;
  const dated = rows
    .flatMap((row) => {
      const starts = readDigestDetail(row.digest_detail)
        .next.map((next) => milestone(next, row.digest_updated_at).day)
        .filter(within)
        .map((named) => named!.start);
      return starts.length ? [{ id: Number(row.id), start: starts.sort()[0]! }] : [];
    })
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : b.id - a.id));
  const entriesOf = (story: StorySummary) =>
    story.next.flatMap((next) => {
      const entry = milestone(next, story.digestUpdatedAt);
      return within(entry.day) ? [{ ...entry, day: entry.day!, event: { id: story.publicId, title: story.title }, latest: story.latestAt.getTime() }] : [];
    });
  // An event whose digest waits for a rewrite, or that has no public report left, adds no entry, so the next events are
  // read in its place. One that stays adds at least one: with `limit` of them, no event still unread holds a sooner entry.
  const batch = Math.max(q.limit, CALENDAR_BATCH);
  const kept: ReturnType<typeof entriesOf>[] = [];
  for (let from = 0; from < dated.length && kept.length < q.limit; from += batch) {
    const summaries = await readStorySummaries(
      dated.slice(from, from + batch).map((row) => row.id),
      now,
    );
    kept.push(...[...summaries.values()].map(entriesOf).filter((entries) => entries.length > 0));
  }
  const items = kept
    .flat()
    .sort((a, b) => (a.day.start < b.day.start ? -1 : a.day.start > b.day.start ? 1 : b.latest - a.latest))
    .slice(0, q.limit)
    .map(({ latest: _latest, ...item }) => item);
  return { ...(await v3Envelope(now)), today, items };
}
