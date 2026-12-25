// The feedback form's draft (reader/copy/feedback-draft.ts) lives in this browser only.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { readDraft, writeDraft } from "../reader/copy/feedback-draft.ts";
import { KEYS } from "../reader/lib/local-state.ts";

const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const storage = (value: Partial<Storage>) => Object.defineProperty(globalThis, "localStorage", { configurable: true, value });
afterEach(() => {
  if (original) Object.defineProperty(globalThis, "localStorage", original);
  else Reflect.deleteProperty(globalThis, "localStorage");
});
const draft = {
  content: "待处理的草稿",
  email: "",
  pageUrl: "/all?q=铜",
  submission: { key: "12345678-1234-4234-8234-123456789012", signature: "original-input" },
};

test("a draft comes back with the identity of a submission whose answer never arrived", () => {
  const values = new Map<string, string>();
  storage({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  });
  assert.equal(readDraft(), null);
  assert.equal(writeDraft(draft), true);
  assert.deepEqual(readDraft(), draft);
  assert.equal(writeDraft(null), true);
  assert.equal(values.has(KEYS.feedbackDraft), false);
  values.set(KEYS.feedbackDraft, JSON.stringify({ ...draft, submission: { key: "not-a-key", signature: "x" } }));
  assert.equal(readDraft()?.submission, undefined, "an unreadable identity is dropped, the words stay");
  values.set(KEYS.feedbackDraft, "{");
  assert.equal(readDraft(), null);
});

test("a browser that refuses storage is reported, never thrown at the reader", () => {
  const refuse = () => {
    throw Error("quota");
  };
  storage({ getItem: refuse, setItem: refuse, removeItem: refuse });
  assert.equal(readDraft(), null);
  assert.equal(writeDraft(draft), false);
  assert.equal(writeDraft(null), false);
});
