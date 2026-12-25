/**
 * When the policy exam is sat (TASK-1061). A paper is sat whole before it gives a qualification, five of its originals
 * every week after that, and whole again as soon as one of these goes wrong. No database and no clock here.
 */
import { sha256 } from "@amp/backend/lib/ids";
import { noise, type Paper } from "./paper.ts";

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** Whole papers sat in any seven days, and sittings that settled nothing: more than that needs a person to look. */
export const FULL_A_WEEK = 3;
export const VOID_A_WEEK = 3;
/** A sitting that is not done after so long is given up; the next one starts anew. */
export const LONGEST_SITTING_MS = 3 * DAY;

export interface PastSitting {
  id: string;
  kind: "full" | "spot";
  status: "running" | "passed" | "failed" | "void" | "dropped";
  /** The program and the models it examines. */
  program: string;
  routes: string;
  startedAt: Date;
  finishedAt: Date | null;
}
export interface Standing {
  program: string;
  routes: string;
  held: boolean;
  /** Sittings of this paper that count, whatever they came to. */
  sittings: readonly PastSitting[];
  /** The qualification that stands for this paper, program and models; `checkedAt` is when a sitting last confirmed it. */
  release: { checkedAt: Date; validUntil: Date } | null;
}
export type Due =
  | { sit: "full" | "spot" }
  | { goOn: string }
  /** held: a person stopped it. confirmed: nothing is due. failed: nothing has changed since. void, full: enough for this week. */
  | { rest: "held" | "confirmed" | "failed" | "void" | "full" };

export const sameExaminee = (one: Pick<PastSitting, "program" | "routes">, other: Pick<PastSitting, "program" | "routes">) =>
  one.program === other.program && one.routes === other.routes;

/** Whether a sitting that is not finished is still worth finishing. */
export const stillWanted = (sitting: PastSitting, standing: Pick<Standing, "program" | "routes">, now: Date) =>
  sameExaminee(sitting, standing) && now.getTime() - sitting.startedAt.getTime() < LONGEST_SITTING_MS;

export function dueSitting(standing: Standing, now: Date): Due {
  const { held, sittings, release } = standing;
  if (held) return { rest: "held" };
  const running = sittings.find((row) => row.status === "running" && stillWanted(row, standing, now));
  if (running) return { goOn: running.id };
  const thisWeek = sittings.filter((row) => now.getTime() - row.startedAt.getTime() < WEEK);
  const own = sittings.filter((row) => sameExaminee(row, standing)).sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  if (own.filter((row) => row.status === "void" && thisWeek.includes(row)).length >= VOID_A_WEEK) return { rest: "void" };
  const whole = (): Due => (thisWeek.filter((row) => row.kind === "full").length >= FULL_A_WEEK ? { rest: "full" } : { sit: "full" });
  const settled = own.find((row) => row.status === "passed" || row.status === "failed");
  if (release) {
    // None that counts: a person wants it sat anew. One after the last that confirmed it: it went wrong, or other models
    // answered than the release names.
    if (!settled || settled.finishedAt! > release.checkedAt) return whole();
    // It was cut short while another program was at work, and now this one is back: a check gives it its thirty days again.
    const ends = release.validUntil.getTime() - now.getTime() < WEEK;
    return ends || now.getTime() - release.checkedAt.getTime() >= WEEK ? { sit: "spot" } : { rest: "confirmed" };
  }
  // The same program with the same models would only be asked again until it happens to pass.
  if (own.find((row) => row.kind === "full" && ["passed", "failed"].includes(row.status))?.status === "failed") return { rest: "failed" };
  return whole();
}

/** Originals of a weekly check: four the site shows and one it keeps out, more where they hold too few days and amounts. */
const SHOWN = 4;
/** Days and amounts, three to a page at most, that false pages can be made of; the exam wants six (sitting.ts), some go untold. */
const TO_ALTER = 8;

/** The originals of the `nth` weekly check, in an order of their own, so that each has its turn within weeks. */
export function spotDocuments(paper: Paper, nth: number): string[] {
  const order = paper.documents.map((row) => row.document).sort((a, b) => sha256(paper.fingerprint + a).localeCompare(sha256(paper.fingerprint + b)));
  const out = order.filter((document) => noise(paper, document)),
    shown = order.filter((document) => !noise(paper, document));
  const alterable = (document: string) =>
    Math.min(3, paper.items.filter((row) => row.document === document && (row.aspect === "date" || row.aspect === "amount")).length);
  const chosen: string[] = [];
  for (let step = 0; step < shown.length; step++) {
    if (chosen.length >= SHOWN && chosen.reduce((sum, document) => sum + alterable(document), 0) >= TO_ALTER) break;
    chosen.push(shown[(nth * SHOWN + step) % shown.length]!);
  }
  return [...chosen, ...(out.length ? [out[nth % out.length]!] : [])];
}
