import type { FieldsOf, RecordType, SchemaRecord, SchemaRecords, WriteOptions } from "../../records/index.js";
import type { CloseInput } from "./work-in-flight-types.js";

export interface ClosedIncrement {
  readonly increment: SchemaRecord<"increment">;
  readonly close: CloseInput;
  readonly previous: FieldsOf<"increment">["outcome"];
  readonly records: SchemaRecords;
  readonly options?: WriteOptions | undefined;
}

export interface ClosingStep {
  readonly remedies?: RecordType;
  onIncrementClosed?(closed: ClosedIncrement): Promise<void>;
}

let handed: readonly ClosingStep[] = [];

export function handClosingSteps(steps: readonly ClosingStep[]): void {
  handed = steps;
}

export function handedClosingSteps(): readonly ClosingStep[] {
  return handed;
}
