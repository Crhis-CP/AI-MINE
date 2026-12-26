// The changelog file (industry/changelog.json, TASK-0038): the real file passes the same check the API runs
// when it loads it, carries none of the review notes written beside the Owner's preview, and a bad file is
// refused instead of losing entries quietly (PG-13). No database.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import {
  type Changelog,
  type ChangelogCopyEdit,
  loadChangelog,
  mergeReleaseRecords,
  publishedNoteRewrite,
  readerChangelogCopy,
  readerWordingProblem,
  validateChangelog,
  validateReleaseNote,
} from "@amp/backend/site/meta";
import { createHash } from "node:crypto";

const text = readFileSync(new URL("../industry/changelog.json", import.meta.url), "utf8");

test("reader copy edits preserve the original release and apply only to its exact observed wording", () => {
  const original = { date: "2026-10-18", time: "22:20", kind: "更新" as const, title: "合成原说明", body: ["合成旧文案"] };
  const history = { latestVersion: "2026-10-18T22:20", releases: [original] };
  const hash = createHash("sha256")
    .update(JSON.stringify({ date: original.date, time: original.time, title: original.title, body: original.body }))
    .digest("hex");
  const edit = {
    date: original.date,
    time: original.time,
    title: original.title,
    originalCopySha256: hash,
    copy: { title: "合成读者说明", body: ["合成使用入口。"] },
  };
  const changed = readerChangelogCopy(history, [edit]);
  assert.equal(changed.releases[0].title, edit.copy.title);
  assert.equal(changed.latestVersion, history.latestVersion);
  assert.equal(history.releases[0].title, "合成原说明");
  assert.deepEqual(readerChangelogCopy(history, [{ ...edit, originalCopySha256: "0".repeat(64) }]), history);
});

test("a copy edit of null takes a purely internal entry out of the public log; the newest remaining entry names the version", () => {
  const internal = { date: "2026-10-17", time: "03:09", kind: "优化" as const, title: "合成内部修复", body: ["合成说明"] };
  const reader = { date: "2026-10-14", time: "10:05", kind: "优化" as const, title: "合成读者变化", body: ["合成读者说明"] };
  const history = { latestVersion: "2026-10-17T03:09", releases: [internal, reader] };
  const hash = createHash("sha256")
    .update(JSON.stringify({ date: internal.date, time: internal.time, title: internal.title, body: internal.body }))
    .digest("hex");
  const hidden = readerChangelogCopy(history, [{ date: internal.date, time: internal.time, title: internal.title, originalCopySha256: hash, copy: null }]);
  assert.deepEqual(
    hidden.releases.map((r) => r.title),
    ["合成读者变化"],
  );
  assert.equal(hidden.latestVersion, "2026-10-14T10:05");
  assert.equal(history.releases.length, 2, "the original record is left as it was");
});

test("the real changelog passes: the first deploy's entries, then the 2.0 launch; no framework sample, no review notes", () => {
  const changelog = validateChangelog(JSON.parse(text));
  assert.deepEqual(loadChangelog(), changelog);
  // Owner 2026-11-07: every update shows its time. TASK-0568 gave the hand-written entries the Beijing time of the
  // event the repository records: the 2026-10-06 deploy of main 6290287 at 04:15Z (TASK-0038 delivery record), the
  // PR #207 branch commits that put the 2026-10-10 entries in (603e29a65d at 20:07Z on 10-09, recorded as “already on
  // the site”; b69b8f68ca at 02:54Z, which switched 精选 on). Entries without such a record keep their date alone (PG-13):
  // the six of 2026-10-10 first entered the repository on 2026-10-12, and the old site's records live in the old repository.
  const launchAt = changelog.releases.findIndex((r) => r.kind === "重大更新");
  assert.deepEqual(
    changelog.releases.slice(0, launchAt).map((r) => [r.date, r.time, r.title]),
    [
      ["2026-10-14", "00:19", "阅读、反馈与日报体验更新"],
      ["2026-10-10", undefined, "按国家、矿种和公司筛选更全"],
      ["2026-10-10", undefined, "外文稿先显示中文导读"],
      ["2026-10-10", undefined, "目前是测试版"],
      ["2026-10-10", undefined, "新闻按原始发布日期显示"],
      ["2026-10-10", undefined, "没有大事的期不再留空"],
      ["2026-10-10", undefined, "精选入口只留近三个月"],
      ["2026-10-10", "10:54", "首页换回精选"],
      ["2026-10-10", "04:07", "金属价格页开始显示官方报价"],
      ["2026-10-10", "04:07", "法规政策动态可以按国家查看"],
      ["2026-10-06", "12:15", "首页先展示最新矿业动态"],
      ["2026-10-06", "12:15", "金属价格：侧栏新增入口"],
      ["2026-10-06", "12:15", "全部动态更聚焦金属矿业"],
      ["2026-10-06", "12:15", "两个分类改名：矿山安全、技术与冶炼"],
      ["2026-10-06", "12:15", "事件进展更便于连续查阅"],
    ],
  );
  const launch = changelog.releases[launchAt]!;
  assert.deepEqual([launch.date, launch.time, launch.kind, launch.version], ["2026-10-06", "02:50", "重大更新", "2.0"]);
  assert.equal(changelog.latestVersion, "2026-10-14T00:19");
  assert.ok(!changelog.releases.some((r) => r.date === "2026-10-01"));
  // The entries still without a time are exactly those without a recorded event time; none is padded to 00:00.
  assert.deepEqual(
    changelog.releases.filter((r) => r.time === undefined).map((r) => r.date),
    ["2026-10-10", "2026-10-10", "2026-10-10", "2026-10-10", "2026-10-10", "2026-10-10", "2026-09-21", "2026-09-16", "2026-09-15", "2026-09-15", "2026-09-15"],
  );
  assert.ok(!changelog.releases.some((r) => r.time === "00:00"));
  assert.equal(changelog.releases.at(-1)!.date, "2026-09-15");
  assert.doesNotMatch(text, /来历|"note"/);
});

test("the backfilled times leave every copy edit on its registered release", () => {
  // Copy edits match a registered release on date, time, title and the hash of its original words (meta.ts). Each
  // edit's release is merged here beside the hand-written entries, now timed: every edit still applies, a null one
  // still takes its release out, and no hand-written entry is matched or changed by any edit.
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../industry/${name}`, import.meta.url), "utf8"));
  const edits: ChangelogCopyEdit[] = read("changelog-copy-edits.json");
  const base = validateChangelog(read("changelog.json"));
  const registered = edits.map((edit, i) => ({ date: edit.date, time: edit.time, kind: "优化" as const, title: edit.title, body: [`合成原文 ${i}`] }));
  const rebound = edits.map((edit, i) => {
    const r = registered[i]!;
    const hash = createHash("sha256")
      .update(JSON.stringify({ date: r.date, time: r.time, title: r.title, body: r.body }))
      .digest("hex");
    return { ...edit, originalCopySha256: hash };
  });
  const merged = mergeReleaseRecords(
    base,
    registered.map((release, i) => ({ sha: String(i).padStart(40, "0"), publishedAt: `${release.date}T00:00:00.000Z`, noteHash: "0".repeat(64), release })),
  );
  const shown = readerChangelogCopy(merged, rebound);
  for (const edit of edits) {
    const at = shown.releases.filter((r) => r.date === edit.date && r.time === edit.time);
    if (edit.copy === null) assert.ok(!at.some((r) => r.title === edit.title), `${edit.title} stays out of the log`);
    else
      assert.ok(
        at.some((r) => r.title === edit.copy!.title),
        `${edit.title} shows as ${edit.copy.title}`,
      );
  }
  for (const release of base.releases)
    assert.ok(
      shown.releases.some((r) => JSON.stringify(r) === JSON.stringify(release)),
      release.title,
    );
  for (const edit of edits)
    assert.ok(!base.releases.some((r) => r.date === edit.date && r.time === edit.time && r.title === edit.title), `${edit.title} is not a hand-written entry`);
});

/** A small valid changelog to break one field at a time. */
const valid = (): Changelog => ({
  latestVersion: "2026-10-06T02:50",
  releases: [
    { date: "2026-10-06", time: "02:50", kind: "重大更新", version: "2.0", title: "大版本", body: ["说明", "- 要点：内容"] },
    { date: "2026-10-03", kind: "公告", title: "公告", body: ["说明"] },
    { date: "2026-09-21", kind: "更新", title: "只有日期", body: ["说明"] },
    { date: "2026-09-21", time: "18:00", kind: "优化", title: "晚上", body: ["说明"] },
    { date: "2026-09-21", time: "09:30", kind: "优化", title: "早上", body: ["说明"] },
  ],
});

test("a valid file passes: within a day the date-only entries go first; latestVersion has a time only if the first entry does", () => {
  assert.doesNotThrow(() => validateChangelog(valid()));
  const dateFirst = valid();
  dateFirst.releases.shift();
  dateFirst.latestVersion = "2026-10-03";
  assert.doesNotThrow(() => validateChangelog(dateFirst));
  // The entries of the next deploy: written before it with the date alone, on the same day as the 02:50 launch.
  const nextDeploy = valid();
  nextDeploy.releases.unshift({ date: "2026-10-06", kind: "更新", title: "部署当天", body: ["说明"] });
  nextDeploy.latestVersion = "2026-10-06";
  assert.doesNotThrow(() => validateChangelog(nextDeploy));
});

test("bad files are refused with the field named", () => {
  const cases: Array<[string, (c: Changelog & Record<string, unknown>) => void, RegExp]> = [
    ["a review note beside an entry", (c) => Object.assign(c.releases[1]!, { note: "来历：新写" }), /unknown field "note"/],
    ["an extra top-level field", (c) => Object.assign(c, { draft: true }), /unknown field "draft"/],
    ["the old site's kind 修复", (c) => Object.assign(c.releases[1]!, { kind: "修复" }), /kind "修复"/],
    ["a time of 24:00", (c) => Object.assign(c.releases[3]!, { time: "24:00" }), /time "24:00"/],
    ["a time without its leading zero", (c) => Object.assign(c.releases[3]!, { time: "8:00" }), /time "8:00"/],
    ["a date without leading zeros", (c) => Object.assign(c.releases[1]!, { date: "2026-9-30" }), /date "2026-9-30"/],
    ["a date that does not exist", (c) => Object.assign(c.releases[1]!, { date: "2026-09-31" }), /date "2026-09-31"/],
    ["a month that does not exist", (c) => Object.assign(c.releases[1]!, { date: "2026-13-01" }), /releases\[1\]\.date "2026-13-01" is not a real/],
    ["a day past any month's end", (c) => Object.assign(c.releases[1]!, { date: "2026-10-32" }), /releases\[1\]\.date "2026-10-32" is not a real/],
    ["dates out of order", (c) => Object.assign(c.releases[1]!, { date: "2026-10-07" }), /releases\[1\] is newer/],
    ["times out of order within a day", (c) => Object.assign(c.releases[4]!, { time: "19:00" }), /releases\[4\] is newer/],
    ["a date-only entry after a timed one of the same day", (c) => delete c.releases[4]!.time, /releases\[4\] has no time/],
    ["a major update without a version", (c) => delete c.releases[0]!.version, /version/],
    ["a version on another kind", (c) => Object.assign(c.releases[1]!, { version: "1.1" }), /version/],
    ["a version that is not a number", (c) => Object.assign(c.releases[0]!, { version: "v2" }), /version/],
    ["an empty title", (c) => Object.assign(c.releases[1]!, { title: " " }), /title is empty/],
    ["no body", (c) => Object.assign(c.releases[1]!, { body: [] }), /body/],
    ["an empty line in the body", (c) => Object.assign(c.releases[1]!, { body: ["说明", ""] }), /body/],
    ["latestVersion not naming the first entry", (c) => Object.assign(c, { latestVersion: "2026-10-01T08:00" }), /latestVersion/],
    ["latestVersion without the first entry's time", (c) => Object.assign(c, { latestVersion: "2026-10-06" }), /latestVersion/],
    [
      "latestVersion with a time the first entry lacks",
      (c) => Object.assign(c, { releases: c.releases.slice(1), latestVersion: "2026-10-03T00:00" }),
      /latestVersion/,
    ],
    ["no entries", (c) => Object.assign(c, { releases: [] }), /non-empty/],
  ];
  for (const [name, breakIt, message] of cases) {
    const c = valid() as Changelog & Record<string, unknown>;
    breakIt(c);
    assert.throws(() => validateChangelog(c), message, name);
  }
});

const hashOf = (r: { date: string; time?: string; title: string; body: string[] }) =>
  createHash("sha256")
    .update(JSON.stringify({ date: r.date, time: r.time, title: r.title, body: r.body }))
    .digest("hex");

test("a copy edit can restate a registered release as a major update with its version", () => {
  const registered = { date: "2026-11-06", time: "11:21", kind: "更新" as const, title: "合成大改版", body: ["合成一", "合成二"] };
  const history = { latestVersion: "2026-11-06T11:21", releases: [registered] };
  const edit: ChangelogCopyEdit = {
    date: registered.date,
    time: registered.time,
    title: registered.title,
    originalCopySha256: hashOf(registered),
    copy: { kind: "重大更新", version: "2026.11", title: "合成主角上线", body: ["合成导语", "合成一"] },
  };
  const [shown] = readerChangelogCopy(history, [edit]).releases;
  assert.deepEqual([shown!.kind, shown!.version, shown!.title], ["重大更新", "2026.11", "合成主角上线"]);
  assert.equal(history.releases[0]!.kind, "更新", "the registered record is left as it was");
});

test("every public changelog line reads as a reader update, and the shipped note's public words are its rewrite", () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../industry/${name}`, import.meta.url), "utf8"));
  const edits: ChangelogCopyEdit[] = read("changelog-copy-edits.json");
  const lines = [
    ...validateChangelog(read("changelog.json")).releases.map((r) => [r.title, ...r.body]),
    ...edits.flatMap((e) => (e.copy ? [[e.copy.title, ...e.copy.body]] : [])),
  ];
  for (const entry of lines) {
    assert.equal(readerWordingProblem(entry), null, entry[0]);
    assert.notEqual(entry[0], "例行维护", "a maintenance record is not a reader entry");
  }
  for (const e of edits)
    if (e.copy)
      validateReleaseNote({ kind: e.copy.kind ?? "优化", title: e.copy.title, body: e.copy.body, ...(e.copy.version ? { version: e.copy.version } : {}) });
  // The pending note and notice are either already published (readers see the rewrite) or reader-clean as written.
  const { note, announcement } = read("release-note.json");
  if (announcement) assert.equal(announcement.kind, "公告");
  for (const pending of [note, announcement]) {
    if (!pending) continue;
    validateReleaseNote(pending);
    if (!publishedNoteRewrite(pending, edits)) assert.equal(readerWordingProblem([pending.title, ...pending.body]), null);
  }
  // The 2026-11-06 release shows as the 2026.11 major update, led by the news map.
  const major = edits.find((e) => e.date === "2026-11-06" && e.time === "11:21")?.copy;
  assert.deepEqual([major?.kind, major?.version], ["重大更新", "2026.11"]);
  assert.ok(
    major?.body.some((line) => line.includes("资讯地图")),
    "the news map leads the release",
  );
});

test("the reader changelog standard keeps small fixes out and its 2026-11-06 clean-up holds", () => {
  // Owner 2026-11-06: “这个更新应该不需要吧？”, then the standard (docs/changelog.md) and
  // “旧条目也按你的建议处理”. Registered records stay as they were; readers no longer see these.
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../industry/${name}`, import.meta.url), "utf8"));
  const edits: ChangelogCopyEdit[] = read("changelog-copy-edits.json");
  const at = (date: string, time: string) => edits.find((e) => e.date === date && e.time === time);
  for (const [date, time, title] of [
    ["2026-11-07", "00:52", "少提示“加载最新”，站名改为 AI-MINE"],
    ["2026-11-06", "20:59", "主屏幕和订阅器里的图标换成新标志"],
    ["2026-10-14", "07:45", "反馈字数要求更清楚"],
    ["2026-10-19", "23:23", "优化精选归组与文章更新"],
  ] as const) {
    assert.equal(at(date, time)?.title, title);
    assert.equal(at(date, time)?.copy, null, title);
  }
  // The 10-19 entry is folded into the 10-20 one; the 10-21 one is no major update. The policies line has not resumed
  // yet, so no entry says it has: its resume notice is written when it does.
  assert.match(at("2026-10-20", "03:37")?.copy?.body[0] ?? "", /同一份公告和它的官方解读/);
  assert.equal(at("2026-10-21", "14:18")?.copy?.kind, "优化");
  assert.ok(!at("2026-11-06", "11:21")?.copy?.body.some((line) => line.includes("恢复更新")));
  const titles = validateChangelog(read("changelog.json")).releases.map((r) => r.title);
  for (const gone of ["只写日期的文章不再显示 00:00", "手机上每个页面都显示备案号"]) assert.ok(!titles.includes(gone), gone);
  // Every entry left is within the standard's limits: a title of at most 24 characters and at least one line.
  for (const r of validateChangelog(read("changelog.json")).releases) assert.ok([...r.title].length <= 24 && r.body.length > 0, r.title);
});

test("the reader wording check names technical words and lets reader sentences through", () => {
  assert.match(readerWordingProblem(["按内容实际涉及地区筛选，背景提及仍可通过全文搜索查找"]) ?? "", /背景提及/);
  assert.match(readerWordingProblem(["列表可用 j / k 键上下切换"]) ?? "", /j \/ k/);
  assert.equal(readerWordingProblem(["首页新增资讯地图，点一个国家就只看这个国家的资讯。"]), null);
  // Owner 2026-11-07 on the security note: “不要说这些东西……所有网站只走什么什么……还是有些技术用语”.
  for (const [line, word] of [
    ["所有页面只走 HTTPS，不允许被其他网站嵌入。", "HTTPS"],
    ["异常超长的网址和发送过慢的连接会被直接拒绝。", "连接"],
    ["服务器负担更小，页面打开更快。", "服务器"],
    ["缓存命中率更高。", "缓存"],
  ] as const)
    assert.match(readerWordingProblem([line]) ?? "", new RegExp(word), line);
  for (const line of ["AI 导读下面就是正文。", "RSS 与公开 API 支持按国家查找资讯。", "网站安全防护更强了"])
    assert.equal(readerWordingProblem([line]), null, line);
});

test("the 2026-11-08 security note is shown in reader words", () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../industry/${name}`, import.meta.url), "utf8"));
  const edits: ChangelogCopyEdit[] = read("changelog-copy-edits.json");
  const registered = {
    kind: "优化" as const,
    date: "2026-11-08",
    time: "06:41",
    title: "网站加了一层安全防护",
    body: ["所有页面只走 HTTPS，不允许被其他网站嵌入；异常超长的网址和发送过慢的连接会被直接拒绝。"],
  };
  const [shown] = readerChangelogCopy({ latestVersion: "2026-11-08T06:41", releases: [registered] }, edits).releases;
  assert.equal(shown?.title, "网站安全防护更强了");
  assert.equal(readerWordingProblem([shown!.title, ...shown!.body]), null);
});

test("the 2.0 notice keeps its five steps, so the changelog draws how news is collected, filtered and published", () => {
  // Owner 2026-11-06: readers learn the site's steps from this notice (drawn as a lit chain), without scoring details.
  const notice = loadChangelog().releases.find((r) => r.kind === "重大更新" && r.version === "2.0");
  assert.ok(notice, "the 2.0 notice is published");
  const steps = notice.body.map((line) => /^\*\*(\S+)\s+(.+?)\*\*[：:]\s*(.+)$/.exec(line)?.[1]).filter(Boolean);
  assert.deepEqual(steps, ["采集", "筛选", "归并", "精选", "发布"]);
  assert.ok(
    notice.body.some((line) => /^出口[：:]/.test(line)),
    "where readers find it",
  );
  assert.ok(!notice.body.some((line) => /评分|分数|\d+\s*分/.test(line)), "no scoring details");
});

test("a release note registered again by a later release shows once, at its latest time (Owner 2026-11-14)", () => {
  const record = (date: string, time: string, title: string, body: string[], n: number) => ({
    sha: String(n).padStart(40, "0"),
    publishedAt: `${date}T${time}:00.000Z`,
    noteHash: String(n).repeat(64).slice(0, 64),
    release: { date, time, kind: "更新" as const, title, body },
  });
  const merged = mergeReleaseRecords(valid(), [
    record("2026-11-13", "11:53", "首页先看本国", ["本国 5 条。", "开场动画。"], 1),
    record("2026-11-14", "08:40", "首页先看本国", ["本国 5 条。", "开场动画；可以跳过。", "金属走势线。"], 2),
    // Same title, but a line the later note does not carry: a different update, both stay.
    record("2026-11-12", "10:00", "首页先看本国", ["已撤下的说法。"], 3),
  ]);
  const same = merged.releases.filter((r) => r.title === "首页先看本国");
  assert.deepEqual(
    same.map((r) => `${r.date} ${r.time}`),
    ["2026-11-14 08:40", "2026-11-12 10:00"],
  );
  assert.equal(merged.latestVersion, "2026-11-14T08:40");
});

test("the 2026-11-14 and 2026-11-15 entries read as one update at its latest time, without the changelog's own change (Owner 2026-11-21)", () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../industry/${name}`, import.meta.url), "utf8"));
  const edits: ChangelogCopyEdit[] = read("changelog-copy-edits.json");
  // Use the words registered at 02:24, so the historical rewrite is checked even after a new release note is prepared.
  const note = JSON.parse(readFileSync(new URL("./fixtures/changelog/release-2026-11-15.json", import.meta.url), "utf8"));
  const rewrite = publishedNoteRewrite(note, edits);
  assert.deepEqual([rewrite?.date, rewrite?.time], ["2026-11-15", "02:24"]);
  const registered = { latestVersion: "2026-11-15T02:24", releases: [{ ...note, date: "2026-11-15", time: "02:24" }] };
  const [shown] = readerChangelogCopy(registered, edits).releases;
  assert.equal(shown?.title, "首页先看本国，外文全文几分钟内翻好");
  assert.ok([...shown!.title].length <= 24);
  assert.equal(readerWordingProblem([shown!.title, ...shown!.body]), null);
  // The changelog page's own change is not a reader update (changelog standard, section 1), and no line repeats; the
  // changes the film shows are told by its scenes, so the entry keeps to three lines of its own.
  assert.ok(!shown!.body.some((line) => line.includes("更新日志")));
  assert.equal(new Set(shown!.body).size, shown!.body.length);
  assert.ok(shown!.body.length <= 3);
  // Only articles whose full text may be shown get a translation of it (DEC-31): the copy does not claim every one.
  assert.ok(shown!.body.some((line) => line.includes("可以看全文的外文文章")));
  // The 2026-11-14 entry, whose lines the 2026-11-15 one carried again, is out of the reader log; its record stays.
  const earlier = edits.find((edit) => edit.date === "2026-11-14" && edit.time === "08:40");
  assert.equal(earlier?.title, "首页先看本国，第一次打开有动画");
  assert.equal(earlier?.copy, null);
});

test("entries keep to the standard's length: ordinary ones 1–3 lines, major updates up to 10 (changelog standard, section 3)", () => {
  // Applies to what readers see from the standard's date on (2026-11-06): the hand-written history, every rewrite and
  // the pending note (unless it is already published and shown in its rewrite). Older entries stay as they were
  // (section 5). An entry's kind is the one readers see: the rewrite's, else the registered note's. A rewrite of a record
  // registered only in production, without a restated kind, has no kind known here and is held to the larger limit.
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../industry/${name}`, import.meta.url), "utf8"));
  const edits: ChangelogCopyEdit[] = read("changelog-copy-edits.json");
  const note = read("release-note.json").note;
  const noteRewrite = publishedNoteRewrite(note, edits);
  const since = "2026-11-06";
  const entries: Array<{ at: string; kind: string | undefined; body: string[] }> = [
    ...validateChangelog(read("changelog.json")).releases.map((r) => ({ at: r.date, kind: r.kind as string, body: r.body })),
    ...edits.flatMap((edit) =>
      edit.copy ? [{ at: edit.date, kind: edit.copy.kind ?? (edit === noteRewrite ? note.kind : undefined), body: edit.copy.body }] : [],
    ),
  ];
  if (!noteRewrite) entries.push({ at: "9999-12-31", kind: note.kind, body: note.body });
  for (const entry of entries.filter((one) => one.at >= since)) {
    const most = entry.kind === undefined || entry.kind === "重大更新" ? 10 : 3;
    assert.ok(
      entry.body.length >= 1 && entry.body.length <= most,
      `${entry.at} ${entry.kind ?? "(kind registered in production)"}: ${entry.body.length} lines, at most ${most}`,
    );
  }
});

test("a changelog film's own words read as reader copy: no technical words, each scene's change kept short", async () => {
  // Scene texts tell readers what changed, in place of entry lines (TASK-0367), so they meet the same wording rule.
  // The rule and the length are those of the Chinese, which the Owner's standard is about.
  type Said = { zh: string; en: string };
  const films = new URL("../apps/web/reader/changelog/films/", import.meta.url);
  const dirs = readdirSync(films, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.ok(dirs.length >= 1);
  for (const dir of dirs) {
    // Imported by address so the type check of tests/ does not pull in the web app's own types.
    const module: Record<string, { title: Said; scenes: Array<{ heading: Said; text?: Said }> }> = await import(new URL(`${dir.name}/script.ts`, films).href);
    for (const script of Object.values(module)) {
      const words = [script.title, ...script.scenes.flatMap((scene) => [scene.heading, ...(scene.text ? [scene.text] : [])])].map(({ zh }) => zh);
      assert.equal(readerWordingProblem(words), null, dir.name);
      for (const scene of script.scenes)
        if (scene.text) assert.ok([...scene.text.zh].length <= 45, `${dir.name} ${scene.heading.zh}: ${[...scene.text.zh].length} characters`);
    }
  }
});
