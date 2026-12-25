import type { JobLane } from "./jobs.ts";

/** A verified directory committed a changed material; an installed module owns its next processing step. */
export interface MaterialDiscovered {
  lane: JobLane;
  sourceId: string;
  materialId: string;
  directoryHash: string;
}

/** Optional marks supplied by an installed module, using local assets or a text fallback. */
export interface ModuleBrand {
  src: string | null;
  monogram: string;
  raster: boolean;
}
export interface ModuleTopicSummary {
  brand?: ModuleBrand;
  slug: string;
  name: string;
  group: "company" | "field" | "genre" | "project";
  definition: string;
  total: number;
  recent: number;
  indexable: boolean;
  latestAt: string | null;
  basis: "selected" | "all";
}
export type ModuleTopicMember = import("./site.ts").FeedItemSummary;

export type ModuleNavigationCounts = Partial<Record<string, number>>;
