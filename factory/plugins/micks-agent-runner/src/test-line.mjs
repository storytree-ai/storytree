import { homedir, hostname } from "node:os";
import { join } from "node:path";

import { isAlive, openLibraryLeases } from "./queue.mjs";

let typescript;
async function openLeases() {
  await (typescript ??= import("tsx/esm/api").then(({ register }) => register()));
  return openLibraryLeases();
}

export async function readHeavyQueue({ machine = hostname(), env = process.env, home = homedir(), leases = openLeases, timeoutMs = 10_000 } = {}) {
  let opened, over = false, timer;
  const close = () => opened?.close().catch(() => {});
  const read = async () => {
    opened = await leases();
    if (over) return close();
    const { queueOf } = await import("@storytree/leases");
    return queueOf(opened.db, `heavy-runs:${machine}:${env.STORYTREE_HOME || join(home, ".storytree", "0.3")}`);
  };
  const late = new Promise((_, failed) => { timer = setTimeout(() => failed(new Error(`no answer in ${timeoutMs / 1000} s`)), timeoutMs); });
  try { return await Promise.race([read(), late]); }
  finally {
    over = true;
    clearTimeout(timer);
    close();
  }
}

export async function readTestLine({ limit, alive = isAlive, ...where }) {
  try {
    const waiting = (await readHeavyQueue(where)).filter((one) => one.heldAt === undefined && alive(one.pid)).length;
    return { waiting, limit, holds: waiting >= limit };
  } catch (error) { return { unread: String(error.message).split("\n")[0] }; }
}

export const describeTestLine = ({ waiting, limit }) => `${waiting} whole test run${waiting === 1 ? "" : "s"} waiting, set length ${limit}`;

export async function heldNote(testLine) {
  const line = await testLine?.();
  return line?.holds ? `; no new lanes: ${describeTestLine(line)}` : "";
}

export function testLineGate(testLine, dated) {
  let lineKey = "short";
  return async () => {
    const line = await testLine();
    const key = line?.holds ? "held" : line?.unread === undefined ? "short" : "unread";
    if (key !== lineKey) {
      if (key === "held") dated(`holding back dispatch for the test line: ${describeTestLine(line)}`);
      else if (key === "unread") dated(`test line unread (${line.unread}): holding no lane back for it`);
      else if (lineKey === "held") dated(`test line short again: ${describeTestLine(line)}`);
      lineKey = key;
    }
    return key === "held";
  };
}
