import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp, waitUntil } from "@storytree/test-waits";

const own = (file) => fileURLToPath(new URL(file, import.meta.url));
const LOOP = own("../windows/laptop-pool.ps1");
const REGISTER = own("../windows/register-laptop-pool.ps1");
const LAUNCH = own("./launch.mjs");
const skip = process.platform !== "win32" && "platform:win32: the laptop's scripts run only in Windows PowerShell";

function temp(t) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "laptop-pool-")));
  t.after(() => removeTemp(dir));
  return dir;
}

function fakeNode(dir, { say = "", code = 0 } = {}) {
  const file = join(dir, "node.cmd");
  writeFileSync(file, [
    "@echo off",
    `echo %*>>"${join(dir, "args.txt")}"`,
    `cd>>"${join(dir, "cwd.txt")}"`,
    `echo %AGENT_POOL_CONFIG%>>"${join(dir, "env.txt")}"`,
    ...(say ? [`echo ${say}`] : []),
    `exit /b ${code}`,
    "",
  ].join("\r\n"));
  return file;
}

const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const powershell = (args) => ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ...args];

function runLoop(t, { checkout, config, node }) {
  const child = spawn("powershell.exe", powershell([LOOP, "-Checkout", checkout, "-Config", config, "-Node", node]), { stdio: "ignore", windowsHide: true });
  t.after(() => { try { child.kill(); } catch {} });
  return child;
}

test("10.1 · Mick's laptop dispatcher loop runs micks-agent-runner's own launch.mjs pool in the storytree checkout, and pauses on pool-stop", { skip, timeout: 120_000 }, async (t) => {
  const home = temp(t);
  const checkout = join(home, "storytree");
  mkdirSync(checkout);

  const running = join(home, "running");
  mkdirSync(running);
  const config = join(running, "agent-pool.json");
  writeFileSync(config, JSON.stringify({ lanes: running }));
  const node = fakeNode(running);
  runLoop(t, { checkout, config, node });
  const log = join(running, "pool-loop.log");
  await waitUntil(() => /dispatcher exited 0/.test(read(log)), 60_000, "the loop's first dispatcher run to end");
  const args = read(join(running, "args.txt")).trim().split(/\r?\n/)[0];
  assert.equal(args, `--import tsx ${LAUNCH} pool`);
  assert.ok(!args.includes(join("packages", "agent-pool")), "never storytree's own launch.mjs");
  assert.equal(read(join(running, "cwd.txt")).trim().split(/\r?\n/)[0], checkout);
  assert.equal(read(join(running, "env.txt")).trim().split(/\r?\n/)[0], config);
  assert.match(read(log), /dispatcher loop started in /);

  const restarting = join(home, "restarting");
  mkdirSync(restarting);
  const restartingConfig = join(restarting, "agent-pool.json");
  writeFileSync(restartingConfig, JSON.stringify({ lanes: restarting }));
  runLoop(t, { checkout, config: restartingConfig, node: fakeNode(restarting, { code: 3 }) });
  await waitUntil(() => (read(join(restarting, "pool-loop.log")).match(/dispatcher exited 3/g) ?? []).length >= 3, 30_000, "three runs in a row on exit 3");

  const paused = join(home, "paused");
  mkdirSync(paused);
  writeFileSync(join(paused, "pool-stop"), "");
  const pausedConfig = join(paused, "agent-pool.json");
  writeFileSync(pausedConfig, JSON.stringify({ lanes: paused }));
  runLoop(t, { checkout, config: pausedConfig, node: fakeNode(paused) });
  await waitUntil(() => /paused by pool-stop/.test(read(join(paused, "pool-loop.log"))), 60_000, "the paused loop to say so");
  assert.equal(read(join(paused, "args.txt")), "");
});

function register(args) {
  return new Promise((done) => {
    execFile("powershell.exe", powershell([REGISTER, ...args]), { windowsHide: true }, (error, stdout, stderr) => done({ code: error ? error.code ?? 1 : 0, out: `${stdout}${stderr}` }));
  });
}

test("10.2 · Registering Mick's laptop dispatcher names micks-agent-runner's loop and refuses a checkout it cannot run from", { skip, timeout: 120_000 }, async (t) => {
  const home = temp(t);
  const checkout = join(home, "storytree");
  mkdirSync(checkout);
  const lanes = join(home, "lanes");
  const config = join(home, "agent-pool.json");
  const task = `micks-agent-runner test ${process.pid}`;
  const common = ["-Checkout", checkout, "-Lanes", lanes, "-Config", config, "-TaskName", task, "-DryRun"];

  const bare = await register([...common, "-Node", fakeNode(home)]);
  assert.notEqual(bare.code, 0);
  assert.match(bare.out, /has no install/);
  assert.equal(read(join(home, "args.txt")), "");

  mkdirSync(join(checkout, "node_modules"));
  const refusing = join(home, "refusing");
  mkdirSync(refusing);
  const refused = await register([...common, "-Node", fakeNode(refusing, { say: "the library refuses", code: 1 })]);
  assert.notEqual(refused.code, 0);
  assert.match(refused.out, /the library refuses/);
  assert.equal(read(join(refusing, "args.txt")).trim(), `--import tsx ${LAUNCH} probe ${checkout}`);
  assert.equal(read(join(refusing, "cwd.txt")).trim(), checkout);

  const answering = join(home, "answering");
  mkdirSync(answering);
  const node = fakeNode(answering, { say: "library and GitHub answer" });
  const dry = await register([...common, "-Node", node]);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /library and GitHub answer/);
  assert.ok(dry.out.includes(`would register the task '${task}'`), dry.out);
  assert.ok(dry.out.includes(`-File "${LOOP}" -Checkout "${checkout}" -Config "${config}" -Node "${node}"`), dry.out);
  assert.ok(dry.out.includes(`would write ${config}`), dry.out);
  assert.ok(!existsSync(config) && !existsSync(lanes), "a dry run writes nothing");

  const other = JSON.stringify({ machine: "mint", checkout: "C:\\elsewhere", sessions: 1 });
  writeFileSync(config, other);
  const repointed = await register([...common, "-Node", node]);
  assert.equal(repointed.code, 0, repointed.out);
  const written = JSON.parse(repointed.out.slice(repointed.out.indexOf(`would write ${config} :`) + `would write ${config} :`.length, repointed.out.indexOf("}") + 1));
  assert.deepEqual(written, { machine: "mint", checkout, sessions: 1 });
  assert.equal(readFileSync(config, "utf8"), other, "a dry run leaves it as it was");
  writeFileSync(config, JSON.stringify({ checkout }));
  const kept = await register([...common, "-Node", node]);
  assert.equal(kept.code, 0, kept.out);
  assert.ok(kept.out.includes(`keeping the pool configuration already at ${config}`), kept.out);
  rmSync(join(checkout, "node_modules"), { recursive: true });
});
