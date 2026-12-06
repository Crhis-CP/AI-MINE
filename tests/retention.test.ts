// Housekeeping (TASK-0772): share cards are kept a week, proxied images a month; completed jobs are pruned hourly.
import "./setup.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { config } from "@amp/backend/config";
import { closeDb } from "@amp/backend/db";
import { getBoss, stopBoss } from "@amp/backend/jobs/queue";
import { dailyRetention, hourlyQueueRetention, SHARE_CARD_CACHE_DAYS } from "@amp/backend/operations/retention";
import { SCHEDULES } from "../apps/worker/src/schedules.ts";

after(async () => {
  await stopBoss();
  await closeDb();
});

test("share cards older than a week and proxied images older than a month are removed; newer ones stay", async () => {
  assert.equal(SHARE_CARD_CACHE_DAYS, 7);
  await getBoss();
  const now = new Date();
  const file = (dir: string, name: string, days: number) => {
    const folder = path.join(config.dataDir, dir, "ab");
    mkdirSync(folder, { recursive: true });
    const target = path.join(folder, name);
    writeFileSync(target, "x");
    const at = new Date(now.getTime() - days * 86400_000);
    utimesSync(target, at, at);
    return target;
  };
  const oldCard = file("ogcache", "old.png", 8);
  const newCard = file("ogcache", "new.png", 6);
  const weekImage = file("imgcache", "week.webp", 8);
  const oldImage = file("imgcache", "old.webp", 31);
  const result = await dailyRetention(now);
  assert.equal(existsSync(oldCard), false);
  assert.equal(existsSync(newCard), true);
  assert.equal(existsSync(weekImage), true, "proxied images keep their month");
  assert.equal(existsSync(oldImage), false);
  assert.ok(result.prunedCache >= 2);
});

test("completed jobs are pruned hourly in bounded runs (TASK-0772)", async () => {
  const schedule = SCHEDULES.find((s) => s.name === "ops.queue-retention");
  assert.equal(schedule?.cron, "25 * * * *");
  const result = await hourlyQueueRetention(new Date());
  assert.equal(result.stoppedBy, "done");
  assert.equal(result.remaining, 0);
});
