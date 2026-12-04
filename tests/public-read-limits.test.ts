import assert from "node:assert/strict";
import { test } from "node:test";
import { rateLimitClient } from "@amp/contracts/http-policy";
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
  assert.equal(rateLimitClient("2001:db8:1:2::1"), "2001:db8:1:2::/64");
  assert.equal(rateLimitClient("2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd"), "2001:db8:1:2::/64");
  assert.equal(rateLimitClient("::1"), "0:0:0:0::/64");
  assert.equal(rateLimitClient("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(rateLimitClient("::ffff:203.0.113.7"), "203.0.113.7");
  assert.equal(rateLimitClient("203.0.113.7"), "203.0.113.7");
  for (const odd of ["", "1:2:3", "zz::1"]) assert.equal(rateLimitClient(odd), odd);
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
