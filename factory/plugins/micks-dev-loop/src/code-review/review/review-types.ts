import type { Library, PluginPlan, PluginPlanHeld } from "@storytree/library";
import type { readNodeTwins } from "@storytree/map/twins";

import type { Graduated, Slice } from "../checks/checks.js";
import type { GraduatedFindings } from "../graduation/graduation.js";
import type { HitRow } from "../ledger/ledger.js";
import type { Grant, Mark, Moved, OwnerGrant, PanelRow, Panels, Rounds, Unmet, Unverified } from "./loop.js";
import type { TitledRule } from "./review-contracts.js";

export interface Brief {
  readonly project: string;
  readonly change: string;
  readonly iteration: number;
  readonly drill?: true;
  readonly given?: true;
  readonly slice?: Slice;
  readonly diff: string;
  readonly unverified?: readonly Unverified[];
  readonly passed?: readonly PassedDrive[];
  readonly evidence?: readonly string[];
  readonly files?: readonly string[];
  readonly rules?: { readonly arc?: string; readonly increment?: string; readonly role?: { readonly agent: string; readonly rules: readonly TitledRule[] }; readonly leftOut?: readonly (TitledRule & { readonly from: readonly string[] })[] };
  readonly mark?: Mark;
  readonly since?: { readonly review: number; readonly head: string; readonly moved?: readonly Moved[]; readonly files?: readonly string[]; readonly records?: readonly SinceRecord[] };
  readonly base?: Base;
  readonly pass?: "light" | "full";
  readonly packages: readonly string[];
  readonly capabilities?: readonly { readonly id: string; readonly title: string; readonly story: { readonly id: string; readonly title: string } }[];
  readonly addedByPlan?: readonly string[];
  readonly crossesNoCapability?: true;
  readonly noneNeeded?: string;
  readonly empty?: true;
  readonly answer?: readonly string[];
  readonly touched?: readonly string[];
  readonly contracts: readonly { readonly id: string; readonly title: string; readonly description?: string; readonly pending?: true; readonly capability?: string; readonly plugin?: string }[];
  readonly factory?: { readonly plugins: readonly string[]; readonly folder?: string; readonly diff?: string; readonly mark?: Mark; readonly unread?: string; readonly crossed?: string };
  readonly also?: readonly { readonly folder: string; readonly diff: string; readonly mark?: Mark }[];
  readonly unkept?: readonly { readonly folder: string; readonly head: string }[];
  readonly checkouts?: readonly ReadCheckout[];
  readonly confirmed?: string;
  readonly retired?: readonly { readonly id: string; readonly title: string; readonly reason: string; readonly capability?: string }[];
  readonly handed?: readonly { readonly id: string; readonly title: string; readonly to: string }[];
  readonly plan?: readonly PlanEntry[];
  readonly records?: readonly RecordEntry[];
  readonly readings?: readonly string[];
  readonly checks: readonly { readonly id: string; readonly title: string; readonly question: string; readonly graduated?: readonly Graduated[] }[];
  readonly guardrails?: readonly BriefGuardrail[];
  readonly reds?: readonly BriefRed[];
  readonly properties?: BriefProperty[];
  readonly apart?: readonly number[];
  readonly rounds?: Rounds;
  readonly reset?: { readonly after: number; readonly fix: string };
  readonly grant?: Grant;
  readonly planned?: PlanRecord;
  readonly earlier: readonly HitRow[];
  readonly judge: readonly number[];
}

export interface ReadCheckout {
  readonly folder: string;
  readonly own?: true;
  readonly carried?: string;
  readonly code: string;
  readonly test: string;
}

export interface Doors {
  readonly folder: string;
  readonly factory: string;
}

type MergedTwin = Awaited<ReturnType<typeof readNodeTwins>>[number];

export interface PlanRecord {
  readonly increment: {
    readonly id: string;
    readonly title: string;
    readonly objective: string;
    readonly body: string;
    readonly noneNeeded?: string;
    readonly waits: readonly { readonly on: string; readonly title?: string; readonly reason: string }[];
    readonly landed: readonly { readonly id: string; readonly title?: string }[];
    readonly waitsFor: readonly { readonly releaser: string; readonly note: string }[];
  };
  readonly arc: { readonly id: string; readonly title: string; readonly endState: string };
  readonly decisions: readonly { readonly id: string; readonly number: number; readonly title: string; readonly text: string }[];
  readonly twins: readonly { readonly node: string; readonly pairs: readonly MergedTwin[] }[];
}

export interface BriefRed {
  readonly folder?: string;
  readonly file: string;
  readonly line: number;
  readonly test: string;
  readonly red: boolean;
}

export interface BriefProperty {
  readonly folder?: string;
  readonly file: string;
  readonly test: string;
  readonly contract: string;
  readonly why: string;
  readonly result: string;
  readonly seed?: number;
  readonly path?: string;
}

export interface PassedDrive {
  readonly guardrail: string;
  readonly review: number;
  readonly pictures: readonly string[];
  readonly heard?: readonly string[];
}

export interface BriefGuardrail {
  readonly id: string;
  readonly on: { readonly id: string; readonly title: string };
  readonly check: string;
  readonly needs?: readonly string[];
  readonly words?: { readonly line: string; readonly place: string };
}

export type PlanEntry =
  | { readonly record: string; readonly type: string; readonly title: string; readonly after: Readonly<Record<string, unknown>> }
  | { readonly record: string; readonly type: string; readonly title: string; readonly retire: string };

export type RecordEntry =
  | { readonly record: string; readonly type: string; readonly title: string; readonly action: "created" | "updated"; readonly fields: Readonly<Record<string, unknown>> }
  | { readonly record: string; readonly type: string; readonly title: string; readonly action: "retired"; readonly reason: string };

export type SinceRecord = { readonly record: string; readonly title: string; readonly action: RecordEntry["action"] | "pending" | "withdrawn" };

export interface Writer {
  readonly actor: string;
  readonly from: string;
}

export interface Base {
  readonly ref: string;
  readonly local?: true;
}

export interface WorktreeChange {
  readonly diff: string;
  readonly base?: Base;
  readonly mark?: Mark;
  readonly root?: string;
  since(mark: Mark): string | undefined;
  foreign(mark: Mark): boolean;
}

export type PluginRead = { readonly folder: string; readonly change: WorktreeChange; readonly plan?: PluginPlan; readonly held?: PluginPlanHeld } | { readonly unread: string } | { readonly crossed: string };

export type PluginReader = (plugin: string) => PluginRead;

export interface ReviewReturn {
  readonly review: number;
  readonly checks: readonly {
    readonly check: string; readonly tripped?: boolean; readonly unverified?: string; readonly drives?: readonly string[];
    readonly hits?: readonly { readonly file?: string; readonly line?: number; readonly found: string; readonly part?: string; readonly to?: string }[];
    readonly named?: readonly { readonly file: string; readonly line: number; readonly found: string }[];
  }[];
  readonly contracts: readonly { readonly contract: string; readonly met?: boolean; readonly why?: string; readonly touched?: boolean; readonly test?: string; readonly at?: { readonly file: string; readonly line: number } }[];
  readonly rejections?: readonly { readonly hit: number; readonly accepted: boolean; readonly why?: string }[];
  readonly guardrails?: readonly DriveAnswer[];
  readonly evidence?: readonly TestEvidence[];
}

export interface TestEvidence {
  readonly contract: string;
  readonly state: "passing" | "failing" | "not-checked";
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly commit: string;
  readonly folder: string;
}

export type DriveAnswer =
  | { readonly guardrail: string; readonly pictures: readonly string[]; readonly trace: string }
  | { readonly guardrail: string; readonly fault: string }
  | { readonly guardrail: string; readonly passed: boolean; readonly why?: string; readonly pictures: readonly string[] };

export interface Failed {
  readonly guardrail: string;
  readonly why: string;
  readonly elsewhere?: true;
}

export interface OnMain {
  readonly guardrail: string;
  readonly why: string;
}

export interface OnMainAnswer {
  readonly guardrail: string;
  readonly pictures: readonly string[];
  readonly trace: string;
}

export interface Inconclusive {
  readonly guardrail: string;
  readonly why: string;
  readonly fault?: true;
}

export interface DrivesBrief {
  readonly project: string;
  readonly change: string;
  readonly review: number;
  readonly commit?: string;
  readonly answered?: true;
  readonly factory?: string;
  readonly drives: readonly (BriefGuardrail & { readonly main?: Main })[];
}

export interface DrivesPrompt extends DrivesBrief {
  readonly increment: { readonly id: string; readonly title: string; readonly objective?: string };
}

export interface Main {
  readonly pictures: readonly string[];
  readonly trace: string;
}

export type Verdict = "passed" | "failed" | "inconclusive";

export interface DrivesReturn {
  readonly review: number;
  readonly drives: readonly (
    | { readonly guardrail: string; readonly verdict: Verdict; readonly why?: string; readonly pictures?: readonly string[]; readonly heard?: readonly string[]; readonly trace: string; readonly onMain?: boolean; readonly minutes?: number }
    | { readonly guardrail: string; readonly fault: string; readonly minutes?: number }
  )[];
}

export interface Read {
  readonly review: string;
  readonly commit?: string;
  readonly verdicts: readonly {
    readonly guardrail: string; readonly verdict: Verdict; readonly why?: string; readonly evidence: { readonly pictures: readonly string[]; readonly heard?: readonly string[]; readonly trace: string };
    readonly onMain?: { readonly accepted: boolean; readonly evidence: { readonly pictures: readonly string[]; readonly trace: string } };
    readonly at?: string;
    readonly minutes?: number;
    readonly falseAlarm?: string;
  }[];
  readonly faults?: readonly { readonly guardrail: string; readonly fault: string; readonly at?: string; readonly minutes?: number }[];
  readonly earlier?: readonly (Read["verdicts"][number] | NonNullable<Read["faults"]>[number])[];
}

export interface Taken {
  readonly review: string;
  readonly hits: readonly HitRow[];
  readonly folded: readonly { readonly check: string; readonly file: string; readonly line: number; readonly into: number }[];
  readonly unmet: readonly Unmet[];
  readonly unverified: readonly Unverified[];
  readonly failed: readonly Failed[];
  readonly inconclusive: readonly Inconclusive[];
  readonly onMain: readonly OnMain[];
  readonly standing: readonly HitRow[];
  readonly named: readonly { readonly check: string; readonly file: string; readonly line: number; readonly found: string }[];
  readonly graduatedNotRun?: string;
  readonly namesNoCapability?: string;
  readonly crossesNoCapability?: true;
}

export interface Reviews extends Panels {
  brief(library: Library, change: string, diff: string | WorktreeChange, base?: Base, plugins?: PluginReader, also?: readonly WorktreeChange[], writers?: readonly Writer[], checkout?: string): Promise<Brief>;
  take(project: string, change: string, review: ReviewReturn, graduated?: GraduatedFindings, evidence?: readonly TestEvidence[]): Promise<Taken>;
  awaiting(project: string, change: string): Promise<Brief | undefined>;
  standing(project: string, change: string): Promise<HitRow[]>;
  unmet(library: Library, change: string): Promise<Unmet[]>;
  unverified(project: string, change: string): Promise<Unverified[]>;
  unreviewed(project: string, change: string, doors: Doors): Promise<("code" | "test")[]>;
  failed(project: string, change: string): Promise<Failed[]>;
  inconclusive(project: string, change: string): Promise<Inconclusive[]>;
  drives(project: string, change: string): Promise<DrivesBrief>;
  drove(project: string, change: string, answers: DrivesReturn): Promise<Read>;
  answerOnMain(project: string, change: string, answer: OnMainAnswer): Promise<void>;
  falseAlarm(project: string, change: string, guardrail: string, reason: string): Promise<void>;
  onMain(project: string, change: string): Promise<OnMain[]>;
  grant(library: Library, change: string, question: string): Promise<OwnerGrant>;
}

export interface Standing {
  readonly standing: HitRow[];
  readonly unmet: Unmet[];
  readonly unverified: Unverified[];
  readonly unreviewed: ("code" | "test")[];
  readonly failed: Failed[];
  readonly inconclusive: Inconclusive[];
  readonly onMain: OnMain[];
}

export interface TakenRow extends PanelRow {
  readonly iteration: number;
  readonly brief: Brief;
  readonly taken: ReviewReturn;
  readonly reading: Read | null;
  readonly on_main?: readonly (OnMainAnswer & { readonly failed: string })[] | null;
  readonly taken_at?: Date | null;
  readonly digest?: string | null;
}
