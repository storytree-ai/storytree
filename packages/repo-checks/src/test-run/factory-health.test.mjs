import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp, waitUntil } from "@storytree/test-waits";

const script = fileURLToPath(new URL("../../box/factory-health.sh", import.meta.url));
const service = fileURLToPath(new URL("../../box/factory-health.service", import.meta.url));
const runnerPlugin = fileURLToPath(new URL("../../../../factory/plugins/micks-agent-runner", import.meta.url));

const pluginIn = (checkout) => {
  mkdirSync(path.join(checkout, "factory", "plugins"), { recursive: true });
  symlinkSync(runnerPlugin, path.join(checkout, "factory", "plugins", "micks-agent-runner"), "junction");
};

const ownSettings = () => {
  const env = { ...process.env };
  delete env.AGENT_POOL_CONFIG;
  delete env.LANES_DIR;
  return env;
};

test("7.18 · the factory-health tick tells the verdict turns from the box's approved storytree checkout, never its own runner; with none there it says so and the tick goes on", { skip: process.platform === "win32" ? "platform:linux: the tick is the Mint box's bash" : false }, async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "factory-health-tick-")));
  t.after(() => removeTemp(root));
  const runner = path.join(root, "runner");
  const tick = path.join(runner, "packages", "repo-checks", "box", "factory-health.sh");
  mkdirSync(path.dirname(tick), { recursive: true });
  copyFileSync(script, tick);
  pluginIn(runner);
  const checkout = path.join(root, "storytree");
  mkdirSync(checkout);
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  const calls = path.join(root, "calls.log");
  writeFileSync(path.join(bin, "pnpm"), `#!/usr/bin/env bash\necho "$PWD: $*" >> "${calls}"\n`);
  chmodSync(path.join(bin, "pnpm"), 0o755);
  const run = (tellFrom) => {
    writeFileSync(calls, "");
    const out = execFileSync("bash", [tick], {
      encoding: "utf8",
      env: { ...ownSettings(), HOME: root, PATH: `${bin}:${process.env.PATH}`, STORYTREE_FACTORY: path.join(root, "no-factory"), STORYTREE_FACTORY_HEALTH_LAST: path.join(root, "last"), STORYTREE_TELL_FROM: tellFrom, STORYTREE_LIBRARY_BACKUPS: path.join(root, "library-backups"), STORYTREE_ACTIVITY_PRUNE_LAST: path.join(root, "activity-prune.last"), STORYTREE_ACTIVITY_PRUNE_LOG: path.join(root, "activity-prune.log") },
    });
    return { out, tells: readFileSync(calls, "utf8").split("\n").filter((line) => line.endsWith("storytree health tell")) };
  };

  const told = run(checkout);
  assert.deepEqual(told.tells, [`${checkout}: -s storytree health tell`]);
  assert.match(told.out, /no factory clone/);

  const none = run(path.join(root, "missing"));
  assert.deepEqual(none.tells, []);
  assert.match(none.out, /no storytree checkout at .*missing/);
  assert.match(none.out, /no factory clone/);
});

test("7.22 · the factory-health tick runs the transcript retention pass from the box's approved storytree checkout, never its own runner; a pass that fails, or no checkout there, is said in the log and the tick goes on", { skip: process.platform === "win32" ? "platform:linux: the tick is the Mint box's bash" : false }, async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "factory-health-prune-")));
  t.after(() => removeTemp(root));
  const runner = path.join(root, "runner");
  const tick = path.join(runner, "packages", "repo-checks", "box", "factory-health.sh");
  mkdirSync(path.dirname(tick), { recursive: true });
  copyFileSync(script, tick);
  pluginIn(runner);
  const checkout = path.join(root, "storytree");
  mkdirSync(checkout);
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  const calls = path.join(root, "calls.log");
  writeFileSync(path.join(bin, "pnpm"), `#!/usr/bin/env bash\necho "$PWD: $*" >> "${calls}"\n[ "$*" != "-s storytree session prune-transcripts" ] || [ -z "$PRUNE_FAILS" ] || exit 1\n`);
  chmodSync(path.join(bin, "pnpm"), 0o755);
  const run = (tellFrom, extra = {}) => {
    writeFileSync(calls, "");
    const out = execFileSync("bash", [tick], {
      encoding: "utf8",
      env: { ...ownSettings(), HOME: root, PATH: `${bin}:${process.env.PATH}`, STORYTREE_FACTORY: path.join(root, "no-factory"), STORYTREE_FACTORY_HEALTH_LAST: path.join(root, "last"), STORYTREE_TELL_FROM: tellFrom, STORYTREE_LIBRARY_BACKUPS: path.join(root, "library-backups"), STORYTREE_ACTIVITY_PRUNE_LAST: path.join(root, "activity-prune.last"), STORYTREE_ACTIVITY_PRUNE_LOG: path.join(root, "activity-prune.log"), ...extra },
    });
    return { out, prunes: readFileSync(calls, "utf8").split("\n").filter((line) => line.endsWith("storytree session prune-transcripts")) };
  };

  const pruned = run(checkout);
  assert.deepEqual(pruned.prunes, [`${checkout}: -s storytree session prune-transcripts`]);
  assert.match(pruned.out, /no factory clone/);

  const failed = run(checkout, { PRUNE_FAILS: "1" });
  assert.deepEqual(failed.prunes, [`${checkout}: -s storytree session prune-transcripts`]);
  assert.match(failed.out, /(retention pass|prune-transcripts)[^\n]*fail/i);
  assert.match(failed.out, /no factory clone/);

  const none = run(path.join(root, "missing"));
  assert.deepEqual(none.prunes, []);
  assert.match(none.out, /no storytree checkout at .*missing/);
  assert.match(none.out, /no factory clone/);
});

test("7.23 · the factory-health tick runs the activity log's prune from the box's approved storytree checkout at most weekly, only after a verified backup holding the activity log was uploaded within a day, logging each tally dated and naming that backup; with no such backup it says the prune waits, a failed prune is said and leaves no last file, and the tick goes on", { skip: process.platform === "win32" ? "platform:linux: the tick is the Mint box's bash" : false }, async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "factory-health-activity-prune-")));
  t.after(() => removeTemp(root));
  const runner = path.join(root, "runner");
  const tick = path.join(runner, "packages", "repo-checks", "box", "factory-health.sh");
  mkdirSync(path.dirname(tick), { recursive: true });
  copyFileSync(script, tick);
  pluginIn(runner);
  const checkout = path.join(root, "storytree");
  mkdirSync(checkout);
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  const calls = path.join(root, "calls.log");
  const apply = "-s storytree activity prune --apply --project storytree";
  writeFileSync(path.join(bin, "pnpm"), `#!/usr/bin/env bash\necho "$PWD: $*" >> "${calls}"\nif [ "$*" = "${apply}" ]; then echo "pruned 42 activity rows older than 180 days"; [ -z "$ACTIVITY_PRUNE_FAILS" ] || exit 1; fi\n`);
  chmodSync(path.join(bin, "pnpm"), 0o755);

  const backups = path.join(root, "backups");
  const backup = (name, { databases = ["storytree", "storytree-activity"], uploadedAt = new Date(Date.now() - 3600 * 1000) } = {}) => {
    const dir = path.join(backups, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ format: 1, at: uploadedAt.toISOString(), databases: databases.map((db) => ({ name: db })) }));
    if (uploadedAt) writeFileSync(path.join(dir, "uploaded.json"), JSON.stringify({ prefix: `gs://bucket/backups/${name}`, at: uploadedAt.toISOString() }));
  };
  const log = path.join(root, "activity-prune.log");
  const run = (last, extra = {}) => {
    writeFileSync(calls, "");
    const out = execFileSync("bash", [tick], {
      encoding: "utf8",
      env: { ...ownSettings(), HOME: root, PATH: `${bin}:${process.env.PATH}`, STORYTREE_FACTORY: path.join(root, "no-factory"), STORYTREE_FACTORY_HEALTH_LAST: path.join(root, "health-last"), STORYTREE_TELL_FROM: checkout, STORYTREE_LIBRARY_BACKUPS: backups, STORYTREE_ACTIVITY_PRUNE_LAST: last, STORYTREE_ACTIVITY_PRUNE_LOG: log, ...extra },
    });
    return { out, prunes: readFileSync(calls, "utf8").split("\n").filter((line) => line.includes("activity prune")) };
  };

  const good = "20261208T000035290Z-d2659451";
  backup("20261207T000035290Z-aaaa1111");
  backup(good);
  backup("20261208T120000000Z-ffffffff", { databases: ["storytree"] });
  rmSync(path.join(backups, "20261208T120000000Z-ffffffff", "uploaded.json"));
  backup("rehearsal-20261207T013110629Z-3445addf", { databases: ["storytree"] });

  const last = path.join(root, "prune-last");
  const pruned = run(last);
  assert.deepEqual(pruned.prunes, [`${checkout}: ${apply}`]);
  assert.match(pruned.out, /no factory clone/);
  assert.match(readFileSync(last, "utf8"), new RegExp(`^\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z ${good}\\n?$`));
  const logged = readFileSync(log, "utf8");
  assert.ok(logged.includes(good), logged);
  assert.ok(logged.includes(readFileSync(last, "utf8").slice(0, 10)), logged);
  assert.ok(logged.includes("pruned 42 activity rows older than 180 days"), logged);

  const again = run(last);
  assert.deepEqual(again.prunes, []);

  const recorded = (daysAgo) => {
    const file = path.join(root, `last-${daysAgo}-days`);
    writeFileSync(file, `${new Date(Date.now() - daysAgo * 24 * 3600 * 1000).toISOString()} 20261201T000035290Z-0ld00000\n`);
    return file;
  };
  assert.deepEqual(run(recorded(3)).prunes, []);
  assert.deepEqual(run(recorded(8)).prunes, [`${checkout}: ${apply}`]);

  const noActivity = path.join(root, "no-activity");
  backup("20261208T000100000Z-bbbb2222", { databases: ["storytree"] });
  const lacking = run(noActivity);
  assert.deepEqual(lacking.prunes, []);
  assert.match(lacking.out, /activity prune[^\n]*waits? for a backup/i);
  assert.match(lacking.out, /no factory clone/);
  assert.equal(existsSync(noActivity), false);

  rmSync(backups, { recursive: true });
  backup("20261208T000035290Z-cccc3333", { uploadedAt: new Date(Date.now() - 48 * 3600 * 1000) });
  const stale = run(path.join(root, "stale-last"));
  assert.deepEqual(stale.prunes, []);
  assert.match(stale.out, /activity prune[^\n]*waits? for a backup/i);

  rmSync(backups, { recursive: true });
  backup(good);
  const failedLast = path.join(root, "failed-last");
  const failed = run(failedLast, { ACTIVITY_PRUNE_FAILS: "1" });
  assert.deepEqual(failed.prunes, [`${checkout}: ${apply}`]);
  assert.match(failed.out, /activity prune[^\n]*fail/i);
  assert.match(failed.out, /no factory clone/);
  assert.equal(existsSync(failedLast), false);
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const pidIn = (file) => (existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : undefined);

const writeHolder = (holder) => {
  writeFileSync(holder, [
    'import { spawn } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    'const dir = process.env.HOLDER_DIR;',
    'const at = process.argv.indexOf("--");',
    'writeFileSync(`${dir}/holder.pid`, String(process.pid));',
    'const child = spawn(process.argv[at + 1], process.argv.slice(at + 2), { stdio: "inherit" });',
    'child.on("exit", (code) => {',
    '  writeFileSync(`${dir}/released`, String(code));',
    '  process.exit(code ?? 1);',
    '});',
    '',
  ].join("\n"));
};

const runnerLock = (runner) => path.join(runner, "factory", "plugins", "micks-dev-loop", "src", "heavy-lock.mjs");

const writePassingHolder = (holder) => {
  mkdirSync(path.dirname(holder), { recursive: true });
  writeFileSync(holder, [
    'import { spawnSync } from "node:child_process";',
    'const at = process.argv.indexOf("--");',
    'const done = spawnSync(process.argv[at + 1], process.argv.slice(at + 2), { stdio: "inherit", env: { ...process.env, STAND_IN_LOCK: process.argv[1] } });',
    'process.exit(done.status ?? 1);',
    '',
  ].join("\n"));
};

const emptyFactory = (factory) => {
  mkdirSync(factory, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: factory });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "one"], { cwd: factory });
};

const kill = (pid) => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {}
};

const endEverything = (root, tick, pids) => {
  if (tick()?.pid !== undefined) kill(-tick().pid);
  for (const pid of pids) kill(pid);
  for (const file of ["holder.pid", "pnpm.pid", "child.pid"]) {
    const pid = pidIn(path.join(root, file));
    if (pid) kill(pid);
  }
  removeTemp(root);
};

test("7.21 · the factory-health tick holds the heavy-run lock for at most its limit: a recording still running then is ended with every process it started and no other, the lock's holder lets go, the tick fails saying the recording passed its limit, and the commit is not kept as recorded", { skip: process.platform !== "linux" ? "platform:linux: the tick is the Mint box's bash" : false }, async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "factory-health-limit-")));
  const pids = [];
  let tick;
  t.after(() => endEverything(root, () => tick, pids));

  const runner = path.join(root, "runner");
  const tickScript = path.join(runner, "packages", "repo-checks", "box", "factory-health.sh");
  mkdirSync(path.dirname(tickScript), { recursive: true });
  copyFileSync(script, tickScript);
  pluginIn(runner);

  const factory = path.join(root, "factory");
  emptyFactory(factory);
  const holder = runnerLock(runner);
  mkdirSync(path.dirname(holder), { recursive: true });
  writeHolder(holder);

  const bin = path.join(root, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "pnpm"), [
    "#!/usr/bin/env bash",
    'case "$*" in',
    '  *check:factory-health*)',
    `    sleep 300 & echo $! > "${root}/child.pid"`,
    `    echo $$ > "${root}/pnpm.pid"`,
    "    wait",
    "    ;;",
    "esac",
    "",
  ].join("\n"));
  chmodSync(path.join(bin, "pnpm"), 0o755);

  const tellFrom = path.join(root, "storytree");
  mkdirSync(tellFrom);
  const last = path.join(root, "last");
  const unrelated = spawn("sleep", ["300"], { stdio: "ignore" });
  pids.push(unrelated.pid);

  let output = "";
  let exit;
  tick = spawn("bash", [tickScript], {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...ownSettings(), HOME: root, PATH: `${bin}:${process.env.PATH}`, HOLDER_DIR: root, STORYTREE_FACTORY: factory, STORYTREE_FACTORY_HEALTH_LAST: last, STORYTREE_FACTORY_HEALTH_LIMIT: "2s", STORYTREE_TELL_FROM: tellFrom, STORYTREE_LIBRARY_BACKUPS: path.join(root, "library-backups"), STORYTREE_ACTIVITY_PRUNE_LAST: path.join(root, "activity-prune.last"), STORYTREE_ACTIVITY_PRUNE_LOG: path.join(root, "activity-prune.log") },
  });
  tick.stdout.on("data", (chunk) => (output += chunk));
  tick.stderr.on("data", (chunk) => (output += chunk));
  tick.on("exit", (code, signal) => (exit = { code, signal }));

  await waitUntil(() => exit, 30000, "the tick to end within its recording limit, not hang on the recording");
  assert.notEqual(exit.code, 0, output);
  assert.match(output, /passed its limit of 2s/);

  const hung = pidIn(path.join(root, "pnpm.pid"));
  const hungChild = pidIn(path.join(root, "child.pid"));
  assert.ok(hung && hungChild, `the recording started both processes: ${output}`);
  await waitUntil(() => !alive(hung), 10000, "the hung recording to be gone");
  await waitUntil(() => !alive(hungChild), 10000, "the hung recording's child to be gone");
  assert.equal(alive(unrelated.pid), true);
  assert.ok(existsSync(path.join(root, "released")), "the lock's holder exited on its own, letting the lock go");
  assert.equal(existsSync(last), false);
});

test("7.24 · the factory-health tick runs pnpm through the corepack beside its node when PATH holds no pnpm, for its install, telling, retention pass and recording, and does not fail with 127", { skip: process.platform !== "linux" ?"platform:linux: the tick is the Mint box's bash" : false }, async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "factory-health-corepack-")));
  t.after(() => removeTemp(root));
  const runner = path.join(root, "runner");
  const tick = path.join(runner, "packages", "repo-checks", "box", "factory-health.sh");
  mkdirSync(path.dirname(tick), { recursive: true });
  copyFileSync(script, tick);
  pluginIn(runner);
  const checkout = path.join(root, "storytree");
  mkdirSync(checkout);

  const factory = path.join(root, "factory");
  emptyFactory(factory);
  writePassingHolder(runnerLock(runner));

  const bin = path.join(root, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, path.join(bin, "node"));
  for (const tool of ["bash", "env", "git", "timeout", "dirname", "cat", "ls", "mkdir", "date", "sort", "tail", "sleep", "rm"]) {
    const found = execFileSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
    symlinkSync(found, path.join(bin, tool));
  }
  const calls = path.join(root, "calls.log");
  writeFileSync(path.join(bin, "corepack"), `#!/usr/bin/env bash\necho "$PWD: $*" >> "${calls}"\n`);
  chmodSync(path.join(bin, "corepack"), 0o755);
  writeFileSync(calls, "");

  const done = spawnSync("bash", [tick], {
    encoding: "utf8",
    env: { PATH: bin, HOME: root, STORYTREE_FACTORY: factory, STORYTREE_FACTORY_HEALTH_LAST: path.join(root, "last"), STORYTREE_TELL_FROM: checkout, STORYTREE_LIBRARY_BACKUPS: path.join(root, "library-backups"), STORYTREE_ACTIVITY_PRUNE_LAST: path.join(root, "activity-prune.last"), STORYTREE_ACTIVITY_PRUNE_LOG: path.join(root, "activity-prune.log") },
  });
  assert.equal(done.status, 0, `${done.stdout}\n${done.stderr}`);
  assert.deepEqual(readFileSync(calls, "utf8").split("\n").filter(Boolean), [
    `${runner}: pnpm install --frozen-lockfile --prefer-offline`,
    `${checkout}: pnpm -s storytree health tell`,
    `${checkout}: pnpm -s storytree session prune-transcripts`,
    `${runner}: pnpm -s check:factory-health ${factory} --unrecorded`,
  ]);
  assert.match(done.stdout, /is recorded/);
});

test("7.18 · the factory-health tick with STORYTREE_TELL_FROM unset tells and runs both prunes from $HOME/code/storytree03, never through the factory folder's storytree link; with no checkout there it says so and the tick goes on", { skip: process.platform === "win32" ? "platform:linux: the tick is the Mint box's bash" : false }, async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "factory-health-default-")));
  t.after(() => removeTemp(root));
  const runner = path.join(root, "runner");
  const tick = path.join(runner, "packages", "repo-checks", "box", "factory-health.sh");
  mkdirSync(path.dirname(tick), { recursive: true });
  copyFileSync(script, tick);
  pluginIn(runner);
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  const calls = path.join(root, "calls.log");
  writeFileSync(path.join(bin, "pnpm"), `#!/usr/bin/env bash\necho "$PWD: $*" >> "${calls}"\n`);
  chmodSync(path.join(bin, "pnpm"), 0o755);
  const backup = path.join(root, "backups", "20261208T000035290Z-d2659451");
  mkdirSync(backup, { recursive: true });
  writeFileSync(path.join(backup, "manifest.json"), JSON.stringify({ format: 1, databases: [{ name: "storytree-activity" }] }));
  writeFileSync(path.join(backup, "uploaded.json"), JSON.stringify({ at: new Date(Date.now() - 3600 * 1000).toISOString() }));

  const linked = path.join(root, "linked-checkout");
  mkdirSync(linked);
  const linkingFactory = path.join(root, "linking-factory");
  mkdirSync(linkingFactory);
  symlinkSync(linked, path.join(linkingFactory, "storytree"));

  const run = (name, factory, { checkout = true } = {}) => {
    const home = path.join(root, name);
    const approved = path.join(home, "code", "storytree03");
    mkdirSync(checkout ? approved : home, { recursive: true });
    writeFileSync(calls, "");
    const env = { ...ownSettings(), HOME: home, PATH: `${bin}:${process.env.PATH}`, STORYTREE_FACTORY: factory, STORYTREE_FACTORY_HEALTH_LAST: path.join(home, "last"), STORYTREE_LIBRARY_BACKUPS: path.join(root, "backups"), STORYTREE_ACTIVITY_PRUNE_LAST: path.join(home, "activity-prune.last"), STORYTREE_ACTIVITY_PRUNE_LOG: path.join(home, "activity-prune.log") };
    delete env.STORYTREE_TELL_FROM;
    const out = execFileSync("bash", [tick], { encoding: "utf8", env });
    return { out, approved, calls: readFileSync(calls, "utf8").split("\n").filter(Boolean) };
  };
  const fromApproved = (approved) => [
    `${runner}: install --frozen-lockfile --prefer-offline`,
    `${approved}: -s storytree health tell`,
    `${approved}: -s storytree session prune-transcripts`,
    `${approved}: -s storytree activity prune --apply --project storytree`,
  ];

  const unlinked = run("home", path.join(root, "no-factory"));
  assert.deepEqual(unlinked.calls, fromApproved(unlinked.approved), unlinked.out);
  assert.match(unlinked.out, /no factory clone/);

  const linking = run("home-beside-a-link", linkingFactory);
  assert.deepEqual(linking.calls, fromApproved(linking.approved), linking.out);

  const none = run("home-without-checkout", linkingFactory, { checkout: false });
  assert.deepEqual(none.calls, [`${runner}: install --frozen-lockfile --prefer-offline`], none.out);
  assert.match(none.out, /no storytree checkout at .*home-without-checkout\/code\/storytree03 /);
  assert.match(none.out, /no factory clone/);
});

test("7.31 · the factory-health tick records under the heavy-run lock of its own runner checkout's factory/plugins/micks-dev-loop, for a factory folder holding no copy of that plugin and for one holding a copy of its own", { skip: process.platform !== "linux" ? "platform:linux: the tick is the Mint box's bash" : false }, async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "factory-health-lock-")));
  t.after(() => removeTemp(root));
  const runner = path.join(root, "runner");
  const tick = path.join(runner, "packages", "repo-checks", "box", "factory-health.sh");
  mkdirSync(path.dirname(tick), { recursive: true });
  copyFileSync(script, tick);
  pluginIn(runner);
  writePassingHolder(runnerLock(runner));
  const factory = path.join(root, "factory");
  emptyFactory(factory);
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: factory, encoding: "utf8" }).trim();

  const bin = path.join(root, "bin");
  mkdirSync(bin);
  const calls = path.join(root, "calls.log");
  writeFileSync(path.join(bin, "pnpm"), `#!/usr/bin/env bash\necho "$PWD [$STAND_IN_LOCK]: $*" >> "${calls}"\n`);
  chmodSync(path.join(bin, "pnpm"), 0o755);
  const last = path.join(root, "last");
  const run = () => {
    writeFileSync(calls, "");
    rmSync(last, { force: true });
    const env = { ...ownSettings(), HOME: root, PATH: `${bin}:${process.env.PATH}`, STORYTREE_FACTORY: factory, STORYTREE_FACTORY_HEALTH_LAST: last, STORYTREE_TELL_FROM: path.join(root, "no-checkout") };
    delete env.STAND_IN_LOCK;
    const done = spawnSync("bash", [tick], { encoding: "utf8", env });
    assert.equal(done.status, 0, `${done.stdout}\n${done.stderr}`);
    return readFileSync(calls, "utf8").split("\n").filter((line) => line.includes("check:factory-health"));
  };
  const recordedUnderRunnerLock = [`${runner} [${runnerLock(runner)}]: -s check:factory-health ${factory} --unrecorded`];

  assert.deepEqual(run(), recordedUnderRunnerLock);
  assert.equal(readFileSync(last, "utf8"), `${commit}\n`);

  writePassingHolder(path.join(factory, "plugins", "micks-dev-loop", "src", "heavy-lock.mjs"));
  assert.deepEqual(run(), recordedUnderRunnerLock);
});

const underEachConfiguration = (t, prefix, body) => {
  for (const configured of [true, false]) {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
    t.after(() => removeTemp(root));
    const home = path.join(root, "home");
    mkdirSync(home);
    if (configured) {
      mkdirSync(path.join(home, ".storytree"));
      writeFileSync(path.join(home, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/pool-elsewhere" }));
    }
    body({ root, home, configured, usual: path.join(home, "storytree-lanes"), lanes: path.join(home, configured ? "pool-elsewhere" : "storytree-lanes") });
  }
};

test("7.33 · the factory-health tick keeps the last commit recorded and the activity prune's last-run and log in the lanes folder the pool configuration names, ~/storytree-lanes on a machine with none; it looks for the library's backups in ~/storytree-lanes/library-backups either way, and the override paths still win where set", { skip: process.platform !== "linux" ? "platform:linux: the tick is the Mint box's bash" : false }, (t) => {
  underEachConfiguration(t, "factory-health-lanes-", ({ root, home, configured, usual, lanes }) => {
    const runner = path.join(root, "runner");
    const tick = path.join(runner, "packages", "repo-checks", "box", "factory-health.sh");
    mkdirSync(path.dirname(tick), { recursive: true });
    copyFileSync(script, tick);
    pluginIn(runner);
    writePassingHolder(runnerLock(runner));
    const factory = path.join(root, "factory");
    emptyFactory(factory);
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: factory, encoding: "utf8" }).trim();
    const checkout = path.join(root, "storytree");
    mkdirSync(checkout);
    const bin = path.join(root, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "pnpm"), `#!/usr/bin/env bash\ncase "$*" in *"activity prune"*) echo "pruned 42 activity rows" ;; esac\n`);
    chmodSync(path.join(bin, "pnpm"), 0o755);
    const backup = "20261208T000035290Z-d2659451";
    const backupDir = path.join(usual, "library-backups", backup);
    mkdirSync(backupDir, { recursive: true });
    writeFileSync(path.join(backupDir, "manifest.json"), JSON.stringify({ format: 1, databases: [{ name: "storytree-activity" }] }));
    writeFileSync(path.join(backupDir, "uploaded.json"), JSON.stringify({ at: new Date(Date.now() - 3600 * 1000).toISOString() }));

    const env = { ...ownSettings(), HOME: home, PATH: `${bin}:${process.env.PATH}`, STORYTREE_FACTORY: factory, STORYTREE_TELL_FROM: checkout };
    for (const name of ["STORYTREE_FACTORY_HEALTH_LAST", "STORYTREE_ACTIVITY_PRUNE_LAST", "STORYTREE_ACTIVITY_PRUNE_LOG", "STORYTREE_LIBRARY_BACKUPS", "STORYTREE_FACTORY_HEALTH_LIMIT"]) delete env[name];
    const run = (extra = {}) => {
      const done = spawnSync("bash", [tick], { encoding: "utf8", env: { ...env, ...extra } });
      assert.equal(done.status, 0, `${done.stdout}\n${done.stderr}`);
      return done.stdout;
    };
    const records = (folder) => ({
      last: path.join(folder, "factory-health.last"),
      pruneLast: path.join(folder, "activity-prune.last"),
      pruneLog: path.join(folder, "activity-prune.log"),
    });
    const holds = ({ last, pruneLast, pruneLog }, out) => {
      assert.ok(existsSync(last), `the commit recorded is kept in ${last}: ${out}`);
      assert.equal(readFileSync(last, "utf8"), `${commit}\n`);
      assert.ok(existsSync(pruneLast), `the prune's last run is in ${pruneLast}: ${out}`);
      assert.ok(readFileSync(pruneLast, "utf8").endsWith(` ${backup}\n`), out);
      assert.ok(readFileSync(pruneLog, "utf8").includes("pruned 42 activity rows"), out);
    };

    const kept = path.join(lanes, "factory-health");
    holds(records(kept), run());
    if (configured) assert.deepEqual(readdirSync(usual), ["library-backups"], "only the backups are in ~/storytree-lanes");

    rmSync(kept, { recursive: true });
    const named = records(path.join(root, "named"));
    holds(named, run({ STORYTREE_FACTORY_HEALTH_LAST: named.last, STORYTREE_ACTIVITY_PRUNE_LAST: named.pruneLast, STORYTREE_ACTIVITY_PRUNE_LOG: named.pruneLog }));
    assert.equal(existsSync(kept), false, "nothing is recorded in the lanes folder when every path is named");
  });
});

const runUnit = (unit, home, searchPath) => {
  const entries = readFileSync(unit, "utf8").split("\n").filter((line) => !line.startsWith("#") && line.includes("=")).map((line) => {
    const at = line.indexOf("=");
    return [line.slice(0, at), line.slice(at + 1).replace(/%%|%h/g, (specifier) => (specifier === "%%" ? "%" : home))];
  });
  const all = (key) => entries.filter(([name]) => name === key).map(([, value]) => value);
  const env = { HOME: home, PATH: searchPath, ...Object.fromEntries(all("Environment").map((one) => [one.slice(0, one.indexOf("=")), one.slice(one.indexOf("=") + 1)])) };
  const words = (line) => [...line.matchAll(/'([^']*)'|"((?:\\.|[^"\\])*)"|(\S+)/g)].map((found) => found[1] ?? found[2]?.replace(/\\(.)/g, "$1") ?? found[3]);
  const expand = (word) => (/^\$[A-Za-z_]\w*$/.test(word) ? (env[word.slice(1)] ?? "").split(/\s+/).filter(Boolean) : [word.replace(/\$\$|\$\{(\w+)\}/g, (_, name) => (name === undefined ? "$" : (env[name] ?? "")))]);
  let said = "";
  for (const line of [...all("ExecStartPre"), ...all("ExecStart")]) {
    const prefix = /^[-@:+!]*/.exec(line)[0];
    const [command, ...args] = words(line.slice(prefix.length)).flatMap(expand);
    const opened = ["StandardOutput", "StandardError"].map((stream) => {
      const file = all(stream).at(-1)?.replace(/^(append|file|truncate):/, "");
      return file?.startsWith("/") ? openSync(file, "a") : "pipe";
    });
    try {
      const ran = spawnSync(command, args, { cwd: all("WorkingDirectory").at(-1)?.replace(/^-/, "") ?? home, env, encoding: "utf8", stdio: ["ignore", ...opened], timeout: 60_000 });
      said += `${ran.stdout ?? ""}${ran.stderr ?? ""}`;
      if (!prefix.includes("-")) assert.equal(ran.status, 0, `${line}\n${said}`);
    } finally {
      for (const one of opened) if (one !== "pipe") closeSync(one);
    }
  }
  return said;
};

test("7.33 · factory-health.service clones and refreshes its runner, runs that runner's tick and logs its output and errors in the lanes folder the pool configuration names, ~/storytree-lanes on a machine with none", { skip: process.platform !== "linux" ? "platform:linux: the unit is the Mint box's systemd service" : false }, (t) => {
  underEachConfiguration(t, "factory-health-unit-", ({ root, home, configured, usual, lanes }) => {
    pluginIn(path.join(home, "code", "storytree03"));
    for (const folder of [usual, lanes]) mkdirSync(path.join(folder, "factory-health"), { recursive: true });
    const bin = path.join(root, "bin");
    mkdirSync(bin);
    const calls = path.join(root, "calls.log");
    writeFileSync(path.join(bin, "git"), [
      "#!/bin/sh",
      `echo "$*" >> "${calls}"`,
      'if [ "$1" = clone ]; then',
      '  for dest in "$@"; do :; done',
      '  mkdir -p "$dest/.git" "$dest/packages/repo-checks/box"',
      `  printf '%s\\n' 'echo "tick ran from $0"' 'echo "tick error" >&2' > "$dest/packages/repo-checks/box/factory-health.sh"`,
      "fi",
      "",
    ].join("\n"));
    chmodSync(path.join(bin, "git"), 0o755);
    const withoutNode = path.join(root, "without-node");
    mkdirSync(withoutNode);
    for (const tool of ["bash", "ls", "mkdir", "sort", "tail"]) {
      symlinkSync(execFileSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim(), path.join(withoutNode, tool));
    }
    const nvm = (version) => path.join(home, ".nvm", "versions", "node", version, "bin");
    for (const version of ["v9.0.0", "v24.0.0"]) mkdirSync(nvm(version), { recursive: true });
    writeFileSync(path.join(nvm("v9.0.0"), "node"), "#!/bin/sh\nexit 1\n");
    chmodSync(path.join(nvm("v9.0.0"), "node"), 0o755);
    symlinkSync(process.execPath, path.join(nvm("v24.0.0"), "node"));

    const runner = path.join(lanes, "factory-health", "runner");
    const log = path.join(lanes, "factory-health", "timer.log");
    for (const searchPath of [[bin, path.dirname(process.execPath), "/usr/bin", "/bin"], [bin, withoutNode]]) {
      for (const left of [calls, log, runner]) rmSync(left, { recursive: true, force: true });

      const said = runUnit(service, home, searchPath.join(":"));

      assert.deepEqual(readFileSync(calls, "utf8").split("\n").filter(Boolean), [
        `clone -q https://github.com/storytree-ai/storytree.git ${runner}`,
        `-C ${runner} fetch -q origin main`,
        `-C ${runner} checkout -q --detach FETCH_HEAD`,
      ], said);
      assert.ok(existsSync(log), `the log is ${log}: ${said}`);
      assert.equal(readFileSync(log, "utf8"), `tick ran from ${runner}/packages/repo-checks/box/factory-health.sh\ntick error\n`);
      if (configured) assert.deepEqual(readdirSync(path.join(usual, "factory-health")), [], "nothing is written to ~/storytree-lanes");
    }
  });
});
