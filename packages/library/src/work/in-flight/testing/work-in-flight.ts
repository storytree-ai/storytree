// Capability 10 · Arcs and increments
import assert from "node:assert/strict";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { connect, LIBRARY_SCHEMA } from "../../../project/index.js";
import { MemoryTransactions, SchemaRecords, type Transactions } from "../../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../../testing/pg.js";
import { HealthRecord } from "../../../health/index.js";
import { WorkModel } from "../../../plan/index.js";
import { WorkInFlight } from "../../index.js";

export interface Library {
  readonly work: WorkModel;
  readonly flight: WorkInFlight;
  readonly health: HealthRecord;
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
    const work = new WorkModel(records);
    const flight = new WorkInFlight(records);
    return { work, flight, health: new HealthRecord(records, work, flight), records, transactions, cleanup: async () => {} };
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
      return { work: project.work, flight: project.flight, health: project.health, records: project.records, transactions: project.transactions, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  },
};

export const BACKENDS: readonly Backend[] = [memory, postgres];

export const ARC = { title: "Launch v1", intent: "Ship sign-up", endState: "Visitors can sign up" };
export const WORK = { title: "Email form", objective: "Build the form", body: "Form, then its checks." };
export const TODAY = /^\d{4}-\d{2}-\d{2}$/;
export const BARE_ARC = { intent: "An intent", endState: "An end state" };
export const BARE_WORK = { objective: "Do it", body: "The steps." };
export const ASK = {
  title: "Which mailer?",
  stakes: "Sign-up cannot send its confirmation until this is chosen",
  statement: "Which mail service sends the confirmation?",
  context: "Two are in reach; neither is set up",
  options: "Mailgun (simplest API) or SES (cheapest)",
};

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

export async function laterThan(record: { readonly createdAt: string }): Promise<void> {
  await waitUntil(() => Date.now() > Date.parse(record.createdAt), 5_000, `the clock to pass ${record.createdAt}`);
}

export async function createInOrder<R extends { readonly id: string; readonly createdAt: string }>(count: number, create: (n: number) => Promise<R>): Promise<R[]> {
  const created: R[] = [];
  while (created.length < count || created.every((record, n) => n === 0 || created[n - 1]!.id < record.id)) {
    const record = await create(created.length);
    created.push(record);
    await laterThan(record);
  }
  return created;
}

export function readAt(stamp: unknown, from: string): string {
  assert.match(String(stamp), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, `stamped with the instant of the write, not only its day: ${String(stamp)}`);
  assert.ok(String(stamp) >= from && String(stamp) <= new Date().toISOString(), `${String(stamp)} is the instant of the write, at or after ${from}`);
  return String(stamp);
}
