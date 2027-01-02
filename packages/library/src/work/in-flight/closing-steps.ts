import { stepsNamed, type FieldsOf, type RecordType, type SchemaRecord, type SchemaRecords, type WriteOptions } from "../../records/index.js";
import type { CloseInput } from "./work-in-flight-types.js";

export interface ClosedIncrement {
  readonly increment: SchemaRecord<"increment">;
  readonly close: CloseInput;
  readonly previous: FieldsOf<"increment">["outcome"];
  readonly records: SchemaRecords;
  readonly options?: WriteOptions | undefined;
}

export interface ClosingStep {
  readonly step: "increment closed";
  readonly remedies?: RecordType;
  onIncrementClosed?(closed: ClosedIncrement): Promise<void>;
}

export function handedClosingSteps(): readonly ClosingStep[] {
  return stepsNamed<ClosingStep>("increment closed");
}
