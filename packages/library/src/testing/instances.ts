import { WorkModel } from "../map/index.js";
import { connect, LIBRARY_SCHEMA } from "../project/index.js";
import { MemoryTransactions, SchemaRecords, type Transactions } from "../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "./pg.js";

export interface Instance {
  readonly work: WorkModel;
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
      return { work: new WorkModel(records), records };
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
        const { work, records } = await open();
        return { work, records };
      };
      return { work: project.work, records: project.records, transactions: project.transactions, another, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  },
};
