// Synthetic source-sensitive provider replies for local policy tests only (never a real model).
type Payload = ReturnType<typeof JSON.parse>;

/** A literal translation stand-in: keeps markup, numbers and dates, adds Han text to every text node. */
export function translate(part: { format: string; source: string }) {
  return part.format === "html" ? part.source.replace(/>([^<]*[^<\s][^<]*)</g, (_m, text: string) => `>译文：${text}<`) : `译文：${part.source}`;
}
export function fulltextReply(input: Payload) {
  return { parts: input.parts.map((part: Payload) => ({ sourceHash: part.sourceHash, zh: translate(part) })) };
}
/** “p12” → 乙丙: a word of its own for every part, with no number in it that code would look for in the original. */
const wordFor = (ref: string) => ref.replace(/\D/g, "").replace(/\d/g, (digit) => "甲乙丙丁戊己庚辛壬癸"[Number(digit)]!);
/** What is said of every provision of the request, quoting its first part: one duty of the first one, a point of each. */
export function interpretReply(input: Payload) {
  const provisions = input.provisions.filter((provision: Payload) => provision.parts.length);
  const quotes = (provision: Payload) => [{ part: provision.parts[0].ref, quote: provision.parts[0].text.slice(0, 200) }];
  const first = provisions[0];
  return {
    relevance: "relevant",
    title_zh: input.title_wanted ? "合成矿业规章" : null,
    project: null,
    rules: [] as Payload[],
    duties: [
      {
        theme: "safety_environment",
        who: "矿权人",
        modality: "must",
        action: `遵守规定${wordFor(first.parts[0].ref)}`,
        when: null,
        otherwise: null,
        condition: "符合原文条件",
        exceptions: "保留原文例外",
        quotes: quotes(first),
      },
    ],
    dates: [] as Payload[],
    points: provisions.map((provision: Payload) => ({ text: `矿业规定要点${wordFor(provision.parts[0].ref)}`, quotes: quotes(provision) })),
    relations: [] as Payload[],
    open: [] as Payload[],
  };
}
export const headlineReply = (input: Payload) => ({
  headline_zh: "合成矿业规章的要点",
  summary_zh: "矿业活动适用这份规章。",
  first: input.facts.map((line: string) => line.split(" ")[0]),
});
export function verifyReply(input: Payload, verdict: (claim: Payload) => string = () => "supports") {
  return {
    checks: input.claims.map((claim: Payload) => {
      const value = verdict(claim);
      return { id: claim.id, verdict: value, text_says: value === "supports" ? null : "合成 provider 的判断" };
    }),
  };
}
/** 法规初筛 (TASK-0921): a mining instrument of importance 4, citing the first part word for word when there is one. */
export function triageReply(input: Payload, verdict = "mining_instrument") {
  const mining = verdict === "mining_instrument";
  return {
    verdict,
    importance: mining ? 4 : null,
    title_zh: "合成矿业规章",
    summary_zh: mining ? "合成说明：规定矿业门槛。" : null,
    themes: mining ? ["mineral_rights"] : [],
    evidence: input.parts.length ? [{ part: input.parts[0].ref, quote: input.parts[0].text.slice(0, 200) }] : [],
    reason_zh: "合成provider判断",
  };
}
export function answer(input: Payload): Payload {
  if (input.document && !input.phase) return triageReply(input);
  if (!input.phase) return fulltextReply(input);
  if (input.phase === "interpret") return interpretReply(input);
  if (input.phase === "headline") return headlineReply(input);
  return verifyReply(input);
}
