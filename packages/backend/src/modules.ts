import type { JobLane } from "@amp/contracts/jobs";
import type { Db, Tx } from "./db.ts";
import type { FastifyInstance } from "fastify";
import type { PgBoss, WorkOptions } from "pg-boss";
import type { Finding } from "./notify/feishu.ts";
export type { Finding } from "./notify/feishu.ts";
/** Extension hooks installed by process entry points; the engine does not import site extensions. */
export interface Scheduled {
  name: string;
  cron: string;
  run: () => Promise<unknown>;
  missed?: "skip" | "once";
  when?: () => boolean;
}
/** A module-owned queue. The handler receives every item in the requested batch. */
export interface ModuleQueue<T = never> {
  name: string;
  options: NonNullable<Parameters<PgBoss["createQueue"]>[1]>;
  worker: WorkOptions;
  run: (data: T[]) => Promise<unknown>;
}
export function defineQueue<T>(queue: ModuleQueue<T>): ModuleQueue<T> {
  return queue;
}
/** What a module adds to /llms.txt: the public API entries it answers. */
export interface LlmsLines {
  api?: string[];
}
export interface SitemapEntry {
  loc: string;
  revision?: string;
  lastmod?: Date | null;
  changefreq?: string;
  priority?: number;
}
/** A verified directory committed a changed material; an installed module owns its next processing step. */
export interface MaterialDiscovered {
  lane: JobLane;
  sourceId: string;
  materialId: string;
  directoryHash: string;
}
/** A receipt whose unknown outcome was just released (automatically or by an operator), inside the release transaction. */
export interface ReleasedReceipt {
  purpose: string;
  subject: string | null;
  request: unknown;
}
/** Per-source counts of what a module archived, for the source coverage table. */
export interface SourceOriginalEvidence {
  source_id: string;
  originals: number;
}
export interface ServerModule {
  name: string;
  on?: {
    materialDiscovered?: (data: MaterialDiscovered, tx: Tx) => Promise<boolean>;
    /** Resume the module's own work behind a released receipt; true when it took the receipt. */
    receiptReleased?: (receipt: ReleasedReceipt, db: Db) => Promise<boolean>;
  };
  http?: (app: FastifyInstance) => void | Promise<void>;
  schedules?: readonly Scheduled[];
  queues?: readonly ModuleQueue[];
  /** Protected administrative extensions; never registered on the legacy reader-only API. */
  admin?: {
    http?: (app: FastifyInstance) => void | Promise<void>;
  };
  llms?: () => LlmsLines;
  sitemap?: { entries?: () => Promise<SitemapEntry[]> };
  alerts?: (now: number) => Promise<Finding[]>;
  sourceHealth?: (now: number) => Promise<string[]>;
  /** Per-source counts of what this module archived, for the source coverage table. */
  sourceEvidence?: (sourceIds: string[]) => Promise<SourceOriginalEvidence[]>;
}
export function defineServerModule(module: ServerModule): ServerModule {
  return module;
}
let installed: readonly ServerModule[] = [];
export function installModules(modules: readonly ServerModule[]): void {
  const names = new Set<string>();
  for (const module of modules) {
    if (!module.name.trim() || names.has(module.name)) throw new Error(`Invalid or duplicate module: ${module.name}`);
    names.add(module.name);
  }
  installed = [...modules];
}
export function serverModules(): readonly ServerModule[] {
  return installed;
}
/** The material and its follow-up job commit together; an unhandled notification must not be lost. */
export async function emitMaterialDiscovered(data: MaterialDiscovered, tx: Tx): Promise<void> {
  let handled = false;
  for (const module of installed) {
    if (await module.on?.materialDiscovered?.(data, tx)) handled = true;
  }
  if (!handled) throw new Error(`No module accepted material discovery for lane ${data.lane}`);
}
/** First module that resumes the work behind a released receipt wins; errors roll back the release transaction. */
export async function emitReceiptReleased(receipt: ReleasedReceipt, db: Db): Promise<boolean> {
  for (const module of installed) {
    if (await module.on?.receiptReleased?.(receipt, db)) return true;
  }
  return false;
}

/** Validate the complete active set before registering any timers. */
export function scheduledTasks(engine: readonly Scheduled[]): readonly Scheduled[] {
  const tasks = [...engine, ...installed.flatMap((module) => module.schedules ?? [])].filter((task) => task.when?.() ?? true);
  const names = new Set<string>();
  for (const task of tasks) {
    if (!task.name.trim() || names.has(task.name)) throw new Error(`Invalid or duplicate schedule: ${task.name}`);
    names.add(task.name);
  }
  return tasks;
}
