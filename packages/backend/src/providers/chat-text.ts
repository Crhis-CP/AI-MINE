import type { ContentPart, ChatPrefix } from "./llm.ts";

/**
 * Every user-side text of a request as one string, for its identity and request summary: the user message alone
 * (unchanged for requests without a prefix), or the material, the acknowledgement and the step message.
 */
export function chatUserText(opts: { prefix?: ChatPrefix; user: string | ContentPart[] }): string {
  const user = typeof opts.user === "string" ? opts.user : JSON.stringify(opts.user);
  return opts.prefix ? `${opts.prefix.material}\n\n${opts.prefix.acknowledgement}\n\n${user}` : user;
}
