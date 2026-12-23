import "./setup.ts";
// First-party visit statistics (TASK-0571): the beacon, the batch write, daily and monthly visitors under rotating
// salts, the count job's deletion of salts and key sets, and the admin overview behind sign-in.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sql, closeDb } from "@amp/backend/db";
import { config } from "@amp/backend/config";
import { beijingDate, addDays } from "@amp/contracts/time";
import { VisitOverview } from "@amp/contracts/http/private";
import { installModules, serverModules } from "@amp/backend/modules";
import { buildApp } from "./site-app.ts";
import {
  countVisits,
  flushVisits,
  fromBrowser,
  PAGES_PER_CLIENT_PER_DAY,
  recordVisit,
  visitOverview,
  visitWriteStats,
} from "../modules/site-admin/backend/visits.ts";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const OWN = ["aimine.example"];
const original = { modules: serverModules(), admin: config.devAdmin, host: config.privateHost };
after(async () => {
  installModules(original.modules);
  config.devAdmin = original.admin;
  config.privateHost = original.host;
  await closeDb();
});

const at = (iso: string) => new Date(iso);
const hit = (now: Date, address: string, userAgent: string, path: string, extra: { referrer?: string; headers?: Record<string, string> } = {}) =>
  recordVisit({
    path,
    address,
    userAgent,
    referrer: extra.referrer ?? null,
    headers: { "sec-fetch-site": "same-origin", ...extra.headers },
    ownHosts: OWN,
    now,
  });
const rows = async (table: string) => (await sql.unsafe(`SELECT * FROM ops.${table} ORDER BY 1,2`)) as Record<string, unknown>[];
const count = async (table: string, where = "true") => Number((await sql.unsafe(`SELECT count(*)::int AS n FROM ops.${table} WHERE ${where}`))[0]!.n);
const salts = async () =>
  (await sql`SELECT period,to_char(starts_on,'YYYY-MM-DD') AS starts_on FROM ops.visit_salts ORDER BY 1,2`).map((r) => `${r.period}:${r.starts_on}`);

test("daily visitors use the day's salt, monthly visitors the month's; the count job keeps only counts", async () => {
  // Beijing 2026-11-03 10:00.
  const d1 = at("2026-11-03T02:00:00Z");
  assert.equal(hit(d1, "203.0.113.7", CHROME, "/items/abc"), true);
  // The same page again the same day is the same view (TASK-1001); a query never makes it another page.
  assert.equal(hit(d1, "203.0.113.7", CHROME, "/items/abc?from=list"), false);
  assert.equal(hit(d1, "203.0.113.7", CHROME, "/en/all"), true);
  assert.equal(hit(d1, "198.51.100.9", IPHONE, "/", { referrer: "https://www.baidu.com/s?wd=%E9%94%82" }), true);
  assert.equal(hit(d1, "198.51.100.9", IPHONE, "/all", { referrer: "https://aimine.example/" }), true);
  // Not page views: a crawler, a prefetch, the admin, a file, an unknown address.
  assert.equal(hit(d1, "192.0.2.1", "Mozilla/5.0 (compatible; Googlebot/2.1)", "/"), false);
  assert.equal(hit(d1, "203.0.113.7", CHROME, "/items/abc", { headers: { "sec-purpose": "prefetch" } }), false);
  assert.equal(hit(d1, "203.0.113.7", CHROME, "/admin/visits"), false);
  assert.equal(hit(d1, "203.0.113.7", CHROME, "/assets/app.js"), false);
  assert.equal(hit(d1, "203.0.113.7", CHROME, "/no-such-page"), false);
  await flushVisits(d1);

  assert.deepEqual(
    (await rows("visit_days")).map((r) => [beijingDate(r.day as Date), r.page_views, r.english_views, r.visitors]),
    [["2026-11-03", 4, 1, null]],
  );
  assert.deepEqual(
    (await rows("visit_days")).map((r) => [r.repeat_views, r.machine_views]),
    [[1, 1]],
    "the repeat and the crawler are kept as counts, not views; a prefetch or a non-reader page is neither",
  );
  assert.deepEqual(
    (await sql`SELECT path,route,views FROM ops.visit_pages ORDER BY path`).map((r) => [r.path, r.route, r.views]),
    [
      ["/", "/", 1],
      ["/all", "/all", 2],
      ["/items/abc", "/items/:id", 1],
    ],
  );
  assert.deepEqual(
    (await sql`SELECT host,views FROM ops.visit_referrers`).map((r) => [r.host, r.views]),
    [["baidu.com", 1]],
  );
  assert.deepEqual(
    (await sql`SELECT device,views FROM ops.visit_devices ORDER BY device`).map((r) => [r.device, r.views]),
    [
      ["desktop", 2],
      ["phone", 2],
    ],
  );
  assert.equal(await count("visit_day_keys"), 2, "same address and browser on one day is one visitor");
  assert.equal(await count("visit_month_keys"), 2);
  assert.deepEqual(await salts(), ["day:2026-11-03", "month:2026-11-01"]);
  // Only HMAC keys are stored: no address or browser string anywhere in the statistics.
  const stored = JSON.stringify(await Promise.all(["visit_day_keys", "visit_month_keys", "visit_pages", "visit_referrers"].map(rows)));
  for (const raw of ["203.0.113.7", "198.51.100.9", "Chrome/130", "iPhone"]) assert.ok(!stored.includes(raw), raw);

  // Next day: a new day salt, so the same visitor counts again for the day, but once for the month.
  const d2 = at("2026-11-04T03:00:00Z");
  hit(d2, "203.0.113.7", CHROME, "/");
  await flushVisits(d2);
  assert.equal(await count("visit_day_keys", "day='2026-11-04'"), 1);
  assert.equal(await count("visit_month_keys"), 2, "the same visitor in the same month is one monthly visitor");
  assert.deepEqual(await salts(), ["day:2026-11-03", "day:2026-11-04", "month:2026-11-01"]);
  const [k3] = await sql`SELECT visitor FROM ops.visit_day_keys WHERE day='2026-11-03' AND device='desktop'`;
  const [k4] = await sql`SELECT visitor FROM ops.visit_day_keys WHERE day='2026-11-04'`;
  assert.notEqual(k3!.visitor, k4!.visitor, "day keys cannot be linked across days");

  const counted = await countVisits(d2);
  assert.equal(counted.deleted.salts, 1, "the ended day's salt is destroyed");
  assert.deepEqual(await salts(), ["day:2026-11-04", "month:2026-11-01"]);
  assert.deepEqual(
    (await sql`SELECT to_char(day,'YYYY-MM-DD') AS day,visitors FROM ops.visit_days ORDER BY day`).map((r) => [r.day, r.visitors]),
    [
      ["2026-11-03", 2],
      ["2026-11-04", 1],
    ],
  );
  assert.equal(await count("visit_day_keys", "day='2026-11-03'"), 2, "yesterday's keys stay one more day");

  // A late write for a day whose salt is gone keeps its page view but never re-creates the salt or a key.
  hit(d1, "203.0.113.7", CHROME, "/hot");
  await flushVisits(d2);
  assert.deepEqual(await salts(), ["day:2026-11-04", "month:2026-11-01"]);
  assert.equal(await count("visit_day_keys", "day='2026-11-03'"), 2);
  assert.equal((await sql`SELECT page_views FROM ops.visit_days WHERE day='2026-11-03'`)[0]!.page_views, 5);

  // Two days later the day's key set is deleted; its counts stay.
  await countVisits(at("2026-11-05T01:00:00Z"));
  assert.equal(await count("visit_day_keys", "day='2026-11-03'"), 0);
  assert.equal(await count("visit_day_keys", "day='2026-11-04'"), 1);
  assert.equal((await sql`SELECT visitors FROM ops.visit_days WHERE day='2026-11-03'`)[0]!.visitors, 2);
  assert.deepEqual(
    (await sql`SELECT device,visitors FROM ops.visit_devices WHERE day='2026-11-03' ORDER BY device`).map((r) => [r.device, r.visitors]),
    [
      ["desktop", 1],
      ["phone", 1],
    ],
  );

  // A new month: a new month salt; November is counted, its salt destroyed, and its keys deleted on 2 December.
  const dec1 = at("2026-12-01T02:00:00Z");
  hit(dec1, "203.0.113.7", CHROME, "/");
  await flushVisits(dec1);
  await countVisits(dec1);
  assert.deepEqual(await salts(), ["day:2026-12-01", "month:2026-12-01"]);
  assert.equal(await count("visit_month_keys", "month='2026-11-01'"), 2, "last month's keys stay through the 1st");
  await countVisits(at("2026-12-02T02:00:00Z"));
  assert.equal(await count("visit_month_keys", "month='2026-11-01'"), 0);
  assert.equal(await count("visit_day_keys", "day < '2026-12-01'"), 0);
  assert.deepEqual(await salts(), ["month:2026-12-01"]);
  assert.deepEqual(
    (await sql`SELECT to_char(month,'YYYY-MM') AS month,visitors FROM ops.visit_months ORDER BY month`).map((r) => [r.month, r.visitors]),
    [
      ["2026-11", 2],
      ["2026-12", 1],
    ],
  );

  // The overview reads the kept counts.
  const overview = await visitOverview(at("2026-12-02T04:00:00Z"));
  assert.equal(overview.since, "2026-11-03");
  assert.deepEqual(overview.cards.last_month, { visitors: 2, page_views: 6 });
  assert.deepEqual(overview.cards.this_month, { visitors: 1, page_views: 1 });
  assert.deepEqual(overview.cards.yesterday, { visitors: 1, page_views: 1 });
  assert.equal(overview.cards.today.page_views, 0);
  assert.deepEqual(
    overview.months.slice(-2).map((m) => [m.month, m.visitors, m.page_views]),
    [
      ["2026-11", 2, 6],
      ["2026-12", 1, 1],
    ],
  );
  assert.equal(overview.days.length, 30);
  assert.equal(overview.days.at(-1)!.day, "2026-12-02");
  assert.deepEqual(overview.pages.month[0], { route: "/", path: "/", views: 3, title: null });
  assert.deepEqual(overview.referrers.month, [{ host: "baidu.com", views: 1 }]);
});

test("a page counts once per client and day: reloads, a loop or coming back later add nothing; another page, client or day counts", async () => {
  await sql`TRUNCATE ops.visit_days,ops.visit_pages,ops.visit_referrers,ops.visit_devices,ops.visit_day_keys,ops.visit_month_keys,ops.visit_months,ops.visit_salts`;
  const start = Date.parse("2026-11-12T04:00:00Z");
  // Every 6 seconds for two hours, as the 2026-11-12 /feedback counts looked.
  let counted = 0;
  for (let t = 0; t < 2 * 3600_000; t += 6_000) if (hit(new Date(start + t), "203.0.113.50", CHROME, "/feedback")) counted += 1;
  assert.equal(counted, 1, "one view however often it is reloaded");
  assert.equal(hit(new Date(start + 5 * 3600_000), "203.0.113.50", CHROME, "/feedback"), false, "coming back the same evening");
  assert.equal(hit(new Date(start + 5 * 3600_000), "203.0.113.50", CHROME, "/en/feedback"), false, "the English page is the same page");
  const at10 = new Date(start + 10 * 60_000);
  assert.equal(hit(at10, "203.0.113.50", CHROME, "/all"), true, "another page");
  assert.equal(hit(at10, "203.0.113.51", CHROME, "/feedback"), true, "another reader");
  assert.equal(hit(at10, "203.0.113.50", IPHONE, "/feedback"), true, "the same network on another browser");
  // Two different originals fold into one route in the counts, but are two pages to the reader.
  assert.equal(hit(at10, "203.0.113.50", CHROME, "/items/a/original"), true);
  assert.equal(hit(at10, "203.0.113.50", CHROME, "/items/b/original"), true);
  // Past Beijing midnight the same page counts again, so the new day has this visitor.
  const midnight = Date.parse("2026-11-12T15:59:00Z");
  assert.equal(hit(new Date(midnight), "203.0.113.52", CHROME, "/feedback"), true);
  await flushVisits(new Date(midnight)); // written on its own day, so the day's visitors are kept
  assert.equal(hit(new Date(midnight + 60_000), "203.0.113.52", CHROME, "/feedback"), true, "a new day");
  await flushVisits(new Date(midnight + 2 * 60_000));
  assert.equal(await count("visit_day_keys", "day = '2026-11-13'"), 1, "the visitor of the new day");
  assert.deepEqual(
    (await sql`SELECT path,views FROM ops.visit_pages WHERE day = '2026-11-12' ORDER BY path`).map((r) => [r.path, r.views]),
    [
      ["/all", 1],
      ["/feedback", 4],
      ["/items/:id/original", 2],
    ],
  );
  // No page of a day has more views than the day has readers' page views, and none more than its visitors.
  const [{ most, visitors }] =
    (await sql`SELECT max(p.views)::int AS most,(SELECT count(*)::int FROM ops.visit_day_keys k WHERE k.day = '2026-11-12') AS visitors
    FROM ops.visit_pages p WHERE p.day = '2026-11-12'`) as unknown as [{ most: number; visitors: number }];
  assert.ok(most <= visitors, `${most} views of one page, ${visitors} visitors`);
});

test("a client opening more than a hundred pages in a day reads like a machine; a script that names Chrome without its headers is not a page", async () => {
  await sql`TRUNCATE ops.visit_days,ops.visit_pages,ops.visit_referrers,ops.visit_devices,ops.visit_day_keys,ops.visit_month_keys,ops.visit_months,ops.visit_salts`;
  const start = Date.parse("2026-11-14T02:00:00Z");
  let counted = 0;
  for (let i = 0; i < 150; i++) if (hit(new Date(start + i * 60_000), "203.0.113.70", CHROME, `/items/read-${i}`)) counted += 1;
  assert.equal(counted, PAGES_PER_CLIENT_PER_DAY);
  assert.equal(hit(new Date(start + 151 * 60_000), "203.0.113.71", CHROME, "/items/read-0"), true, "another reader still counts");
  assert.equal(hit(new Date(start), "203.0.113.72", CHROME, "/items/x", { headers: { "sec-fetch-site": undefined as unknown as string } }), false);
  assert.equal(fromBrowser(CHROME, {}), false, "a recent Chrome always sends Sec-Fetch-Site");
  assert.equal(fromBrowser(CHROME, { "sec-fetch-site": "same-origin" }), true);
  assert.equal(fromBrowser(IPHONE, {}), true, "older Safari does not send it");
  assert.equal(fromBrowser("Mozilla/5.0 (Linux; Android 9) AppleWebKit/537.36 Chrome/57.0 Mobile Safari/537.36 MicroMessenger/7.0", {}), true);
  assert.equal(fromBrowser("Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0", {}), false);
  await flushVisits(new Date(start + 152 * 60_000));
});

test("a batch holding only beacons that were not page views writes their counts and nothing else", async () => {
  await sql`TRUNCATE ops.visit_days,ops.visit_pages,ops.visit_referrers,ops.visit_devices,ops.visit_day_keys,ops.visit_month_keys,ops.visit_months,ops.visit_salts`;
  const now = at("2026-11-15T03:00:00Z");
  const failed = visitWriteStats.failedWrites;
  assert.equal(hit(now, "203.0.113.80", "curl/8.0", "/items/a"), false);
  assert.equal(hit(now, "203.0.113.81", CHROME, "/items/a", { headers: { "sec-fetch-site": undefined as unknown as string } }), false);
  await flushVisits(at("2026-11-15T03:01:00Z"));
  assert.equal(visitWriteStats.failedWrites, failed);
  const [day] = await sql`SELECT page_views,repeat_views,machine_views FROM ops.visit_days WHERE day='2026-11-15'`;
  assert.deepEqual({ ...day }, { page_views: 0, repeat_views: 0, machine_views: 2 });
  assert.equal(await count("visit_pages"), 0);
  assert.equal(await count("visit_devices"), 0);
});

test("one network sending made-up item addresses cannot fill the day's list of pages", async () => {
  await sql`TRUNCATE ops.visit_days,ops.visit_pages,ops.visit_referrers,ops.visit_devices,ops.visit_day_keys,ops.visit_month_keys,ops.visit_months,ops.visit_salts`;
  const start = Date.parse("2026-11-20T04:00:00Z");
  // 300 invented items over five hours, rotating inside one IPv6 /64 and under the per-minute cap.
  for (let i = 0; i < 300; i++) hit(new Date(start + i * 60_000), `2001:db8:5:6::${(i + 1).toString(16)}`, CHROME, `/items/fake-${i}`);
  // A reader afterwards still gets a line for the page they read.
  assert.equal(hit(new Date(start + 301 * 60_000), "203.0.113.60", CHROME, "/items/real-one"), true);
  await flushVisits(new Date(start + 302 * 60_000));
  const rows = await sql<{ path: string; views: number }[]>`SELECT path,views FROM ops.visit_pages WHERE day='2026-11-20'`;
  const views = new Map(rows.map((r) => [r.path, Number(r.views)]));
  assert.equal(rows.filter((r) => r.path.startsWith("/items/fake-")).length, 200, "one network adds at most 200 addresses a day");
  assert.equal(views.get("/items/:id"), 100, "the rest still count, under the route");
  assert.equal(views.get("/items/real-one"), 1);
  // The quota is held under a keyed digest of the network, never the address itself.
  const { networkQuotaKey } = await import("../modules/site-admin/backend/visits.ts");
  assert.equal(networkQuotaKey("2001:db8:5:6::1"), networkQuotaKey("2001:db8:5:6::2"));
  assert.notEqual(networkQuotaKey("203.0.113.60"), networkQuotaKey("203.0.113.61"));
  for (const address of ["203.0.113.60", "2001:db8:5:6::1"]) {
    const key = networkQuotaKey(address);
    assert.ok(!key.includes(address) && /^[\w-]{43}$/.test(key), key);
  }
});

test("the beacon answers 204 and counts only reader pages; the overview needs a signed-in operator", async () => {
  await sql`TRUNCATE ops.visit_days,ops.visit_pages,ops.visit_referrers,ops.visit_devices,ops.visit_day_keys,ops.visit_month_keys,ops.visit_months,ops.visit_salts`;
  config.privateHost = "visits.private.test";
  config.devAdmin = null;
  const app = await buildApp();
  after(() => app.close());
  const beacon = (body: unknown, headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url: "/api/site/visit",
      headers: { "content-type": "text/plain;charset=UTF-8", "user-agent": IPHONE, "x-forwarded-for": "198.51.100.20", ...headers },
      payload: typeof body === "string" ? body : JSON.stringify(body),
    });
  for (const response of [
    await beacon({ path: "/items/abc", referrer: "https://www.google.com/" }),
    await beacon({ path: "/en/policies" }),
    await beacon({ path: "/items/abc" }, { "x-forwarded-for": "198.51.100.21", "user-agent": CHROME, "sec-fetch-site": "same-origin" }),
    await beacon({ path: "/hot" }, { "x-forwarded-for": "198.51.100.22", "user-agent": CHROME }),
    await beacon({ path: "/" }, { "user-agent": "curl/8.5.0" }),
    await beacon({ path: "/" }, { "sec-purpose": "prefetch" }),
    await beacon({ path: "/" }, { "sec-fetch-site": "cross-site" }),
    await beacon({ path: "/admin" }),
    await beacon("not json"),
    await beacon({ path: "/", extra: true }),
  ]) {
    assert.equal(response.statusCode, 204, response.body);
    assert.equal(response.body, "");
    assert.equal(response.headers["set-cookie"], undefined);
    assert.equal(response.headers["cache-control"], "no-store");
  }
  await flushVisits();

  const read = (headers: Record<string, string> = {}) =>
    app.inject({ url: "/api/admin/visits", headers: { "x-forwarded-host": config.privateHost!, ...headers } });
  assert.equal((await read()).statusCode, 401);
  assert.equal((await app.inject({ url: "/api/admin/visits" })).statusCode, 404, "hidden without the admin host");
  config.devAdmin = { displayName: "Synthetic operator" };
  const response = await read();
  assert.equal(response.statusCode, 200, response.body);
  const overview = VisitOverview.parse(response.json());
  assert.equal(overview.today, beijingDate(new Date()));
  assert.deepEqual(overview.cards.today, { visitors: 2, page_views: 3 });
  assert.equal(overview.days.at(-1)!.english_views, 1);
  assert.deepEqual(overview.referrers.week, [{ host: "google.com", views: 1 }]);
  assert.deepEqual(
    overview.pages.week.map((p) => [p.path, p.views]),
    [
      ["/items/abc", 2],
      ["/policies", 1],
    ],
  );
  assert.deepEqual(
    overview.devices.map((d) => [d.device, d.views]),
    [
      ["phone", 2],
      ["desktop", 1],
    ],
  );
  assert.equal(overview.since, beijingDate(new Date()));
  assert.equal(overview.cards.yesterday.visitors, null, "no figures before counting started: shown as —, never 0");
  assert.ok(!response.body.includes("198.51.100") && !response.body.includes("iPhone"));
  // Fixture data for yesterday reaches the cards and the 30-day series.
  const yesterday = addDays(beijingDate(new Date()), -1);
  await sql`INSERT INTO ops.visit_days(day,page_views,english_views,visitors,counted_at) VALUES(${yesterday}::date,40,4,12,now())`;
  const again = VisitOverview.parse((await read()).json());
  assert.deepEqual(again.cards.yesterday, { visitors: 12, page_views: 40 });
  assert.equal(again.cards.week_average.days, 1);
  assert.equal(again.cards.week_average.visitors, 12);
});

test("a salt from a rolled-back write is not reused: the next write creates and stores the salt it uses", async () => {
  // Beijing 2026-01-10 10:00: a month no earlier test touches, and one that is over, so the tests of today never reach it.
  const now = at("2026-01-10T02:00:00Z");
  await sql.unsafe(`CREATE FUNCTION ops.fail_visit_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$;
    CREATE TRIGGER fail_visit_write BEFORE INSERT ON ops.visit_days FOR EACH ROW EXECUTE FUNCTION ops.fail_visit_write();`);
  const failedBefore = visitWriteStats.failedWrites;
  assert.equal(hit(now, "203.0.113.50", CHROME, "/all"), true);
  await flushVisits(now);
  assert.equal(visitWriteStats.failedWrites, failedBefore + 1, "the injected failure dropped the batch");
  assert.equal(await count("visit_salts", "starts_on < '2026-02-01'"), 0, "the salt rolled back with the write");
  await sql.unsafe(`DROP TRIGGER fail_visit_write ON ops.visit_days; DROP FUNCTION ops.fail_visit_write();`);

  // Another page: the first view of /all was counted (then lost with the batch), so /all again would be a repeat.
  assert.equal(hit(now, "203.0.113.50", CHROME, "/hot"), true);
  await flushVisits(now);
  const stored = await sql<{ period: string; salt: Buffer }[]>`SELECT period, salt FROM ops.visit_salts WHERE starts_on < '2026-02-01' ORDER BY 1`;
  assert.deepEqual(
    stored.map((r) => r.period),
    ["day", "month"],
    "the second write stored both salts",
  );
  assert.equal(await count("visit_day_keys", "day = '2026-01-10'"), 1);
});
