import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { PLUGIN, sandbox } from "./fixtures/pool-user-system.mjs";

const skip = process.platform !== "linux" && "platform:linux: box/pool-user/study-role.mjs prepares the Mint box's pool sign-in";

test("40.3 · the study wrapper CLI reports a rejected preparation on stderr and exits nonzero", { skip }, async (t) => {
  const box = await sandbox(t);
  const home = join(box.root, "cli-study-home");
  await mkdir(home, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.NODE_OPTIONS;
  const done = spawnSync(process.execPath, [join(PLUGIN, "box", "pool-user", "study-role.mjs")], { env, encoding: "utf8", timeout: 30_000 });
  assert.equal(done.status, 1, `the rejected CLI run exits 1: ${done.stderr}\n${done.stdout}`);
  assert.equal(done.stdout, "", "the rejected CLI run writes no success output");
  assert.match(done.stderr, /ENOENT: no such file or directory/);
  assert.ok(done.stderr.includes(join(home, ".storytree", "library-host", "postgres-password")), `the CLI names the unreadable prerequisite: ${done.stderr}`);
});
