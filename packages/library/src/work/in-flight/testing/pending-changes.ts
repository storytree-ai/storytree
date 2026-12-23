import { connect, LIBRARY_SCHEMA } from "../../../project/index.js";
import { MemoryTransactions, SchemaRecords, type Transactions } from "../../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../../testing/pg.js";
import { WorkModel } from "../../../map/index.js";
import { WorkInFlight } from "../../index.js";

export interface Instance {
  readonly work: WorkModel;
  readonly flight: WorkInFlight;
  readonly records: SchemaRecords;
}

export interface Library extends Instance {
  readonly transactions: Transactions;
  another(): Promise<Instance>;
  cleanup(): Promise<void>;
}

export interface Backend {
  readonly label: string;
  open(): Promise<Library>;
}

export const memory: Backend = {
  label: "memory",
  async open() {
    const transactions = new MemoryTransactions();
    const instance = (): Instance => {
      const records = new SchemaRecords(transactions, LIBRARY_SCHEMA);
      const work = new WorkModel(records);
      return { work, flight: new WorkInFlight(records, work), records };
    };
    return { ...instance(), transactions, another: async () => instance(), cleanup: async () => {} };
  },
};

export const postgres: Backend = {
  label: "postgres",
  async open() {
    const name = uniqueProjectName();
    const connections: Awaited<ReturnType<typeof connect>>[] = [];
    const open = async () => {
      const storytree = await connect({ url: testServerUrl() });
      connections.push(storytree);
      return storytree.openProject(name);
    };
    const cleanup = async (): Promise<void> => {
      try {
        await Promise.all(connections.map((storytree) => storytree.close()));
      } finally {
        await dropTestDatabases([`storytree_${name}`]);
      }
    };
    try {
      const project = await open();
      const another = async (): Promise<Instance> => {
        const { work, flight, records } = await open();
        return { work, flight, records };
      };
      return { work: project.work, flight: project.flight, records: project.records, transactions: project.transactions, another, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  },
};

export const ARC = { title: "Launch v1", intent: "Ship sign-up", endState: "Visitors can sign up" };
export const WORK = { title: "Email form", objective: "Build the form", body: "Form, then its checks." };
