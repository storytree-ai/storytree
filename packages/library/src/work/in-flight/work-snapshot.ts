// Capability 10 · Arcs and increments
import { byCreation, type FieldsOf, type SchemaRecord } from "../../records/index.js";
import { heldOnOpen } from "../questions/owner-questions.js";
import { arcHold, claimHold, holdsOf, incrementHold, noteWaits, onClaim, type ClaimReading, type Hold, type Holds, type Wait } from "./waits.js";
import type { ArcState, ArcView, SURVEY_INCREMENT_FIELDS } from "./work-in-flight-types.js";

export type ArcFacts = Omit<SchemaRecord<"arc">, "fields"> & { fields: Pick<FieldsOf<"arc">, "waits" | "parked" | "parkedUntil"> };
export const FACT_FIELDS = ["arc", "status", "waits", "waitsFor", "heldOn", "outcome"] as const;
export type IncrementField = (typeof FACT_FIELDS)[number] | (typeof SURVEY_INCREMENT_FIELDS)[number];
export type IncrementFacts = Omit<SchemaRecord<"increment">, "fields"> & { fields: Pick<FieldsOf<"increment">, (typeof FACT_FIELDS)[number]> };
export type QuestionFacts = Omit<SchemaRecord<"question">, "fields"> & { fields: Pick<FieldsOf<"question">, "arc" | "lifecycle"> };

export class Snapshot {
  readonly arcs: ReadonlyMap<string, ArcFacts>;
  readonly increments: ReadonlyMap<string, IncrementFacts>;
  readonly #byArc = new Map<string, IncrementFacts[]>();
  readonly #questionsByArc = new Map<string, QuestionFacts[]>();
  readonly #questions: readonly QuestionFacts[];

  constructor(
    arcs: readonly ArcFacts[],
    increments: readonly IncrementFacts[],
    questions: readonly QuestionFacts[],
    readonly hasIncrements: ReadonlySet<string>,
    readonly landed: ReadonlySet<string>,
    readonly capabilityTitles: ReadonlyMap<string, string>,
  ) {
    this.arcs = new Map(arcs.map((arc) => [arc.id, arc]));
    this.#questions = questions;
    this.increments = new Map(increments.map((increment) => [increment.id, increment]));
    for (const increment of [...increments].sort(byCreation)) {
      const siblings = this.#byArc.get(increment.fields.arc);
      if (siblings === undefined) this.#byArc.set(increment.fields.arc, [increment]);
      else siblings.push(increment);
    }
    for (const question of questions) {
      const siblings = this.#questionsByArc.get(question.fields.arc);
      if (siblings === undefined) this.#questionsByArc.set(question.fields.arc, [question]);
      else siblings.push(question);
    }
  }

  waitHolds(record: ArcFacts | IncrementFacts, claimed?: ReadonlySet<string>): Hold[] {
    if (record.type === "arc") return holdsOf(record.fields.waits, (wait) => this.arcWaitHold(wait));
    const increment = record as IncrementFacts;
    if (increment.fields.status === "closed") return [];
    return [
      ...holdsOf(increment.fields.waits, (wait) => (onClaim(wait) ? claimHold(wait, claimed, this.capabilityTitles.get(wait.on)) : this.incrementHold(wait))),
      ...holdsOf(this.arcs.get(increment.fields.arc)?.fields.waits, (wait) => this.arcWaitHold(wait)),
    ];
  }

  questionsOf(arc: string): QuestionFacts[] {
    return this.#questionsByArc.get(arc) ?? [];
  }

  heldOn(increment: IncrementFacts): string[] {
    return increment.fields.status === "closed" ? [] : heldOnOpen(increment, this.#questions);
  }

  openIncrementsOf(arc: string): IncrementFacts[] {
    return (this.#byArc.get(arc) ?? []).filter((increment) => increment.fields.status !== "closed");
  }

  arcHold(wait: Wait): Hold | undefined {
    const arc = this.arcs.get(wait.on);
    const closed = arc === undefined
      ? undefined
      : arcState(arc, this.#byArc.get(arc.id) ?? [], this.#questionsByArc.get(arc.id) ?? [], new Date(), this.hasIncrements.has(arc.id)) === "closed";
    return arcHold(wait, closed);
  }

  arcWaitHold(wait: Wait): Hold | undefined {
    return this.arcs.has(wait.on) ? this.arcHold(wait) : this.incrementHold(wait);
  }

  incrementHold(wait: Wait): Hold | undefined {
    return incrementHold(wait, this.landed.has(wait.on), this.increments.has(wait.on));
  }
}

export function arcState(
  arc: ArcFacts,
  increments: readonly IncrementFacts[],
  questions: readonly QuestionFacts[],
  at: Date = new Date(),
  hasIncrements: boolean = increments.length > 0,
): ArcState {
  if (isParked(arc, at)) return "parked";
  if (!hasIncrements) return "active";
  if (increments.some((increment) => increment.fields.status !== "closed")) return asleepUntil(arc, increments, questions, at) === undefined ? "active" : "parked";
  return questions.some((question) => question.fields.lifecycle === "open") ? "active" : "closed";
}

export function holdsIn(work: Snapshot, at: Date, { claimed }: ClaimReading): Holds {
  const live = [...work.arcs.values(), ...work.increments.values()];
  const open = [...work.increments.values()];
  return {
    waits: Object.fromEntries(live.map((record) => [record.id, work.waitHolds(record, claimed)])),
    heldOn: Object.fromEntries(open.map((increment) => [increment.id, work.heldOn(increment)])),
    waitsFor: Object.fromEntries(open.map((increment) => [increment.id, noteWaits(increment.fields.waitsFor, at)])),
  };
}

export function arcViewOf(arc: SchemaRecord<"arc">, increments: SchemaRecord<"increment">[], questions: SchemaRecord<"question">[], at: Date): ArcView {
  const state = arcState(arc, increments, questions, at);
  const wakes = state !== "parked" ? undefined : isParked(arc, at) ? arc.fields.parkedUntil : asleepUntil(arc, increments, questions, at);
  return { arc, state, ...(wakes === undefined ? {} : { wakes }), increments, questions };
}

export function asleepUntil(arc: ArcFacts, increments: readonly IncrementFacts[], questions: readonly QuestionFacts[], at: Date): string | undefined {
  if ((arc.fields.waits ?? []).length > 0 || questions.some((question) => question.fields.lifecycle === "open")) return undefined;
  const settled = new Set(questions.filter((question) => question.fields.lifecycle !== "open").map(({ id }) => id));
  const byId = new Map(increments.map((increment) => [increment.id, increment]));
  const days = new Map<string, string | undefined>();
  const until = (increment: IncrementFacts): string | undefined => {
    if (days.has(increment.id)) return days.get(increment.id);
    days.set(increment.id, undefined);
    const { status, waitsFor, waits, heldOn } = increment.fields;
    const notes = noteWaits(waitsFor, at).filter(({ holds }) => holds);
    if (status !== "proposal" || notes.some(({ releaser }) => releaser === "owner") || (heldOn ?? []).some((id) => !settled.has(id))) return undefined;
    const candidates = notes.flatMap(({ checkBack }) => (checkBack === undefined ? [] : [checkBack]));
    for (const { on } of waits ?? []) {
      const blocker = byId.get(on);
      if (blocker?.fields.status === "closed" && blocker.fields.outcome?.disposition === "landed") continue;
      const day = blocker === undefined || blocker.fields.status === "closed" ? undefined : until(blocker);
      if (day === undefined) return undefined;
      candidates.push(day);
    }
    const day = candidates.sort()[0];
    days.set(increment.id, day);
    return day;
  };
  const open = increments.filter((increment) => increment.fields.status !== "closed");
  const each = open.map(until);
  return each.some((day) => day === undefined) ? undefined : (each as string[]).sort()[0];
}

export function isParked(arc: ArcFacts, at: Date = new Date()): boolean {
  const { parked, parkedUntil } = arc.fields;
  return parked === true && (parkedUntil === undefined || at.getTime() < Date.parse(`${parkedUntil}T00:00:00Z`));
}
