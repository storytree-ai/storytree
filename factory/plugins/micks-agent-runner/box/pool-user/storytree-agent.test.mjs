import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test } from "node:test";

import { POOL_USER, launcherFixture } from "./fixtures/pool-user-system.mjs";

const skip = process.platform !== "linux" && "platform:linux: box/pool-user/storytree-agent is the Mint box's runuser launcher";

async function calls(box) {
  const file = join(box.root, "calls.jsonl");
  return existsSync(file) ? (await readFile(file, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
}

test("40.6 · the simple command starts Claude as storytree-agents with that user's home, runtime and storytree checkout even when its caller is root", { skip }, async (t) => {
  const box = await launcherFixture(t);
  const done = box.run(["--session-id", "synthetic-session-40", "--", "synthetic prompt"], { uid: 0 });
  assert.equal(done.status, 0, `${done.stderr}\n${done.stdout}`);
  assert.equal(existsSync(box.report), true, `the stand-in Claude ran: ${done.stderr}`);
  const report = JSON.parse(await readFile(box.report, "utf8"));
  assert.deepEqual(report.args, ["--session-id", "synthetic-session-40", "--", "synthetic prompt"]);
  assert.equal(report.callerUid, 0, "this drill starts with a root caller");
  assert.equal(report.uid, 42001, "Claude's effective uid is the pool user's, never root's");
  assert.equal(report.user, POOL_USER);
  assert.equal(report.home, box.poolHome);
  assert.equal(report.runtime, "/run/user/42001");
  assert.equal(report.cwd, box.checkout);
  assert.ok(report.path, "the engine receives a PATH");
  assert.equal(report.path.includes(join(box.root, "owner")), false, "the owner's home is not put on PATH");
  const recorded = await calls(box);
  const runuser = recorded.find((call) => basename(call.words[0]) === "runuser");
  assert.ok(runuser, `runuser drops the caller's identity: ${JSON.stringify(recorded)}`);
  assert.ok(runuser.words.includes("-u") && runuser.words.includes(POOL_USER), `runuser names the pool user: ${runuser.words.join(" ")}`);
  assert.equal(runuser.words.includes("root"), false, "root is never the engine identity");
  const claude = recorded.find((call) => basename(call.words[0]) === "claude");
  assert.equal(claude?.words[0], box.engine, "the fixed runtime Claude runs, not the caller's PATH stand-in");
  assert.equal(claude?.runAs, POOL_USER, "the engine runs after the identity drop");
});

test("40.6 · the owner launcher starts no dispatcher, watcher, pool service or root shell, and returns Claude's own exit status", { skip }, async (t) => {
  const box = await launcherFixture(t);
  const done = box.run([], { uid: 42000, env: { STORYTREE_TEST_CLAUDE_EXIT: "23" } });
  assert.equal(done.status, 23, `Claude's exit reaches Mick: ${done.stderr}`);
  const recorded = await calls(box);
  const text = recorded.map((call) => call.words.join(" ")).join("\n");
  assert.equal(/run-lane\.sh|launch\.mjs|dispatcher|watcher|systemctl|service-host/.test(text), false, `no pool machinery starts: ${text}`);
  const runuser = recorded.find((call) => basename(call.words[0]) === "runuser");
  assert.ok(runuser, `the launcher uses runuser: ${text}`);
  for (const call of recorded.filter((entry) => entry.runAs === "root")) assert.equal(basename(call.words[0]), "runuser", `no root shell or pool machinery runs before the identity drop: ${call.words.join(" ")}`);
  const claude = recorded.find((call) => basename(call.words[0]) === "claude");
  assert.equal(claude?.words[0], box.engine, "exit propagation comes from the fixed runtime Claude");
  assert.equal(claude?.runAs, POOL_USER, "the failing engine is still the pool user's, not root's");
});
