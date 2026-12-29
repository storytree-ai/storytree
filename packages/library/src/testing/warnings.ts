import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { withTestClient } from "./pg.js";

export async function warningsDuring(work: () => Promise<unknown>): Promise<string[]> {
  const heard: string[] = [];
  const hear = (warning: Error): void => void heard.push(`${warning.name}: ${warning.message}`);
  process.on("warning", hear);
  try {
    await work();
    await setImmediate();
  } finally {
    process.off("warning", hear);
  }
  return heard;
}

export async function assertPgWarningStillAudible(): Promise<void> {
  const heard = await warningsDuring(() => withTestClient((client) => Promise.all([1, 2, 3].map(() => client.query("SELECT 1")))));
  assert.match(heard.join("\n"), /already executing a query/,
    "pg warns once a process, so something before this assertion spent the warning and the silence above proves nothing");
}
