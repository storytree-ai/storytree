import { askedSomething, checkMessageLinks } from "./message-links.js";
import { FYI_REASONS } from "../schema.js";
import { couldBeId, inProject, type FieldsOf, type RecordType, type SchemaRecord, type WriteOptions } from "../../records/index.js";

export type FyiNote = Omit<FieldsOf<"fyi">, "at" | "heardAt" | "arc" | "reason"> & { readonly at?: string | undefined; readonly arc?: string | undefined; readonly reason?: string | undefined };

export interface FyiStore {
  readonly project?: string | undefined;
  inOneWrite<T>(work: () => Promise<T>): Promise<T>;
  get(id: string): Promise<SchemaRecord | null>;
  getNote(id: string): Promise<SchemaRecord | null>;
  list<K extends RecordType>(kind: K): Promise<SchemaRecord<K>[]>;
  create<K extends RecordType>(kind: K, fields: FieldsOf<K>, options?: WriteOptions): Promise<SchemaRecord<K>>;
  edit(id: string, fields: Partial<FieldsOf<"fyi">>, options?: WriteOptions): Promise<SchemaRecord | null>;
}

export interface FyiInbox {
  recordFyi(fyi: FyiNote, options?: WriteOptions): Promise<SchemaRecord<"fyi">>;
  unheardFyis(): Promise<SchemaRecord<"fyi">[]>;
  fyisWith(question: string): Promise<SchemaRecord<"fyi">[]>;
  offeredFyis(): Promise<SchemaRecord<"fyi">[]>;
  heldBackFyis(since?: string): Promise<SchemaRecord<"fyi">[]>;
  nameFyiReason(id: string, reason: string, options?: WriteOptions): Promise<SchemaRecord<"fyi">>;
  unplacedFyis(): Promise<SchemaRecord<"fyi">[]>;
  fyisTouching(increment: string): Promise<SchemaRecord<"fyi">[]>;
  markFyisHeard(ids: readonly string[], options?: WriteOptions): Promise<string[]>;
  markFyisUnheard(ids: readonly string[], options?: WriteOptions): Promise<string[]>;
  placeFyis(ids: readonly string[], arc: string, options?: WriteOptions): Promise<string[]>;
}

const newestFirst = (one: SchemaRecord<"fyi">, other: SchemaRecord<"fyi">): number => other.fields.at.localeCompare(one.fields.at);

const isResearchRecord = (about: string): boolean => /^research_[0-9a-f]{12}$/.test(about);

async function reachingOwner(records: FyiStore, fyis: readonly FieldsOf<"fyi">[]): Promise<(fyi: FieldsOf<"fyi">) => boolean> {
  const without = ({ about, reason }: FieldsOf<"fyi">): boolean => reason === undefined && !isResearchRecord(about);
  const answered = [...new Set(fyis.filter(without).flatMap(({ answers }) => answers ?? []))];
  const asked = await Promise.all(answered.map((id) => askedSomething(records, id)));
  const questions = new Set(answered.filter((_, at) => asked[at]));
  return (fyi) => !without(fyi) || (fyi.answers !== undefined && questions.has(fyi.answers));
}

function statedReason(word: string | undefined): FieldsOf<"fyi">["reason"] {
  if (word === undefined || word === "none") return undefined;
  const reason = FYI_REASONS.find((one) => one === word);
  if (reason === undefined) throw new RangeError(`${JSON.stringify(word)} is no reason (${FYI_REASONS.join(", ")} or none); nothing was recorded`);
  return reason;
}

function incrementArc(increment: SchemaRecord | undefined): string | undefined {
  return increment === undefined ? undefined : (increment.fields as FieldsOf<"increment">).arc;
}

async function arcOf(records: FyiStore, about: SchemaRecord | null): Promise<string | undefined> {
  if (about === null) return undefined;
  if (about.type === "arc") return about.id;
  if (about.type === "increment" || about.type === "question") return (about.fields as { arc?: string }).arc;
  if (about.type !== "research" && about.type !== "contract" && about.type !== "capability") return undefined;
  const increments = (await records.list("increment")) as SchemaRecord<"increment">[];
  if (about.type === "research") {
    const linking = increments.filter(({ fields }) => fields.links?.includes(about.id));
    return incrementArc(linking.sort((one, other) => one.createdAt.localeCompare(other.createdAt))[0]);
  }
  const capability = about.type === "capability" ? about.id : (about.fields as FieldsOf<"contract">).capability;
  const touching = increments.filter(({ fields }) => (capability !== undefined && fields.capabilities?.includes(capability)) || (about.type === "contract" && fields.links?.includes(about.id)));
  return incrementArc(touching.sort((one, other) => other.updatedAt.localeCompare(one.updatedAt))[0]);
}

export interface FoldedFyi {
  readonly fyi: SchemaRecord<"fyi">;
  readonly folds: readonly SchemaRecord<"fyi">[];
}

function groupFyis(fyis: readonly SchemaRecord<"fyi">[]): Map<string, SchemaRecord<"fyi">[]> {
  const parent = fyis.map((_, at) => at);
  const find = (at: number): number => (parent[at] === at ? at : (parent[at] = find(parent[at]!)));
  const seen = new Map<string, number>();
  fyis.forEach(({ fields }, at) => {
    if (isResearchRecord(fields.about)) return;
    for (const key of [`about ${fields.about}`, ...(fields.answers === undefined ? [] : [`answers ${fields.answers}`])]) {
      const first = seen.get(key);
      if (first === undefined) seen.set(key, at);
      else parent[find(at)] = find(first);
    }
  });
  const groups = new Map<number, SchemaRecord<"fyi">[]>();
  fyis.forEach((fyi, at) => groups.set(find(at), [...(groups.get(find(at)) ?? []), fyi]));
  return new Map(fyis.map((fyi, at) => [fyi.id, groups.get(find(at))!]));
}

const olderThan = (fyi: SchemaRecord<"fyi">, other: SchemaRecord<"fyi">): boolean => fyi.fields.at < other.fields.at || (fyi.fields.at === other.fields.at && fyi.id < other.id);

export function foldFyis(unheard: readonly SchemaRecord<"fyi">[]): FoldedFyi[] {
  const ordered = [...unheard].sort((one, other) => one.fields.at.localeCompare(other.fields.at) || one.id.localeCompare(other.id));
  const groups = groupFyis(ordered);
  return ordered
    .filter((fyi) => groups.get(fyi.id)!.at(-1) === fyi)
    .map((fyi) => ({ fyi, folds: groups.get(fyi.id)!.filter((other) => other !== fyi) }));
}

async function liveMessages(records: FyiStore) {
  const [fyis, questions] = await Promise.all([records.list("fyi"), records.list("question")]);
  const replaced = new Set([...fyis, ...questions].flatMap(({ fields }) => fields.replaces ?? []));
  return {
    unheard: fyis.filter(({ id, fields }) => fields.heardAt === undefined && !replaced.has(id)).sort((one, other) => one.fields.at.localeCompare(other.fields.at)),
    questions: questions.filter(({ id }) => !replaced.has(id)),
  };
}

export function tiedQuestions(about: string, questions: readonly SchemaRecord<"question">[], increments: readonly SchemaRecord<"increment">[]): SchemaRecord<"question">[] {
  const holding = increments.find(({ id }) => id === about)?.fields.heldOn ?? [];
  return questions.filter(({ id, fields }) => id === about || (fields.links ?? []).includes(about) || holding.includes(id));
}

function fyiWriting(records: FyiStore): Pick<FyiInbox, "recordFyi" | "nameFyiReason"> {
  return {
    async recordFyi({ at, arc: given, reason: word, ...fyi }, options = {}) {
      const reason = statedReason(word);
      await checkMessageLinks(records, fyi);
      const about = couldBeId(fyi.about) ? await records.get(fyi.about) : null;
      const named = given === undefined ? undefined : couldBeId(given) ? await records.get(given) : null;
      if (given !== undefined && named?.type !== "arc") throw new RangeError(`no arc ${given}${named === null ? inProject(records.project) : ""}; nothing was recorded`);
      const aboutArc = await arcOf(records, about);
      if (given !== undefined && aboutArc !== undefined && aboutArc !== given) throw new RangeError(`${fyi.about} is on ${aboutArc}, not ${given}; nothing was recorded`);
      const arc = aboutArc ?? given;
      const fields = { ...fyi, at: at ?? new Date().toISOString(), ...(arc === undefined ? {} : { arc }), ...(reason === undefined ? {} : { reason }) };
      return records.inOneWrite(async () => {
        const replaced = (await liveMessages(records)).unheard.filter(({ id }) => fyi.replaces?.includes(id));
        const report = about?.type === "research" || about?.type === "experiment" ? replaced.find((older) => older.fields.about === fields.about) : undefined;
        if (arc !== undefined && report?.fields.arc !== undefined && report.fields.arc !== arc) throw new RangeError(`${report.id} is on ${report.fields.arc}, not ${arc}; nothing was recorded`);
        if (word === undefined) {
          const reaches = await reachingOwner(records, [fields, ...replaced.map((older) => older.fields)]);
          const waiting = replaced.find((older) => reaches(older.fields) && !reaches(older === report ? { ...older.fields, ...fields } : fields));
          if (waiting !== undefined) throw new RangeError(`${waiting.id} is waiting for the owner, and this FYI would replace it without reaching him: give a reason (${FYI_REASONS.join(", ")}), or none if the trouble is over; nothing was recorded`);
        }
        if (report !== undefined) {
          const replaces = [...new Set([...(report.fields.replaces ?? []), ...(fyi.replaces ?? [])])].filter((one) => one !== report.id);
          const rewritten = await records.edit(report.id, { ...fields, replaces, ...(word === undefined ? {} : { reason }) }, options);
          if (rewritten !== null) return rewritten as SchemaRecord<"fyi">;
        }
        return records.create("fyi", fields, options);
      });
    },
    async nameFyiReason(id, word, options = {}) {
      const reason = statedReason(word);
      const found = couldBeId(id) ? await records.get(id) : null;
      const named = found?.type === "fyi" ? await records.edit(id, { reason }, options) : null;
      if (named === null) throw new RangeError(`no FYI ${id}${found === null || found.type === "fyi" ? inProject(records.project) : ""}; nothing was recorded`);
      return named as SchemaRecord<"fyi">;
    },
  };
}

function fyiReading(records: FyiStore): Pick<FyiInbox, "unheardFyis" | "fyisWith" | "offeredFyis" | "heldBackFyis" | "unplacedFyis" | "fyisTouching"> {
  return {
    async unheardFyis() {
      return (await liveMessages(records)).unheard;
    },
    async fyisWith(question) {
      const found = couldBeId(question) ? await records.get(question) : null;
      if (found?.type !== "question" || (found.fields as FieldsOf<"question">).lifecycle !== "open") return [];
      const { unheard, questions } = await liveMessages(records);
      if (!questions.some(({ id }) => id === found.id)) return [];
      const increments = await records.list("increment");
      return unheard.filter(({ fields }) => tiedQuestions(fields.about, questions, increments).some(({ id }) => id === found.id));
    },
    async offeredFyis() {
      const { unheard, questions } = await liveMessages(records);
      const increments = await records.list("increment");
      const reaches = await reachingOwner(records, unheard.map(({ fields }) => fields));
      return unheard.filter(({ fields }) => {
        if (!reaches(fields)) return false;
        const tied = tiedQuestions(fields.about, questions, increments);
        if (tied.some(({ fields: one }) => one.lifecycle === "open")) return false;
        return !tied.some(({ fields: one }) => one.settledAt !== undefined && Date.parse(one.settledAt) >= Date.parse(fields.at));
      });
    },
    async heldBackFyis(since) {
      const from = since === undefined ? -Infinity : Date.parse(since);
      if (Number.isNaN(from)) throw new RangeError(`${JSON.stringify(since)} is not a time it can read: give an ISO 8601 time`);
      const unheard = (await records.list("fyi")).filter(({ fields }) => fields.heardAt === undefined && Date.parse(fields.at) >= from);
      const reaches = await reachingOwner(records, unheard.map(({ fields }) => fields));
      return unheard.filter(({ fields }) => !reaches(fields)).sort((one, other) => one.fields.at.localeCompare(other.fields.at));
    },
    async unplacedFyis() {
      return (await records.list("fyi")).filter(({ fields }) => fields.arc === undefined).sort(newestFirst);
    },
    async fyisTouching(increment) {
      const found = couldBeId(increment) ? await records.get(increment) : null;
      if (found?.type !== "increment") return [];
      const capabilities = (found.fields as FieldsOf<"increment">).capabilities ?? [];
      const contracts = (await records.list("contract")).filter(({ fields }) => fields.capability !== undefined && capabilities.includes(fields.capability)).map(({ id }) => id);
      const about = new Set([...capabilities, ...contracts]);
      return (await records.list("fyi")).filter(({ fields }) => about.has(fields.about)).sort(newestFirst);
    },
  };
}

async function askedFyis(records: FyiStore, ids: readonly string[], undone: string): Promise<SchemaRecord<"fyi">[]> {
  const found = await Promise.all(ids.map(async (id) => (couldBeId(id) ? await records.get(id) : null)));
  const absent = ids.filter((_, at) => found[at] === null);
  const otherKind = ids.filter((_, at) => found[at] !== null && found[at]!.type !== "fyi");
  const refused = [
    ...(absent.length === 0 ? [] : [`no FYI ${absent.join(", ")}${inProject(records.project)}`]),
    ...(otherKind.length === 0 ? [] : [`no FYI ${otherKind.join(", ")}`]),
  ];
  if (refused.length > 0) throw new Error(`${refused.join(", and ")}; ${undone}`);
  return found as SchemaRecord<"fyi">[];
}

function fyiMarking(records: FyiStore): Pick<FyiInbox, "markFyisHeard" | "markFyisUnheard" | "placeFyis"> {
  return {
    async markFyisHeard(ids, options = {}) {
      const asked = await askedFyis(records, ids, "nothing was marked heard");
      const heardAt = new Date().toISOString();
      const { unheard: live } = await liveMessages(records);
      const atHand = [...live, ...asked.filter(({ id }) => !live.some((one) => one.id === id))];
      const reaches = await reachingOwner(records, atHand.map(({ fields }) => fields));
      const groups = groupFyis(atHand.filter(({ fields }) => reaches(fields)));
      const marked: string[] = [];
      for (const record of asked) {
        if (record.fields.heardAt !== undefined || marked.includes(record.id)) continue;
        const folded = live.filter((one) => groups.get(record.id)?.includes(one) && olderThan(one, record));
        for (const { id } of [{ id: record.id }, ...folded]) {
          if (marked.includes(id)) continue;
          await records.edit(id, { heardAt }, options);
          marked.push(id);
        }
      }
      return marked;
    },
    async markFyisUnheard(ids, options = {}) {
      const found = await askedFyis(records, ids, "nothing was marked unheard");
      const reaches = await reachingOwner(records, found.map(({ fields }) => fields));
      const cleared: string[] = [];
      for (const record of found) {
        if (record.fields.heardAt === undefined || cleared.includes(record.id)) continue;
        await records.edit(record.id, { heardAt: undefined, ...(reaches(record.fields) ? {} : { reason: "asked" }) }, options);
        cleared.push(record.id);
      }
      return cleared;
    },
    async placeFyis(ids, arc, options = {}) {
      const fyis = await askedFyis(records, ids, "nothing was placed");
      const target = couldBeId(arc) ? await records.get(arc) : null;
      if (target?.type !== "arc") throw new Error(`no arc ${arc}${target === null ? inProject(records.project) : ""}; nothing was placed`);
      const elsewhere = fyis.filter(({ fields }) => fields.arc !== undefined && fields.arc !== arc);
      if (elsewhere.length > 0) throw new Error(`${elsewhere.map(({ id, fields }) => `${id} is on ${fields.arc}`).join(", ")}; nothing was placed`);
      const placed: string[] = [];
      for (const record of fyis) {
        if (record.fields.arc !== undefined || placed.includes(record.id)) continue;
        await records.edit(record.id, { arc }, options);
        placed.push(record.id);
      }
      return placed;
    },
  };
}

export function fyiMethods(records: FyiStore): FyiInbox {
  return { ...fyiWriting(records), ...fyiReading(records), ...fyiMarking(records) };
}
