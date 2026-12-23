// The event page's sections by the names their links use (TASK-1043). Apart from the sections themselves, so a page that
// only links to one does not load them.

/** The page's anchors. The first four are the old page's, so links shared before still land on their section. */
export const SECTION = {
  overview: "event-overview",
  timeline: "event-storyline",
  reports: "event-reports",
  heat: "event-heat",
  changes: "event-changes",
  next: "event-next",
  summary: "event-summary",
  evidence: "event-evidence",
  outlets: "event-outlets",
  related: "event-related",
  background: "event-background",
} as const;
