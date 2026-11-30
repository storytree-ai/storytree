// Capability 4 · The plan
import assert from "node:assert/strict";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { connect, LIBRARY_SCHEMA, SCHEMA_VERSIONS } from "../../project/index.js";
import { DependencyLoopError, MemoryTransactions, MissingReferenceError, SchemaError, SchemaRecords, type RecordEnvelope, type RecordType, type Transactions } from "../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { WorkModel } from "../index.js";

export interface Library {
  readonly work: WorkModel;
  readonly records: SchemaRecords;
  readonly transactions: Transactions;
  cleanup(): Promise<void>;
}

export interface Backend {
  readonly label: string;
  open(): Promise<Library>;
}

const memory: Backend = {
  label: "memory",
  async open() {
    const transactions = new MemoryTransactions();
    const records = new SchemaRecords(transactions, LIBRARY_SCHEMA);
    return { work: new WorkModel(records), records, transactions, cleanup: async () => {} };
  },
};

const postgres: Backend = {
  label: "postgres",
  async open() {
    const name = uniqueProjectName();
    const storytree = await connect({ url: testServerUrl() });
    const cleanup = async (): Promise<void> => {
      try {
        await storytree.close();
      } finally {
        await dropTestDatabases([`storytree_${name}`]);
      }
    };
    try {
      const project = await storytree.openProject(name);
      return { work: project.work, records: project.records, transactions: project.transactions, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  },
};

export const BACKENDS: readonly Backend[] = [memory, postgres];

export const NO_STORY = "story_000000000000";
export const NO_CAPABILITY = "capability_000000000000";

export const UNSTORABLE = ["story_\u0000", "story_\uD83C"];

export type Contract = (number: string, title: string, body: (library: Library) => Promise<void>) => void;

export function contractOn(backend: Backend): Contract {
  return (number, title, body) => {
    test(`${number} [${backend.label}] ${title}`, async () => {
      const library = await backend.open();
      try {
        await body(library);
      } finally {
        await library.cleanup();
      }
    });
  };
}

export async function assertCreated(
  transactions: Transactions,
  record: RecordEnvelope,
  type: RecordType,
  fields: Record<string, unknown>,
): Promise<void> {
  assert.match(record.id, new RegExp(`^${type}_[0-9a-f]{12}$`), `a generated ${type} id: ${record.id}`);
  assert.deepEqual(
    record,
    { id: record.id, type, version: SCHEMA_VERSIONS[type], fields, createdAt: record.createdAt, updatedAt: record.createdAt },
    `a new ${type}, holding exactly the fields given`,
  );
  assert.deepEqual(await transactions.get(record.id), record, `the ${type} is stored as returned`);
}

export async function laterThan(record: { readonly createdAt: string }): Promise<void> {
  await waitUntil(() => Date.now() > Date.parse(record.createdAt), 5_000, `the clock to pass ${record.createdAt}`);
}

export async function createInOrder<R extends { readonly id: string; readonly createdAt: string }>(
  count: number,
  create: (n: number) => Promise<R>,
): Promise<R[]> {
  const created: R[] = [];
  while (created.length < count || inIdOrder(created)) {
    const record = await create(created.length);
    created.push(record);
    await laterThan(record);
  }
  return created;
}

function inIdOrder(records: readonly { readonly id: string }[]): boolean {
  return records.every((record, n) => n === 0 || at(records, n - 1).id < record.id);
}

export function at<T>(items: readonly T[], index: number): T {
  return items[index] ?? assert.fail(`there is no item ${index}`);
}

export function untyped(value: unknown): never {
  return value as never;
}

const MUST_NAME: Readonly<Record<string, string>> = {
  story: "story",
  capability: "capability",
  stories: "story",
  dependsOn: "capability",
  from: "capability",
  to: "capability",
  edge: "edge",
};

export function missingReference(field: string, id: string, found?: RecordType): (error: unknown) => true {
  return (error) => {
    assert.ok(error instanceof MissingReferenceError, `expected a MissingReferenceError, got: ${String(error)}`);
    assert.deepEqual(
      { field: error.field, id: error.id, expected: error.expected, found: error.found },
      { field, id, expected: MUST_NAME[field], found },
      error.message,
    );
    for (const part of [JSON.stringify(field), JSON.stringify(id), ...(found === undefined ? [] : [found])]) {
      assert.ok(error.message.includes(part), `the message names ${part}: ${error.message}`);
    }
    return true;
  };
}

export function dependencyLoop(path: readonly string[]): (error: unknown) => true {
  return (error) => {
    assert.ok(error instanceof DependencyLoopError, `expected a DependencyLoopError, got: ${String(error)}`);
    assert.deepEqual(error.path, path);
    assert.ok(error.message.includes(path.join(" → ")), `the message names the loop: ${error.message}`);
    return true;
  };
}

export function schemaError(type: RecordType, fields: readonly string[]): (error: unknown) => true {
  return (error) => {
    assert.ok(error instanceof SchemaError, `expected a SchemaError, got: ${String(error)}`);
    assert.equal(error.type, type, error.message);
    assert.deepEqual([...error.fields].sort(), [...fields].sort(), `the fields at fault: ${error.message}`);
    return true;
  };
}
