import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { ensureCluster, pgCtl } from "@storytree/local-postgres";
import { removeTemp } from "@storytree/test-waits";
import pg from "pg";

const home = mkdtempSync(path.join(tmpdir(), "storytree dev database "));
const dataDir = path.join(home, "pgdata");
const ownerFile = `${dataDir}.owner.json`;
const serverCtl = (...args: string[]) => pgCtl(dataDir, args, { timeoutMs: 15_000 });
before(() => ensureCluster(dataDir), { timeout: 180_000 });
after(() => removeTemp(home, 2_000));

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test(`20.3 a dev home's database answers queries and releases its server on ${signal}`, { timeout: 60_000 }, async (t) => {
    const bootstrap = `
      process.argv[2] = ${JSON.stringify(home)};
      await import(${JSON.stringify(new URL("./dev-database.ts", import.meta.url).href)});
      // Windows kill() terminates unconditionally. Deliver the event to the real handler there;
      // Unix exercises native signal delivery. This does not prove Windows OS signal delivery.
      if (process.platform === "win32") process.on("message", signal => process.emit(signal));
      process.send("ready");
    `;
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), "--input-type=module", "--eval", bootstrap], {
      stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true,
    });
    let stderr = "";
    child.stderr!.on("data", (chunk) => { stderr += chunk; });
    const exited = once(child, "exit");
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
      if (await serverCtl("status") === 0) {
        assert.equal(await serverCtl("-m", "immediate", "-w", "stop"), 0, `see ${dataDir}.tools.log`);
      }
    });
    const ready = await Promise.race([
      once(child, "message", { signal: t.signal }),
      exited.then(() => { throw new Error(`database exited before readiness: ${stderr}`); }),
    ]);
    assert.deepEqual(ready, ["ready", undefined]);
    const owner = JSON.parse(readFileSync(ownerFile, "utf8")) as { pid: number; port: number };
    assert.equal(owner.pid, child.pid);
    const handoff = JSON.parse(readFileSync(path.join(`${dataDir}.auth`, "connection.json"), "utf8")) as { user: string; password: string };
    const client = new pg.Client({ host: "127.0.0.1", port: owner.port, user: handoff.user, password: handoff.password, database: "postgres", connectionTimeoutMillis: 30_000 });
    try {
      await client.connect();
      assert.deepEqual((await client.query("SELECT 1 AS ready")).rows, [{ ready: 1 }]);
    } finally {
      await client.end();
    }
    if (process.platform === "win32") child.send(signal);
    else child.kill(signal);
    assert.deepEqual(await exited, [0, null], stderr);
    assert.equal(existsSync(ownerFile), false, "the entry released its database ownership");
    assert.equal(await serverCtl("status"), 3, "Postgres is stopped, not orphaned after its parent exits");
  });
}
