import type { Library, PendingChange, PlanChange, RecordType, SchemaRecord, WriteOptions } from "../../index.js";
import type { HeldClaim } from "../../knowledge/index.js";
import { PLAN_TYPES, type ContractWriteOptions } from "../../map/index.js";
import { type ListChanges, stepsNamed } from "../../records/index.js";

export type PlanEdit = { readonly held: string; readonly title?: string } | { readonly refused: string } | { readonly edited: SchemaRecord };

type Claims = readonly HeldClaim[];
export type NewRecord = Parameters<Library["pendNew"]>[1];
type Waiting = Extract<PendingChange, { after: unknown }>;

export interface PlanHoldStep {
  readonly step: "plan hold";
  plans(type: string): boolean;
  held(claims: Claims, session: string): string | undefined;
  said(increment: string): string;
  liveSaid(claims: Claims, session: string, undo: string): string;
  pending(library: Library, claims: Claims, session: string): Promise<readonly PendingChange[]>;
  waiting(library: Library, claims: Claims, session: string, id: string): Promise<{ readonly increment: string; readonly change: Waiting } | undefined>;
  refuseWrite(library: Library, claims: Claims, session: string, id: string): Promise<string | undefined>;
  hold(library: Library, claims: Claims, session: string, change: PlanChange, writer: WriteOptions): Promise<string | undefined>;
  holdNew(library: Library, claims: Claims, session: string, change: NewRecord, writer: WriteOptions): Promise<{ readonly held: string; readonly pending: Waiting } | undefined>;
  move(library: Library, claims: Claims, session: string, contracts: readonly string[], to: { readonly capability: string } | { readonly edge: string }, writer: ContractWriteOptions): Promise<{ readonly held: string; readonly results: readonly { readonly pending: PendingChange }[] } | { readonly refused: string } | undefined>;
  edit(library: Library, claims: Claims, session: string, target: { readonly type: RecordType; readonly id: string; readonly fields: Record<string, unknown>; readonly live?: boolean; readonly increment?: string | undefined }, writer: ContractWriteOptions & Pick<ListChanges, "read">): Promise<PlanEdit | null>;
}

const UNHELD: PlanHoldStep = {
  step: "plan hold",
  plans: (type) => PLAN_TYPES.has(type),
  held: () => undefined,
  said: () => "",
  liveSaid: () => "",
  pending: async () => [],
  waiting: async () => undefined,
  refuseWrite: async () => undefined,
  hold: async () => undefined,
  holdNew: async () => undefined,
  move: async () => undefined,
  async edit(library, _claims, _session, { type, id, fields }, writer) {
    const edit = fields as never;
    const edited =
      type === "story"
        ? await library.editStory(id, edit, writer)
        : type === "capability"
          ? await library.editCapability(id, edit, writer)
          : type === "contract"
            ? await library.editContract(id, edit, writer)
            : await library.editEdge(id, edit, writer);
    return edited === null ? null : { edited };
  },
};

export function planHold(): PlanHoldStep {
  return stepsNamed<PlanHoldStep>("plan hold")[0] ?? UNHELD;
}
