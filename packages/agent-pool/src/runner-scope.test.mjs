import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { removeTemp } from "@storytree/test-waits";

import { laneScope, OUT_OF_MEMORY, readHolders, runLane, SIGNALED } from "./runner.mjs";
import { laneMemoryMax } from "./pool-config.mjs";
import { command, force, lane } from "./testing/runner-lane.mjs";

const exec = promisify(execFile);
const capOwnSwap = () => "{ const fs = require('node:fs'); fs.writeFileSync('/sys/fs/cgroup' + /^0::(.*)$/m.exec(fs.readFileSync('/proc/self/cgroup', 'utf8'))[1] + '/memory.swap.max', '256M'); }";

test("1.27 · under systemd on Linux a lane's engine runs in a memory-limited scope of its own; elsewhere, or with no limit, as it is; the limit is the configured one, else the box's memory less every other lane's peak", async () => {
  const engine = ["claude", "-p", "brief"];
  assert.deepEqual(laneScope(engine, { unit: "storytree-lane-1.scope", memoryMax: "17179869184", env: { INVOCATION_ID: "x" }, platform: "linux" }),
    { unit: "storytree-lane-1.scope", command: ["systemd-run", "--user", "--scope", "--quiet", "--unit=storytree-lane-1.scope", "-p", "MemoryMax=17179869184", "-p", "OOMPolicy=stop", ...engine] });
  assert.deepEqual(laneScope(engine, { unit: "u", memoryMax: "1", env: {}, platform: "linux" }), { command: engine }, "not under systemd");
  assert.deepEqual(laneScope(engine, { unit: "u", memoryMax: "1", env: { INVOCATION_ID: "x" }, platform: "win32" }), { command: engine });
  assert.deepEqual(laneScope(engine, { unit: "u", env: { INVOCATION_ID: "x" }, platform: "linux" }), { command: engine }, "no limit");
  const GiB = 1024 ** 3, unpinned = { lanesDir: "/none", readText: async () => "" };
  assert.equal(await laneMemoryMax({ ...unpinned, laneMemory: "12G" }), "12G");
  assert.equal(await laneMemoryMax({ ...unpinned, box: { cores: 12, memoryBytes: 32 * GiB } }), String(17 * GiB), "a cap of 6: 32 GB less 5 lanes' 3 GB");
  assert.equal(await laneMemoryMax({ ...unpinned, sessions: 10, box: { cores: 12, memoryBytes: 16 * GiB } }), String(3 * GiB), "never less than one lane's peak");
});

test("1.27 · a lane whose engine runs out of its scope's memory is killed alone, recorded failed and ends OUT_OF_MEMORY, never as signalled or failing at once; one within its limit ends as usual", { skip: (process.platform !== "linux" || !process.env.INVOCATION_ID) && "platform:linux under systemd: the lane's scope is a systemd user scope" }, async (t) => {
  const options = await lane(t);
  options.env.INVOCATION_ID = process.env.INVOCATION_ID;
  await writeFile(join(options.home, ".storytree", "agent-pool.json"), JSON.stringify({ laneMemory: "64M" }));
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  options.storytree = async () => "";
  const recorded = [];
  options.failed = async (failure) => { recorded.push(failure); return [failure]; };

  options.commands.claude = command("console.log(require('node:fs').readFileSync('/proc/self/cgroup', 'utf8').trim()); require('node:fs').writeFileSync(process.env.LANES_DIR + '/report.md', 'done');");
  options.increment = undefined;
  assert.equal(await runLane(options), 0, "within its limit the engine ends as usual");
  assert.match(await readFile(options.log, "utf8"), /\/storytree-lane-[\w-]+\.scope$/m, "in a scope of its own");
  assert.equal(recorded.length, 0);

  options.increment = "increment_abc";
  const session = "8d2e3f40-0000-4000-8000-0000000000bb";
  const told = [];
  options.storytree = async (args) => (told.push(args), args[0] === "noticeboard"
    ? `1 claim now:\n  - increment increment_abc  Claude Code ${session} (gone, on claude/increment-abc-x), since 2026-10-06T00:00:00Z: build\n` : "");
  options.commands.claude = command(`${capOwnSwap()} process.title = 'oom-probe-1.27'; console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); const held = []; for (;;) held.push(Buffer.alloc(1e6, 1));`);
  const code = await runLane(options);
  assert.equal(code, OUT_OF_MEMORY);
  assert.ok(![SIGNALED, 75, 0].includes(OUT_OF_MEMORY));
  assert.equal(recorded.length, 1, "recorded failed, so the pool offers a runaway no more after its third");
  assert.equal(recorded[0].increment, "increment_abc");
  assert.match(recorded[0].why, /killed out of memory/);
  assert.deepEqual(recorded[0].logs, [options.log]);
  assert.ok(options.lines.some((line) => /lane killed out of memory .*exit 77, recorded failed$/.test(line)), options.lines.join("\n"));
  assert.deepEqual(told.filter((args) => args[1] === "release").map((args) => args.slice(0, 5)), [["workspace", "release", "increment_abc", "--holder", session]],
    "its dead session's claim is released (1.28)");
});

test("1.31 · a lane killed out of memory leaves residue naming its scope's largest processes at the kill, by pid, command line and memory (resident and swapped), the grower among them though the kill lands elsewhere", { skip: (process.platform !== "linux" || !process.env.INVOCATION_ID) && "platform:linux under systemd: the lane's scope is a systemd user scope" }, async (t) => {
  const options = await lane(t);
  options.env.INVOCATION_ID = process.env.INVOCATION_ID;
  await writeFile(join(options.home, ".storytree", "agent-pool.json"), JSON.stringify({ laneMemory: "160M" }));
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  options.failed = async (failure) => [failure];
  options.holdersEveryMs = 50;
  const edits = [];
  options.storytree = async (args) => {
    if (args[0] === "library" && args[1] === "read") return "The increment's body.";
    if (args[0] === "arc" && args[1] === "increment" && args[2] === "edit") edits.push(args[args.indexOf("--body") + 1]);
    return "";
  };
  const grower = "/* holder-grows-1.31 */ const held = []; for (let n = 0; n < 20; n++) held.push(Buffer.alloc(5e6, 1)); process.send('held'); setInterval(() => {}, 1000);";
  options.commands.claude = command(`${capOwnSwap()}
    process.title = 'oom-probe-1.31';
    const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grower)}], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    child.once('message', () => setTimeout(() => { const held = []; setInterval(() => held.push(Buffer.alloc(1e6, 1)), 5); }, 20 * ${options.holdersEveryMs}));`);
  assert.equal(await runLane(options), OUT_OF_MEMORY);
  const residue = edits.find((body) => /killed out of memory/.test(body));
  assert.ok(residue, `residue written: ${edits.join("\n---\n")}`);
  assert.ok(residue.startsWith("The increment's body.\n\nResidue (lane runner, 2026-10-06): "), residue);
  const named = /pid (\d+), (\d+) MB resident(?: and (\d+) MB swapped)?: [^;]*holder-grows-1\.31/.exec(residue);
  assert.ok(named, `the grower is named with its pid and memory: ${residue}`);
  assert.ok(Number(named[2]) + Number(named[3] ?? 0) >= 90, `its memory is what it held, resident or swapped out near the limit: ${named[0]}`);
});

test("1.31 · a scope's reading keeps its five largest processes by resident and swapped memory together, largest first, and is discarded once memory.events shows an out-of-memory kill", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "holders-"));
  t.after(() => removeTemp(root));
  const scope = join(root, "scope"), proc = join(root, "proc");
  await mkdir(scope);
  const sizes = { 1: [100, 0], 2: [50, 300], 3: [200, 0], 4: [10, 0], 5: [20, 5], 6: [30, 0] };
  for (const [pid, [rss, swap]] of Object.entries(sizes)) {
    await mkdir(join(proc, pid), { recursive: true });
    await writeFile(join(proc, pid, "status"), `Name:\tnode\nVmRSS:\t   ${rss} kB\nVmSwap:\t   ${swap} kB\n`);
    await writeFile(join(proc, pid, "cmdline"), `node\0grower-${pid}.mjs\0`);
  }
  await writeFile(join(scope, "cgroup.procs"), "1\n2\n3\n4\n5\n6\n7\n");
  await writeFile(join(scope, "memory.events"), "low 0\nhigh 0\nmax 3\noom 1\noom_kill 0\n");
  assert.deepEqual((await readHolders(scope, proc)).map(({ pid, command, rss, swap }) => [pid, command, rss / 1024, swap / 1024]),
    [[2, "node grower-2.mjs", 50, 300], [3, "node grower-3.mjs", 200, 0], [1, "node grower-1.mjs", 100, 0], [6, "node grower-6.mjs", 30, 0], [5, "node grower-5.mjs", 20, 5]]);

  await writeFile(join(scope, "memory.events"), "low 0\nhigh 0\nmax 3\noom 1\noom_kill 1\n");
  assert.equal(await readHolders(scope, proc), undefined, "a kill has already taken what held the memory");
});

test("1.32 · a lane started by hand through the repository's run-lane shim runs the runner beside it in the caller's folder, with the run arguments, no parent lane's mark, and storytree's TypeScript loader", { skip: process.platform !== "linux" && "platform:linux: the shim is a bash script for the box" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "run-lane-shim-"));
  t.after(() => removeTemp(root));
  const src = join(root, "src"), caller = join(root, "caller");
  await mkdir(src); await mkdir(caller);
  const here = dirname(fileURLToPath(import.meta.url));
  await copyFile(join(here, "run-lane.sh"), join(src, "run-lane.sh"));
  await symlink(join(here, "..", "node_modules"), join(src, "node_modules"), "dir");
  await writeFile(join(src, "runner.mjs"), `const { openActivityLog } = await import(${JSON.stringify(import.meta.resolve("@storytree/session-management"))});\n`
    + `console.log(JSON.stringify({ argv: process.argv.slice(2), mark: process.env.STORYTREE_LANE_RUN ?? null, loaded: typeof openActivityLog, cwd: process.cwd() }));\n`);
  const { NODE_OPTIONS: _options, ...env } = process.env;
  const { stdout } = await exec("bash", [join(src, "run-lane.sh"), "brief.md", "log", "err", "extra"], { cwd: caller, env: { ...env, STORYTREE_LANE_RUN: "parent-mark" } });
  const seen = JSON.parse(stdout.trim());
  assert.deepEqual({ ...seen, cwd: await realpath(seen.cwd) },
    { argv: ["run", "brief.md", "log", "err", "extra"], mark: null, loaded: "function", cwd: await realpath(caller) });
});
