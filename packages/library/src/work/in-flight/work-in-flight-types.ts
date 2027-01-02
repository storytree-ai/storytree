import type { FieldsOf, SchemaRecord, WriteOptions } from "../../records/index.js";
import { INCREMENT_STATUSES } from "../schema.js";
import type { ClaimReading, Holds, Wait } from "./waits.js";
import type { WaitWrite } from "./wait-writes.js";

export type IncrementStatus = (typeof INCREMENT_STATUSES)[number];
export type SettledQuestion = SchemaRecord<"question"> & { released: { id: string; title: string }[] };

export type ArcState = "active" | "parked" | "closed";
export type Disposition = NonNullable<FieldsOf<"increment">["outcome"]>["disposition"];

export interface CloseInput {
  readonly pr?: string;
  readonly note?: string;
  readonly disposition: Disposition;
  readonly date?: string;
}

export type Overtake = NonNullable<FieldsOf<"increment">["overtakes"]>[number];

export interface NewIncrement {
  readonly arc: string;
  readonly title: string;
  readonly objective: string;
  readonly body: string;
  readonly rules?: string;
  readonly leavesOut?: string[];
  readonly capabilities?: string[];
  readonly noneNeeded?: string;
  readonly links?: string[];
  readonly remedies?: string[];
  readonly overtakes?: Overtake[];
  readonly heldOn?: string[];
  readonly machine?: string;
  readonly estimateHours?: number;
  readonly escape?: Escape;
  readonly waits?: Wait[];
  readonly waitsFor?: (WaitWrite & { readonly note: string })[];
  readonly outcome?: CloseInput;
}

export interface IncrementEdit {
  readonly title?: string;
  readonly objective?: string;
  readonly body?: string;
  readonly appendBody?: string;
  readonly rules?: string | undefined;
  readonly leavesOut?: string[] | undefined;
  readonly capabilities?: string[] | undefined;
  readonly noneNeeded?: string | undefined;
  readonly links?: string[] | undefined;
  readonly remedies?: string[] | undefined;
  readonly overtakes?: Overtake[] | undefined;
  readonly heldOn?: string[] | undefined;
  readonly machine?: string | undefined;
  readonly estimateHours?: number | undefined;
  readonly escape?: Escape | undefined;
}

export type Escape = NonNullable<FieldsOf<"increment">["escape"]>;

export type NewArc = Omit<FieldsOf<"arc">, "parked">;
export type ArcEdit = { [F in keyof NewArc]?: NewArc[F] | undefined };

export interface ParkedOn {
  readonly arc: string;
  readonly title: string;
}

export interface OpenIncrement {
  increment: string;
  title: string;
  active?: true;
  waits?: OpenWait[];
}

export type OpenWait =
  | { kind: "work"; on: string; title: string; state?: "active" | "ready" }
  | { kind: "claim"; on: string; title: string }
  | { kind: "question"; on: string }
  | { kind: "owner" | "event"; note: string };

declare module "../../map/health/health-record.js" {
  interface PartWork {
    parkedOn?: ParkedOn[];
    openWork?: OpenIncrement[];
  }
}

export interface ParkOptions extends WriteOptions {
  readonly until?: string;
}

export interface ArcView {
  readonly arc: SchemaRecord<"arc">;
  readonly state: ArcState;
  readonly wakes?: string;
  readonly increments: SchemaRecord<"increment">[];
  readonly questions: SchemaRecord<"question">[];
}

export const BOARD_INCREMENT_FIELDS = ["arc", "title", "objective", "status", "parked", "capabilities", "links", "waits", "waitsFor", "heldOn", "outcome", "machine"] as const;

export type BoardIncrement = Omit<SchemaRecord<"increment">, "fields"> & { fields: Pick<FieldsOf<"increment">, (typeof BOARD_INCREMENT_FIELDS)[number]> };

export interface BoardArcView {
  readonly arc: SchemaRecord<"arc">;
  readonly state: ArcState;
  readonly wakes?: string;
  readonly closed?: string;
  readonly increments: BoardIncrement[];
  readonly questions: SchemaRecord<"question">[];
}

export const SURVEY_INCREMENT_FIELDS = ["arc", "title", "status", "parked", "capabilities", "machine", "estimateHours", "waits", "waitsFor", "heldOn", "outcome"] as const;

export type SurveyIncrement = Omit<SchemaRecord<"increment">, "fields"> & { fields: Pick<FieldsOf<"increment">, (typeof SURVEY_INCREMENT_FIELDS)[number]> };

export interface SurveyArc {
  readonly id: string;
  readonly createdAt: string;
  readonly state: ArcState;
  readonly wakes?: string;
  readonly title?: string;
  readonly priority?: number;
  readonly openQuestions: number;
}

export interface SurveyOptions {
  readonly also?: readonly string[];
  readonly closedTitles?: boolean;
  readonly empty?: (arcs: readonly string[]) => Promise<ReadonlySet<string>>;
}

export interface WorkSurvey {
  readonly arcs: SurveyArc[];
  readonly increments: SurveyIncrement[];
  holds(reading?: ClaimReading): Holds;
}

export interface DayWindow {
  readonly from: string;
  readonly to: string;
}

export class LifecycleError extends Error {
  readonly id: string;
  readonly from: IncrementStatus;
  readonly to: IncrementStatus;

  constructor(id: string, from: IncrementStatus, to: IncrementStatus) {
    super(
      from === "closed"
        ? `increment ${JSON.stringify(id)} is closed, which is final: it cannot become ${to}`
        : `increment ${JSON.stringify(id)} is ${from}, and moves only forward (${INCREMENT_STATUSES.join(" → ")}): it cannot become ${to}`,
    );
    this.name = "LifecycleError";
    this.id = id;
    this.from = from;
    this.to = to;
  }
}

export interface OpenListing {
  readonly increment: string;
  readonly title: string;
  readonly arc: string;
  readonly capabilities: readonly string[];
}

export function listedSaid(other: OpenListing): string {
  return `${other.capabilities.join(", ")} ${isAre(other)} already on the capabilities list of ${listingOf(other)}`;
}

export function listedNotice(other: OpenListing): string {
  return `Note: ${other.capabilities.join(", ")} ${isAre(other)} also on the capabilities list of ${listingOf(other)}; your edit is saved`;
}

const isAre = (other: OpenListing): string => (other.capabilities.length === 1 ? "is" : "are");
const listingOf = (other: OpenListing): string => `open increment ${other.increment} (${JSON.stringify(other.title)}, on arc ${other.arc})`;

export function rank(status: string): number {
  return (INCREMENT_STATUSES as readonly string[]).indexOf(status);
}

const EDITABLE: ReadonlySet<string> = new Set(["title", "objective", "body", "appendBody", "rules", "leavesOut", "capabilities", "noneNeeded", "links", "remedies", "overtakes", "heldOn", "machine", "estimateHours", "escape"]);

export function refuseUneditable(fields: IncrementEdit): void {
  const other = Object.keys(fields).find((key) => !EDITABLE.has(key));
  if (other !== undefined) {
    throw new RangeError(`editIncrement changes ${[...EDITABLE].join(", ")}, not ${JSON.stringify(other)}: an increment's arc, status and outcome move through their own verbs`);
  }
}

export function escapeAnswer(escape: Escape | undefined, close: CloseInput): { escape?: Escape } {
  return close.disposition === "landed" && escape === undefined ? { escape: "none" } : {};
}

export function outcomeOf(close: CloseInput): NonNullable<FieldsOf<"increment">["outcome"]> {
  return {
    date: close.date ?? new Date().toISOString().slice(0, 10),
    ...(close.pr === undefined ? {} : { pr: close.pr }),
    ...(close.note === undefined ? {} : { note: close.note }),
    disposition: close.disposition,
  };
}
