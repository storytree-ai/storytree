import type { PlanHoldStep } from "../door/commands/plan-hold.js";
import type { RetireGuardStep } from "../door/api/library.js";
import type { NoteRecordedStep } from "../knowledge/index.js";
import type { HealthReactionsStep, PlanArcsStep, PlanPendingStep, WorkModel } from "../map/index.js";
import { byCreation, type RecordStore, type StoryStep } from "../records/index.js";
import { withPending } from "./in-flight/pending-changes.js";
import { editPlanRecord, heldIncrement, heldPending, heldSaid, holdNewPlan, holdPlanChange, isPlanRecordType, liveSaid, movePlanContracts, refuseHeldPlanWrite, waitingRecord } from "./in-flight/plan-hold.js";
import { WorkInFlight } from "./in-flight/work-in-flight.js";
import { offerRecordedNote } from "./questions/fyi.js";

declare module "../knowledge/notes/knowledge.js" {
  interface KnowledgeWriteOptions {
    readonly arc?: string;
  }
}

const flights = new WeakMap<RecordStore, WorkInFlight>();

export function flightOn(records: RecordStore, work?: WorkModel): WorkInFlight {
  let flight = flights.get(records);
  if (flight === undefined) flights.set(records, (flight = new WorkInFlight(records, work, records.project)));
  return flight;
}

const planPending: PlanPendingStep = {
  step: "plan pending",
  open: async (records) => (await records.select("increment", ["pending"], { not: { status: "closed" } })).map(({ id, fields }) => ({ id, changes: fields.pending ?? [] })),
  over: withPending,
};

const planArcs: PlanArcsStep = {
  step: "plan arcs",
  arcs: async (records) => (await records.list("arc")).sort(byCreation).map(({ id, fields: { title, description, stories = [] } }) => ({ id, title, ...(description === undefined ? {} : { description }), stories: [...stories] })),
};

const healthReactions: HealthReactionsStep = { step: "health reactions", on: flightOn };

const planHold: PlanHoldStep = {
  step: "plan hold",
  plans: isPlanRecordType,
  held: heldIncrement,
  said: heldSaid,
  liveSaid,
  pending: heldPending,
  waiting: waitingRecord,
  refuseWrite: refuseHeldPlanWrite,
  hold: holdPlanChange,
  holdNew: holdNewPlan,
  move: movePlanContracts,
  edit: editPlanRecord,
};

const noteRecorded: NoteRecordedStep = { step: "note recorded", recorded: offerRecordedNote };

const retireGuard: RetireGuardStep = { step: "retire guard", guard: (records, work, id, retire) => flightOn(records, work).guarded(id, retire) };

export const WORK_STEPS: readonly StoryStep[] = [planPending, planArcs, healthReactions, planHold, noteRecorded, retireGuard];
