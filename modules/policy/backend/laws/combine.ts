/**
 * 底账和数据库并成一份：同一份文件只出现一次，底账的说法在前；人工下架的，底账里那一份也不出现。
 * 纯函数，读数据库在 read.ts。
 */
import { LAW_KNOWN } from "@amp/industry/laws";
import type { LawDocument } from "@amp/industry/laws";
import type { LawListed } from "@amp/contracts/http/laws";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { registerEntry } from "./from-register.ts";
import { matchRegister, urlKey, type Matches } from "./merge.ts";
import { indexRegister, type Register } from "./register.ts";
import type { LawEntry } from "./shape.ts";
import type { LawReading } from "./views.ts";

/** 数据库此刻的法规文书：能公开的，和人工下架的（只用来认出底账里的同一份）。 */
export interface Library {
  entries: readonly LawEntry[];
  withdrawn: readonly Pick<LawListed, "id" | "url" | "place" | "label" | "number" | "published">[];
}
export interface Reconciled {
  /** 去掉人工下架的以后的底账。 */
  register: Register;
  matches: Matches;
  withdrawn: ReadonlySet<string>;
}
export interface Laws {
  reading: LawReading;
  /** 每个编号对应哪一份；库里的编号并进底账的，指向底账那一份。没列进“全部文件”的也在这里，地址照常打得开。 */
  byId: ReadonlyMap<string, LawEntry>;
  withdrawn: ReadonlySet<string>;
  /** 核对以后官网换过内容的底账文件。 */
  changed: readonly LawDocument[];
  unclear: Matches["unclear"];
}

export function reconcile(register: Register, library: Library): Reconciled {
  const matches = matchRegister(
    register.documents,
    library.entries.map((entry) => entry.listed),
  );
  const gone = matchRegister(register.documents, library.withdrawn);
  // 库里还有一份能公开的，就不算下架。
  const withdrawn = new Set([...gone.policies.keys(), ...gone.unclear.map((row) => row.document)].filter((id) => !matches.policies.has(id)));
  return { register: withdrawn.size ? { ...register, documents: register.documents.filter(({ id }) => !withdrawn.has(id)) } : register, matches, withdrawn };
}

const known = new Set(LAW_KNOWN.map(({ url }) => urlKey(url)));
/** “全部文件”只列矿业文书：有合格解读的、初筛判为矿业的，和逐份看过的旧文书。 */
const isMining = ({ listed }: LawEntry) => listed.basis === "automatic" || listed.importance !== null || known.has(urlKey(listed.url));

export function combine({ register, matches, withdrawn }: Reconciled, library: Library, changed: ReadonlySet<string>, today: string): Laws {
  const index = indexRegister(register);
  const own = register.documents.map((document) =>
    registerEntry(document, index, today, { policyId: matches.policies.get(document.id)?.[0] ?? null, changed: changed.has(document.id) }),
  );
  const byId = new Map([...library.entries, ...own].map((entry) => [entry.listed.id, entry]));
  for (const [document, policies] of matches.policies) for (const policy of policies) byId.set(policy, byId.get(document)!);
  return {
    reading: {
      today,
      index,
      coverage: register.coverage,
      entries: [...own, ...library.entries.filter((entry) => byId.get(entry.listed.id) === entry && isMining(entry))],
    },
    byId,
    withdrawn,
    changed: register.documents.filter(({ id }) => changed.has(id)),
    unclear: matches.unclear,
  };
}

/** 接口的回答：同样的内容，content_version 一样。 */
export const lawAnswer = <T extends object>(laws: Laws, now: Date, body: T) => ({
  content_version: sha256(stableJson(body)),
  generated_at: now.toISOString(),
  as_of: laws.reading.today,
  ...body,
});
