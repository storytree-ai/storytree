import { test } from "node:test";

import { HISTORY } from "./behaviour-suite-history.js";
import { REVERTS } from "./behaviour-suite-reverts.js";
import { WRITES } from "./behaviour-suite-writes.js";
import type { Transactions } from "./types.js";

export interface StoreUnderTest {
  readonly store: Transactions;
  cleanup(): Promise<void>;
}

const ORDER = ["2.1", "2.2", "2.3", "2.4", "2.5", "2.6", "2.7", "2.8", "2.12", "2.13", "2.9", "2.14", "2.15", "2.16", "2.17", "2.18", "2.19", "2.20", "2.23", "2.24", "2.25", "2.30", "2.31", "2.33", "2.34"];
const CONTRACTS = new Map([...WRITES, ...HISTORY, ...REVERTS].map((entry) => [entry[0], entry]));

export function transactionsBehaviourSuite(label: string, makeStore: () => Promise<StoreUnderTest>): void {
  for (const number of ORDER) {
    const [, title, body] = CONTRACTS.get(number)!;
    test(`${number} [${label}] ${title}`, async () => {
      const { store, cleanup } = await makeStore();
      try {
        await body(store);
      } finally {
        await cleanup();
      }
    });
  }
}
