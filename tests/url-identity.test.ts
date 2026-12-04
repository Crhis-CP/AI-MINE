import assert from "node:assert/strict";
import { test } from "node:test";
import { identityKeyForUrl, normalizeUrl, tweetIdFromUrl } from "../packages/backend/src/lib/url.ts";

test("X and Twitter status URL variants keep the same material identity", () => {
  for (const host of ["x.com", "twitter.com", "www.x.com", "www.twitter.com", "mobile.twitter.com", "m.twitter.com"]) {
    for (const path of ["/openai/status/1234567890", "/openai/statuses/1234567890", "/i/status/1234567890"]) {
      const url = `https://${host}${path}?s=20#thread`;
      assert.equal(tweetIdFromUrl(url), "1234567890", url);
      assert.equal(identityKeyForUrl(url), "x:1234567890", url);
    }
  }
  assert.equal(tweetIdFromUrl("http://TWITTER.COM/openai/status/1234567890/photo/1"), "1234567890");
});

test("other sites containing a tweet URL keep their own material identity", () => {
  const tweet = "https://x.com/openai/status/1234567890";
  const urls = [
    `https://news.example.org/article/42?related=${tweet}`,
    `https://news.example.org/article/42#${tweet}`,
    `https://news.example.org/archive/${tweet}`,
    "https://notx.com/openai/status/1234567890",
    "https://nottwitter.com/openai/status/1234567890",
    "https://x.com.example.org/openai/status/1234567890",
    "https://x.com@news.example.org/openai/status/1234567890",
  ];
  for (const url of urls) {
    assert.equal(tweetIdFromUrl(url), null, url);
    assert.equal(identityKeyForUrl(url), `url:${normalizeUrl(url)}`, url);
    assert.notEqual(identityKeyForUrl(url), identityKeyForUrl(tweet), url);
  }
});

test("only a complete status id at the expected path identifies a tweet", () => {
  for (const url of [
    "https://x.com/search?q=https://x.com/openai/status/1234567890",
    "https://x.com/archive/openai/status/1234567890",
    "https://x.com/openai/status/1234567890junk",
    "https://x.com/openai/status/",
    "https://x.com/openai/status/not-a-number",
  ])
    assert.equal(tweetIdFromUrl(url), null, url);
});

test("invalid and non-HTTP URLs cannot acquire a tweet identity", () => {
  for (const url of ["not a URL", "x.com/openai/status/1234567890", "ftp://x.com/openai/status/1234567890"]) {
    assert.equal(tweetIdFromUrl(url), null, url);
    assert.equal(identityKeyForUrl(url), null, url);
  }
});

test("a source can keep parameters that look like tracking but tell its articles apart (identityQueryParams)", async () => {
  const { unsupportedConfig } = await import("../packages/backend/src/sources/config-keys.ts");
  const a = "https://gov.example/detail.jsp?source=101&utm_medium=x",
    b = "https://gov.example/detail.jsp?source=102";
  // Default unchanged: existing identities (and so existing articles) stay as they are.
  assert.equal(normalizeUrl(a), normalizeUrl(b));
  assert.equal(normalizeUrl(a), "https://gov.example/detail.jsp");
  assert.notEqual(identityKeyForUrl(a, { keepParams: ["source"] }), identityKeyForUrl(b, { keepParams: ["source"] }));
  assert.equal(identityKeyForUrl(a, { keepParams: ["SOURCE"] }), "url:https://gov.example/detail.jsp?source=101", "other tracking still goes");
  assert.deepEqual(unsupportedConfig("rss", { identityQueryParams: ["source", "from"] }), []);
  for (const bad of [[], "source", ["bad param"], Array(21).fill("p")])
    assert.ok(unsupportedConfig("web_list", { identityQueryParams: bad }).includes("identityQueryParams"), JSON.stringify(bad));
});

test("identityQueryParams also applies when the adapter already keyed the item by its address with the fragment", async () => {
  const { identityWithParams } = await import("../packages/backend/src/sources/collect.ts");
  const source = { config: { identityQueryParams: ["source"], preserveUrlFragment: true } } as never;
  const item = (url: string, identityKey?: string) => ({ url, title: "t", identityKey }) as never as Parameters<typeof identityWithParams>[0];
  const keyOf = (url: string) => identityWithParams(item(url, identityKeyForUrl(url, { keepFragment: true }) ?? undefined), source).identityKey;
  assert.equal(keyOf("https://gov.example/detail?source=101#body"), "url:https://gov.example/detail?source=101#body");
  assert.notEqual(keyOf("https://gov.example/detail?source=101#body"), keyOf("https://gov.example/detail?source=102#body"));
  // An identity of the item's own (not taken from its address) is kept.
  assert.equal(identityWithParams(item("https://gov.example/detail?source=101", "record:7"), source).identityKey, "record:7");
});

test("identityQueryParams still applies when the source also rewrites the item address prefix", async () => {
  const { addressedCandidate } = await import("../packages/backend/src/sources/collect.ts");
  const config = {
    identityQueryParams: ["source"],
    preserveUrlFragment: true,
    itemUrlPrefixRewrite: { from: "https://old.example/", to: "https://new.example/" },
  };
  const source = { config } as never as Parameters<typeof addressedCandidate>[1];
  const fromFeed = (url: string) =>
    addressedCandidate({ url, title: "t", identityKey: identityKeyForUrl(url, { keepFragment: true }) ?? undefined } as never, source);
  const a = fromFeed("https://old.example/detail?source=101#body"),
    b = fromFeed("https://old.example/detail?source=102#body");
  assert.equal(a.url, "https://new.example/detail?source=101#body", "the address is still rewritten");
  assert.equal(a.identityKey, "url:https://old.example/detail?source=101#body");
  assert.notEqual(a.identityKey, b.identityKey);
});
