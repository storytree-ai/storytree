import type { HistoryEntry, HistoryFilter, RecordEnvelope } from "./types.js";

export interface Change {
  seq: number;
  recordId: string;
  type: string;
  action: HistoryEntry["action"];
  record: RecordEnvelope;
}

export interface ChangesFilter {
  readonly types?: readonly string[];
  readonly actions?: readonly HistoryEntry["action"][];
  readonly fields?: readonly string[];
  readonly healthColumns?: readonly string[];
}

export interface Changes {
  changes: Change[];
  cursor: number;
}

export interface ChangeSource {
  history(filter?: HistoryFilter): Promise<HistoryEntry[]>;
}

export async function changesSince(records: ChangeSource, cursor: number, { types, actions, fields, healthColumns }: ChangesFilter = {}): Promise<Changes> {
  if (!Number.isSafeInteger(cursor) || cursor < 0) {
    throw new RangeError(
      `changesSince takes a cursor: 0 to read from the start, or a cursor an earlier call handed back ` +
        `(a whole number, 0 or more), not ${typeof cursor === "string" ? JSON.stringify(cursor) : String(cursor)}`,
    );
  }
  const upTo = healthColumns === undefined ? undefined : (await records.history({ since: cursor, newest: 1, fields: [] })).at(-1)?.seq ?? cursor;
  const entries = await records.history({
    since: cursor,
    ...(types === undefined ? {} : { types }),
    ...(actions === undefined ? {} : { actions }),
    ...(fields === undefined ? {} : { fields }),
    ...(healthColumns === undefined ? {} : { healthColumns, upTo: upTo! }),
  });
  return {
    changes: entries.map(({ seq, recordId, type, action, record }) => ({ seq, recordId, type, action, record })),
    cursor: upTo ?? entries.at(-1)?.seq ?? cursor,
  };
}
