import assert from "node:assert/strict";

import { connect, type Change, type RecordEnvelope, type Storytree } from "@storytree/library";

import { dropTestDatabases, testServerUrl } from "./pg.js";

export type ErrorClass = new (...args: never[]) => Error;

export async function withStorytree(projects: readonly string[], body: (storytree: Storytree) => Promise<void>): Promise<void> {
  const storytree = await connect({ url: testServerUrl() });
  try {
    await body(storytree);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases(projects.map((project) => `storytree_${project}`));
    }
  }
}

export function surface(object: object): string[] {
  const names = new Set<string>();
  for (let level: object | null = object; level !== null && level !== Object.prototype; level = Object.getPrototypeOf(level) as object | null) {
    for (const key of Reflect.ownKeys(level)) if (key !== "constructor") names.add(String(key));
  }
  return [...names].sort();
}

export function healthRecord(id: string, fields: Record<string, unknown>, createdAt: string, updatedAt = createdAt): RecordEnvelope {
  return { id, type: "health", version: 1, fields, createdAt, updatedAt };
}

export function withoutSeq(changes: readonly Change[]): Omit<Change, "seq">[] {
  return changes.map(({ seq: _seq, ...change }) => change);
}

export function assertIncreasing(changes: readonly Change[]): void {
  let previous = 0;
  for (const change of changes) {
    assert.ok(Number.isSafeInteger(change.seq) && change.seq > previous, `seq ${change.seq} comes after ${previous}`);
    previous = change.seq;
  }
}

export function at<T>(items: readonly T[], index: number): T {
  return items[index] ?? assert.fail(`there is no item ${index}`);
}

export function untyped(value: unknown): never {
  return value as never;
}
