// Capability 2 · The store
import assert from "node:assert/strict";

import type { HistoryEntry, RecordEnvelope, Transactions } from "./types.js";

export type ContractEntry = readonly [number: string, title: string, body: (store: Transactions) => Promise<void>];

export const RACERS = 8;

export function assertTimestamp(value: unknown, what: string): void {
  assert.equal(typeof value, "string", `${what} is a string`);
  assert.equal(new Date(value as string).toISOString(), value, `${what} is an ISO 8601 timestamp`);
}

export function changesOf(entries: readonly HistoryEntry[]): Omit<HistoryEntry, "seq" | "at" | "recordedBy">[] {
  let previous = 0;
  for (const entry of entries) {
    assert.ok(Number.isSafeInteger(entry.seq) && entry.seq > 0, `seq ${entry.seq} is a positive whole number`);
    assert.ok(entry.seq > previous, `seq ${entry.seq} comes after ${previous}: strictly increasing`);
    assertTimestamp(entry.at, `the at of entry ${entry.seq}`);
    previous = entry.seq;
  }
  return entries.map(({ seq: _seq, at: _at, recordedBy: _recordedBy, ...change }) => change);
}

export function byN(records: readonly RecordEnvelope[]): RecordEnvelope[] {
  return [...records].sort((a, b) => Number(a.fields.n) - Number(b.fields.n));
}

export async function warmUp(store: Transactions): Promise<void> {
  await Promise.all(Array.from({ length: RACERS }, () => store.get("warm-up")));
}
