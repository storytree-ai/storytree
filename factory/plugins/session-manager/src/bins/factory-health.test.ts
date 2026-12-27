import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { setLibrary } from "@storytree/project-and-caller";
import { openActivityLog } from "@storytree/session-management";
import { removeTemp } from "@storytree/test-waits";

test("1.16 · the writer's command (bins/factory-health.ts) appends one manager-reported line with its state, why and what the run did to storytree's activity log in this machine's library, and prints what it recorded", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via pnpm test");
  const home = await mkdtemp(path.join(os.tmpdir(), "factory-health-"));
  t.after(() => removeTemp(home));
  const saved = { STORYTREE_HOME: process.env.STORYTREE_HOME, PGPASSWORD: process.env.PGPASSWORD };
  const argv = process.argv;
  const exitCode = process.exitCode;
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    process.argv = argv;
    process.exitCode = exitCode;
  });
  const address = new URL(url);
  process.env.STORYTREE_HOME = home;
  process.env.PGPASSWORD = decodeURIComponent(address.password);
  address.password = "";
  setLibrary(["postgres", address.href], home);
  const why = `nothing ready to work on ${randomBytes(6).toString("hex")}`;
  process.argv = [process.execPath, "factory-health.ts", "--state", "idle", "--why", why, "--did", "released one stale claim"];
  const said: string[] = [];
  const failed: string[] = [];
  t.mock.method(console, "log", (line: string) => void said.push(line));
  t.mock.method(console, "error", (line: string) => void failed.push(line));

  await import("./factory-health.js");

  assert.deepEqual(failed, []);
  assert.deepEqual(said, [`factory health recorded: idle, ${why}; released one stale claim`]);
  const server = await connect({ url });
  t.after(() => server.close());
  const log = await openActivityLog(server);
  const lines = (await log.lines("storytree", { kinds: ["manager-reported"] })).flatMap((line) => (line.kind === "manager-reported" && line.why === why ? [line] : []));
  assert.deepEqual(lines.map(({ session, harness, source, kind, state, why, did }) => ({ session, harness, source, kind, state, why, did })), [
    { session: "session-manager", harness: "session-manager", source: "tool", kind: "manager-reported", state: "idle", why, did: "released one stale claim" },
  ]);
});
