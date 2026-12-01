// Capability 6 · Notes
import { connect, LIBRARY_SCHEMA } from "../../../project/index.js";
import { MemoryTransactions, SchemaRecords, type Transactions } from "../../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../../testing/pg.js";
import { Knowledge } from "../../index.js";

export interface Library {
  readonly knowledge: Knowledge;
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
    return { knowledge: new Knowledge(new SchemaRecords(transactions, LIBRARY_SCHEMA)), transactions, cleanup: async () => {} };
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
      return { knowledge: project.knowledge, transactions: project.transactions, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  },
};

export const BACKENDS: readonly Backend[] = [memory, postgres];
