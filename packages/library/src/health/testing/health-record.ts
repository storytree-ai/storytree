// Capability 5 · Health record
import assert from "node:assert/strict";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { connect, LIBRARY_SCHEMA } from "../../project/index.js";
import { MemoryTransactions, MissingReferenceError, SchemaError, SchemaRecords, type RecordEnvelope, type RecordType, type SchemaRecord, type Transactions } from "../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { WorkModel, type ProjectTree } from "../../plan/index.js";
import { WorkInFlight } from "../../work/index.js";
import { capabilityStatus, capabilityWhy, HealthRecord, type AnnotatedTree, type HealthEntry, type NodeHealth } from "../index.js";

export interface Library {
  readonly health: HealthRecord;
  readonly work: WorkModel;
  readonly flight: WorkInFlight;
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
    return { health: new HealthRecord(records, work, flight), work, flight, records, transactions, cleanup: async () => {} };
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
      const { health, work, flight, records, transactions } = project;
      return { health, work, flight, records, transactions, cleanup };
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

export const UNCHECKED: NodeHealth = { reported: { state: "not-checked" }, verified: { state: "not-checked" } };

export const NO_CONTRACT = "contract_000000000000";

export const UNSTORABLE = ["contract_\u0000", "contract_\uD83C"];

export function onlyHealth(records: SchemaRecords): SchemaRecords {
  const refused = (): Promise<never> => Promise.reject(Object.assign(new Error('new row violates row-level security policy for table "record_event"'), { code: "42501" }));
  return new Proxy(records, {
    get(target, key) {
      if (key === "create") return (type: RecordType, ...rest: unknown[]) => (type === "health" ? (target.create as (...args: unknown[]) => unknown)(type, ...rest) : refused());
      if (key === "edit") return refused;
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export async function later(): Promise<void> {
  const now = Date.now();
  await waitUntil(() => Date.now() > now, 5_000, "the clock to move on");
}

export const OBSERVED = { by: "observability-as-proof", reason: "Only the laptop and the Mint box doing real work show it.", freshness: "2d", watcher: "the Mint box's activity watcher" } as const;

export async function smallPlan(work: WorkModel): Promise<{
  story: SchemaRecord<"story">;
  capability: SchemaRecord<"capability">;
  contract: SchemaRecord<"contract">;
  sibling: SchemaRecord<"contract">;
}> {
  const story = await work.addStory({ title: "Visitor can sign up" });
  const capability = await work.addCapability({ title: "Email form", story: story.id });
  const contract = await work.addContract({ title: "Rejects a bad email", capability: capability.id });
  const sibling = await work.addContract({ title: "Accepts a plus address", capability: capability.id });
  return { story, capability, contract, sibling };
}

export const STATE_OF: Readonly<Record<string, string>> = { P: "passing", F: "failing", "-": "not-checked" };

export function withHealth(tree: ProjectTree, healthOf: (id: string) => NodeHealth): AnnotatedTree {
  return {
    stories: tree.stories.map(({ edges, ...story }) => ({
      ...story,
      ...(edges === undefined ? {} : { edges: edges.map((edge) => ({ ...edge, contracts: edge.contracts.map((contract) => ({ ...contract, health: healthOf(contract.id) })) })) }),
      health: healthOf(story.id),
      capabilities: story.capabilities.map((capability) => {
        const why = capabilityWhy(capability.proposed, capability.contracts.map((contract) => ({ id: contract.id, verified: healthOf(contract.id).verified })));
        return {
          ...capability,
          health: healthOf(capability.id),
          contracts: capability.contracts.map((contract) => ({ ...contract, health: healthOf(contract.id) })),
          status: capabilityStatus(capability.proposed, capability.contracts.map((contract) => healthOf(contract.id).verified.state)),
          ...(why === undefined ? {} : { why }),
        };
      }),
    })),
    arcs: tree.arcs,
  };
}

export function healthInTree(tree: AnnotatedTree): Map<string, NodeHealth> {
  const found = new Map<string, NodeHealth>();
  for (const story of tree.stories) {
    found.set(story.id, story.health);
    for (const capability of story.capabilities) {
      found.set(capability.id, capability.health);
      for (const contract of capability.contracts) found.set(contract.id, contract.health);
    }
  }
  return found;
}

export function countNodes(tree: ProjectTree): number {
  return tree.stories.reduce(
    (count, story) => count + 1 + story.capabilities.reduce((sum, capability) => sum + 1 + capability.contracts.length, 0),
    0,
  );
}

export async function healthRecordsOf(transactions: Transactions, nodeId: string): Promise<RecordEnvelope[]> {
  return (await transactions.list("health")).filter((record) => record.fields.node === nodeId);
}

export function columnOf(entry: HealthEntry): Record<string, unknown> {
  const { column: _column, ...rest } = entry;
  return rest;
}

export function healthFields(nodeId: string, entry: HealthEntry): Record<string, unknown> {
  const { at: _at, ...rest } = entry;
  return { node: nodeId, ...rest };
}

export function byColumn(a: Record<string, unknown>, b: Record<string, unknown>): number {
  return String(a.column).localeCompare(String(b.column));
}

export function byWriter(a: HealthEntry, b: HealthEntry): number {
  return String(a.by).localeCompare(String(b.by));
}

export function assertTimestamp(value: unknown, from: number, to: number): void {
  assert.equal(typeof value, "string", "a timestamp is a string");
  assert.equal(new Date(value as string).toISOString(), value, `${String(value)} is an ISO 8601 timestamp`);
  const time = Date.parse(value as string);
  assert.ok(time >= from && time <= to, `${String(value)} is between ${new Date(from).toISOString()} and ${new Date(to).toISOString()}`);
}

export async function warmUp(transactions: Transactions): Promise<void> {
  await Promise.all(Array.from({ length: 8 }, () => transactions.get("warm-up")));
}

export function at<T>(items: readonly T[], index: number): T {
  return items[index] ?? assert.fail(`there is no item ${index}`);
}

export function untyped(value: unknown): never {
  return value as never;
}

export function missingNode(id: string, found?: RecordType): (error: unknown) => true {
  return (error) => {
    assert.ok(error instanceof MissingReferenceError, `expected a MissingReferenceError, got: ${String(error)}`);
    assert.deepEqual(
      { field: error.field, id: error.id, expected: error.expected, found: error.found },
      { field: "node", id, expected: "contract", found },
      error.message,
    );
    for (const part of [JSON.stringify("node"), JSON.stringify(id), ...(found === undefined ? [] : [found])]) {
      assert.ok(error.message.includes(part), `the message names ${part}: ${error.message}`);
    }
    if (found === "story" || found === "capability") {
      assert.match(error.message, new RegExp(`${found}'s health is rolled up from its contracts`), error.message);
    } else {
      assert.doesNotMatch(error.message, /rolled up/, error.message);
    }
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
