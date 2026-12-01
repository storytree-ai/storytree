// Capability 3 · Record rules
import assert from "node:assert/strict";
import { test } from "node:test";

import { connect, LIBRARY_SCHEMA } from "../../../project/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../../testing/pg.js";
import { MemoryTransactions, type Transactions } from "../../store/index.js";
import { SchemaError, SchemaRecords, UnknownTypeError, type FieldsOf } from "../index.js";

export interface Library {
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
    return { records: new SchemaRecords(transactions, LIBRARY_SCHEMA), transactions, cleanup: async () => {} };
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
      return { records: project.records, transactions: project.transactions, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  },
};

export const BACKENDS: readonly Backend[] = [memory, postgres];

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

export type TableType = "arc" | "story" | "capability" | "contract" | "health" | "decision" | "definition";

export const MINIMAL: { readonly [T in TableType]: FieldsOf<T> } = {
  arc: { title: "Launch v1", intent: "Ship sign-up", endState: "Visitors can sign up" },
  story: { title: "Visitor can sign up" },
  capability: { title: "Email form", story: "story-1", proposed: true },
  contract: { title: "Rejects a bad email", capability: "capability-1" },
  health: { node: "contract-1", column: "reported", state: "not-checked" },
  decision: { title: "Use Mailgun", text: "Its API is the simplest", status: "accepted" },
  definition: { term: "arc", meaning: "An initiative that grows stories" },
};

export function untyped(value: unknown): never {
  return value as never;
}

export function schemaError(type: string, fields: readonly string[], message?: string): (error: unknown) => true {
  return (error) => {
    assert.ok(error instanceof SchemaError, `expected a SchemaError, got: ${String(error)}`);
    assert.equal(error.type, type, `the error carries the record's type: ${error.message}`);
    assert.deepEqual([...error.fields].sort(), [...fields].sort(), `the fields at fault: ${error.message}`);
    assert.ok(error.message.startsWith(`${type}: `), `the message starts with the type: ${error.message}`);
    for (const field of fields) {
      assert.ok(error.message.includes(JSON.stringify(field)), `the message names ${field}: ${error.message}`);
    }
    if (message !== undefined) assert.equal(error.message, message);
    return true;
  };
}

export function unknownType(type: string, id?: string): (error: unknown) => true {
  return (error) => {
    assert.ok(error instanceof UnknownTypeError, `expected an UnknownTypeError, got: ${String(error)}`);
    assert.equal(error.type, type);
    assert.equal(error.id, id);
    assert.ok(error.message.includes(JSON.stringify(type)), `the message names the type: ${error.message}`);
    if (id !== undefined) {
      assert.ok(error.message.includes(JSON.stringify(id)), `the message names the record: ${error.message}`);
    }
    return true;
  };
}
