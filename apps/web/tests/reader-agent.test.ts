// The /agent page's choices and sentence (TASK-1011): the address it builds is the brief's own (TASK-1010), the page's
// own address keeps every choice, and a hand-edited address never builds a brief the API refuses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentBriefQuery } from "@amp/contracts/http/agent";
import { briefAddress, choicesOf, choicesSearch, DEFAULT_CHOICES, feedAddress, sentence } from "../reader/agent/choices.ts";
import { agentWords } from "../reader/agent/words.ts";

const BASE = "https://aiminingpolicy.com";

test("the page address round-trips the choices and drops what the brief would refuse", () => {
  const c = choicesOf(new URLSearchParams("country=AR,CL&metal=cu,li&mode=all&law=0&at=18"));
  assert.deepEqual(c, { countries: ["AR", "CL"], metals: ["cu", "li"], mode: "all", law: false, at: 18 });
  assert.equal(choicesSearch(c), "?country=AR,CL&metal=cu,li&mode=all&law=0&at=18");
  assert.deepEqual(choicesOf(new URLSearchParams(choicesSearch(c).slice(1))), c);
  assert.equal(choicesSearch(DEFAULT_CHOICES), "");
  const messy = choicesOf(new URLSearchParams("country=AR,AR,XX,ar,CN,CL,PE,AU,CA&metal=cu,copper,li&at=9"));
  assert.deepEqual(messy.countries, ["AR", "CN", "CL", "PE", "AU"]);
  assert.deepEqual(messy.metals, ["cu", "li"]);
  assert.equal(messy.at, 8);
  // Whatever the address held, the brief address it builds is one the API accepts.
  const query = Object.fromEntries(new URL(briefAddress(BASE, messy)).searchParams);
  assert.ok(AgentBriefQuery.safeParse(query).success, JSON.stringify(query));
});

test("the RSS card's address carries the same countries, metals and picks-or-everything (TASK-1013)", () => {
  assert.equal(feedAddress(BASE, DEFAULT_CHOICES), `${BASE}/feed.xml`);
  const c = choicesOf(new URLSearchParams("country=AR,CL&metal=cu&mode=all&law=0&at=18"));
  assert.equal(feedAddress(BASE, c), `${BASE}/feed/all.xml?country=AR,CL&metal=cu`);
  assert.equal(feedAddress(BASE, { ...c, mode: "selected", countries: [] }), `${BASE}/feed.xml?metal=cu`);
});

test("the sentence names the time, the address and the choices in both languages", () => {
  const zh = agentWords("zh"),
    en = agentWords("en");
  const c = { ...DEFAULT_CHOICES, countries: ["AR"], metals: ["cu" as const, "li" as const] };
  assert.equal(
    sentence(c, zh, "zh", BASE),
    "请每天早上 8 点读取 https://aiminingpolicy.com/api/v1/agent/brief?country=AR&metal=cu,li ，按里面的提示把阿根廷的铜、锂精选新闻和新法规整理成简报发给我。",
  );
  assert.equal(
    sentence(c, en, "en", BASE),
    "Every day at 8:00, read https://aiminingpolicy.com/api/v1/agent/brief?country=AR&metal=cu,li and follow its notes to send me a brief of mining news picks and new laws on Argentina, copper, lithium.",
  );
  assert.match(
    sentence({ ...DEFAULT_CHOICES, law: false, mode: "all", at: 18 }, zh, "zh", BASE),
    /^请每天下午 6 点读取 \S+\/brief\?mode=all&law=0 ，按里面的提示把全球矿业动态整理成简报/,
  );
  assert.match(sentence({ ...DEFAULT_CHOICES, metals: ["ree"] }, zh, "zh", BASE), /把稀土的精选新闻和新法规/);
});
