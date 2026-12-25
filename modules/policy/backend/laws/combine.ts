/**
 * 底账和数据库并成一份：同一份文件只出现一次，底账的说法在前；人工下架的，底账里那一份也不出现。
 * 纯函数，读数据库在 read.ts。
 */
import { LAW_KNOWN } from "@amp/industry/laws";
import type { LawDocument } from "@amp/industry/laws";
import type { LawListed } from "@amp/contracts/http/laws";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { registerEntry, setRef } from "./from-register.ts";
import { relate, type Relations, withLater } from "./later.ts";
import { matchRegister, urlKey, type Matches } from "./merge.ts";
import { indexRegister, type Register, type RegisterIndex } from "./register.ts";
import type { Around, LawEntry } from "./shape.ts";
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
  relations: Relations;
  /** 核对以后官网换过内容的底账文件。 */
  changed: readonly LawDocument[];
  /** 核对以后，库里又有新文件动了它的底账文件。 */
  overtaken: readonly { document: LawDocument; by: readonly LawEntry[] }[];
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
/** “全部文件”只列矿业文书：有合格解读的、初筛判为矿业的，和逐份看过的旧文书；动了底账里哪一份的也列。 */
const isMining = ({ listed }: LawEntry) => listed.basis === "automatic" || listed.importance !== null || known.has(urlKey(listed.url));

export function combine({ register, matches, withdrawn }: Reconciled, library: Library, changed: ReadonlySet<string>, today: string): Laws {
  const plain = indexRegister(register);
  const merged = new Map([...matches.policies].flatMap(([document, policies]) => policies.map((policy) => [policy, document] as const)));
  const twins = new Map(library.entries.filter(({ listed }) => merged.has(listed.id)).map((entry) => [entry.listed.id, entry]));
  const apart = library.entries.filter(({ listed }) => !merged.has(listed.id));
  const own = (index: RegisterIndex) =>
    register.documents.map((document) => registerEntry(document, index, today, twins.get(matches.policies.get(document.id)?.[0] ?? "")));

  const relations = relate(
    [...own(plain), ...apart],
    (id) => plain.documents.get(id)?.checked.on ?? null,
    (id) => merged.get(id) ?? id,
  );
  const { later, fresh } = relations;
  // 有了正式文本的草案不算“有更新”：它自己没变，页面写明正式文本是哪份。
  const index = { ...plain, changed: new Set([...changed, ...[...fresh.keys()].filter((id) => !later.get(id)?.final)]) };
  /** 库里的哪几份动了底账、动了底账里的哪几份；还没核实的也算。 */
  const moved = new Map<string, string[]>();
  for (const [id, by] of fresh) for (const one of by) moved.set(one, [...(moved.get(one) ?? []), id]);
  const entries = [...own(index), ...apart].map((entry): LawEntry => {
    const { listed, days } = entry,
      since = later.get(listed.id),
      // 也就算那几套规定的文件：读者在那套规定里看得到它。
      sets = [...new Set((moved.get(listed.id) ?? []).flatMap((other) => plain.setsOf.get(other)!))].map(setRef);
    const placed = sets.length ? { ...entry, listed: { ...listed, sets }, days: days.map((day) => ({ ...day, sets })) } : entry;
    return since ? withLater(placed, since, today) : placed;
  });
  const byId = new Map(entries.map((entry) => [entry.listed.id, entry]));
  for (const [policy, document] of merged) byId.set(policy, byId.get(document)!);
  return {
    reading: {
      today,
      index,
      coverage: register.coverage,
      entries: entries.filter((entry) => entry.listed.basis === "register" || isMining(entry) || moved.has(entry.listed.id)),
    },
    byId,
    withdrawn,
    relations,
    changed: register.documents.filter(({ id }) => changed.has(id)),
    overtaken: [...fresh].map(([id, by]) => ({ document: plain.documents.get(id)!, by: [...by].map((one) => byId.get(one)!) })),
    unclear: matches.unclear,
  };
}

/** 一份文件的要点要提到的别的文件；thread 是库里记着的同一条脉络。 */
export function aroundOf({ byId, relations: { later, near, cited } }: Laws, { listed: { id }, times }: LawEntry, thread: readonly string[] = []): Around {
  const since = later.get(id);
  const refOf = (one: string | null | undefined) => (one ? byId.get(one)!.ref : null);
  return {
    find: (one) => byId.get(one),
    near: [...thread, ...(near.get(id) ?? [])],
    cited: (act) => byId.get(cited(id, act) ?? ""),
    since: {
      repealed_by: refOf(since?.ended?.by),
      repealed_on: since?.ended ? times.ended : null,
      amended_by: (since?.amended ?? []).map(({ by, clause }) => ({ document: refOf(by)!, clause })),
      final_text: refOf(since?.final),
    },
  };
}

/** 接口的回答：同样的内容，content_version 一样。 */
export const lawAnswer = <T extends object>(laws: Laws, now: Date, body: T) => ({
  content_version: sha256(stableJson(body)),
  generated_at: now.toISOString(),
  as_of: laws.reading.today,
  ...body,
});
