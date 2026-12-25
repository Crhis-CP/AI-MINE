import assert from "node:assert/strict";
import { test } from "node:test";
import { visitorNetwork } from "@amp/contracts/http-policy";
import { publicReadLimiter } from "../apps/api/src/http/public-limits.ts";
test("anonymous read limits are per client and recover at the next window", () => {
  let now = 1_000;
  const limited = publicReadLimiter("synthetic-key", 2, () => now);
  assert.equal(limited("a"), 0);
  assert.equal(limited("a"), 0);
  assert.equal(limited("a"), 59);
  assert.equal(limited("b"), 0);
  now = 60_000;
  assert.equal(limited("a"), 0);
});

test("IPv6 clients count by their /64; IPv4, mapped IPv4 and non-addresses count as given", () => {
  assert.equal(visitorNetwork("2001:db8:1:2::1"), "2001:db8:1:2::/64");
  assert.equal(visitorNetwork("2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd"), "2001:db8:1:2::/64");
  assert.equal(visitorNetwork("::1"), "0:0:0:0::/64");
  assert.equal(visitorNetwork("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(visitorNetwork("::ffff:203.0.113.7"), "203.0.113.7");
  assert.equal(visitorNetwork("203.0.113.7"), "203.0.113.7");
  for (const mapped of ["0:0:0:0:0:ffff:c000:0207", "::FFFF:c000:207", "::ffff:192.0.2.7%test"]) assert.equal(visitorNetwork(mapped), "192.0.2.7");
  for (const odd of ["", "1:2:3", "zz::1", "2001:::1"]) assert.equal(visitorNetwork(odd), odd);
  const now = 0;
  const limited = publicReadLimiter("synthetic-key", 2, () => now);
  assert.equal(limited("2001:db8:1:2::1"), 0);
  assert.equal(limited("2001:db8:1:2::2"), 0);
  assert.ok(limited("2001:db8:1:2::3") > 0, "rotating inside one /64 is still one client");
});

test("a flood of new clients within one minute never locks out a newcomer; memory stays bounded", () => {
  const limited = publicReadLimiter("synthetic-key", 5, () => 1_000, 100);
  for (let i = 0; i < 1_000; i++) limited(`198.51.100.${i % 250}-${i}`);
  assert.equal(limited("203.0.113.9"), 0, "a reader arriving during the flood is served");
});

test("after the table fills, a tracked client and a new network that keeps calling are both limited", () => {
  let now = 1_000;
  const limited = publicReadLimiter("synthetic-key", 3, () => now, 10);
  for (let i = 0; i < 3; i++) assert.equal(limited("192.0.2.1"), 0);
  // Fill the table, then some: fewer than twice the capacity of new networks in this minute.
  for (let i = 0; i < 15; i++) assert.equal(limited(`198.51.100.${i}`), 0, "every newcomer's first request is served");
  assert.ok(limited("192.0.2.1") > 0, "a client tracked before the table filled stays limited");
  // A network first seen after the table filled is counted from its first request.
  const late = Array.from({ length: 5 }, () => limited("203.0.113.77"));
  assert.deepEqual(
    late.map((wait) => wait > 0),
    [false, false, false, true, true],
  );
  now = 61_000;
  assert.equal(limited("192.0.2.1"), 0, "the next minute starts empty");
  assert.equal(limited("203.0.113.77"), 0);
});

test("each request does bounded work, full table or not (no scan of every tracked client)", () => {
  let steps = 0;
  // Count every step through any Map iterator (keys, entries, values and for…of) while the limiter runs.
  const proto = Map.prototype as unknown as Record<PropertyKey, (this: Map<unknown, unknown>) => Iterator<unknown>>;
  const names: PropertyKey[] = ["keys", "entries", "values", Symbol.iterator];
  const originals = names.map((name) => proto[name]!);
  names.forEach((name, i) => {
    proto[name] = function () {
      const iterator = originals[i]!.call(this);
      const next = iterator.next.bind(iterator);
      iterator.next = () => {
        steps++;
        return next();
      };
      return iterator;
    };
  });
  try {
    let now = 1_000;
    const limited = publicReadLimiter("synthetic-key", 5, () => now, 1_000);
    for (let i = 0; i < 5_000; i++) limited(`198.51.${i >> 8}.${i & 255}`);
    assert.ok(steps <= 5_000 * 3, `a flood within one minute took ${steps} iteration steps`);
    steps = 0;
    now = 61_000; // the whole table is now stale
    for (let i = 0; i < 2_000; i++) limited(`203.0.${i >> 8}.${i & 255}`);
    assert.ok(steps <= 2_000 * 3, `the minute after took ${steps} iteration steps`);
    assert.equal(limited("192.0.2.1"), 0, "a newcomer is served");
  } finally {
    names.forEach((name, i) => {
      proto[name] = originals[i]!;
    });
  }
});
