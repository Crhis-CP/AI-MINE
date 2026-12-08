// Laws of article identity and of the fetch guard (lib/url.ts), checked on generated addresses.
// Past fixes of this kind: same-url grouping (group-same-url.test.ts), the fetch guard spellings (url.test.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { identityKeyForUrl, isBlockedAddress, isInternalAddress, normalizeUrl } from "@amp/backend/lib/url";
import fc from "fast-check";
import { articleUrl, holds, ipv4 } from "./prop-arbitraries.ts";

const normal = (url: string) => {
  const out = normalizeUrl(url);
  assert.ok(out, url);
  return out;
};

test("a normalised address is already normal", () => {
  holds(articleUrl, (url) => assert.equal(normalizeUrl(normal(url)), normal(url)));
});

test("fragment, tracking parameters, www., scheme and host case do not make a second article", () => {
  holds(fc.tuple(articleUrl, fc.constantFrom("utm_source", "fbclid", "spm", "mkt_tok")), ([url, tracking]) => {
    const other = new URL(url);
    other.hash = "#elsewhere";
    other.searchParams.append(tracking, "v");
    other.protocol = other.protocol === "http:" ? "https:" : "http:";
    // http://host:443 and https://host:80 are other ports, so only hosts on their default port swap scheme.
    if (other.port || new URL(url).port) return;
    other.hostname = other.hostname.startsWith("www.") ? other.hostname.slice(4).toUpperCase() : `www.${other.hostname}`;
    assert.equal(normalizeUrl(other.toString()), normal(url), `${url} | ${other}`);
  });
});

test("port 80 or 443 written out does not make a second article, under either scheme", () => {
  holds(articleUrl, (url) => {
    const authority = /^[a-z]+:\/\/[^/?#]+/i.exec(url)?.[0] ?? "";
    assert.notEqual(authority, "", url);
    if (/:\d+$/.test(authority)) return;
    for (const port of [80, 443]) {
      const spelled = `${authority}:${port}${url.slice(authority.length)}`;
      assert.equal(normalizeUrl(spelled), normal(url), spelled);
    }
  });
});

test("the order of differently named parameters does not make a second article", () => {
  holds(articleUrl, (url) => {
    const other = new URL(url);
    const entries = [...other.searchParams.entries()].reverse();
    other.search = "";
    for (const [name, value] of entries) other.searchParams.append(name, value);
    assert.equal(normalizeUrl(other.toString()), normal(url), `${url} | ${other}`);
  });
});

test("an address and its normal form are one identity", () => {
  holds(articleUrl, (url) => assert.equal(identityKeyForUrl(normal(url)), identityKeyForUrl(url)));
});

test("a tweet is one identity on x.com, twitter.com and their mobile hosts", () => {
  holds(
    fc.tuple(
      fc.constantFrom("x.com", "twitter.com", "www.x.com", "mobile.twitter.com", "m.twitter.com"),
      fc.stringMatching(/^[A-Za-z0-9_]{1,15}$/),
      fc.bigInt({ min: 1n, max: 2n ** 63n }),
    ),
    ([host, user, id]) => {
      for (const tail of ["", "/", "/photo/1", "?s=20", "#m"]) assert.equal(identityKeyForUrl(`https://${host}/${user}/status/${id}${tail}`), `x:${id}`);
    },
  );
});

const pair = (hi: number, lo: number) => ((hi << 8) | lo).toString(16);

test("an IPv4 address that may not be fetched may not be fetched inside any IPv6 spelling of it", () => {
  holds(ipv4, ([a, b, c, d]) => {
    const plain = `${a}.${b}.${c}.${d}`;
    if (!isBlockedAddress(plain)) return;
    for (const carrier of [
      `::ffff:${plain}`,
      `::FFFF:${plain}`,
      `0:0:0:0:0:ffff:${plain}`,
      `::ffff:${pair(a, b)}:${pair(c, d)}`,
      `::${plain}`,
      `64:ff9b::${plain}`,
      `2002:${pair(a, b)}:${pair(c, d)}::1`,
    ])
      assert.ok(isBlockedAddress(carrier), `${plain} is blocked, ${carrier} is not`);
  });
});

/** The IPv4 ranges no fetch may reach (RFC 6890 special-purpose registry), written apart from the code under test. */
const RESERVED: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];
const number = (text: string) => text.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
const dotted = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
const reserved = (n: number) => RESERVED.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(number(base) / 2 ** (32 - bits)));

test("an IPv4 address is blocked exactly when it lies in a reserved range", () => {
  // Half the cases are drawn inside a range (a uniform draw rarely lands in a /24), half anywhere.
  const inside = fc
    .tuple(fc.constantFrom(...RESERVED), fc.integer({ min: 0, max: 2 ** 28 - 1 }))
    .map(([[base, bits], offset]) => number(base) + (offset % 2 ** (32 - bits)));
  holds(fc.oneof(inside, fc.integer({ min: 0, max: 2 ** 32 - 1 })), (n) => assert.equal(isBlockedAddress(dotted(n)), reserved(n), dotted(n)));
});

test("every internal address is a blocked address", () => {
  holds(ipv4, ([a, b, c, d]) => {
    const plain = `${a}.${b}.${c}.${d}`;
    for (const address of [plain, `::ffff:${plain}`, `64:ff9b::${plain}`, `2002:${pair(a, b)}:${pair(c, d)}::1`])
      if (isInternalAddress(address)) assert.ok(isBlockedAddress(address), address);
  });
});

test("text that is not an address is refused", () => {
  holds(fc.string({ maxLength: 24 }), (text) => {
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text) || text.includes(":")) return;
    assert.ok(isBlockedAddress(text), JSON.stringify(text));
  });
});
