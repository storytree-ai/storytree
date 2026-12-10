import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp, waitUntil } from "@storytree/test-waits";

const script = fileURLToPath(new URL("../../box/factory-health.sh", import.meta.url));

test("7.18 · the factory-health tick tells the verdict turns from the box's approved storytree checkout, never its own runner; with none there it says so and the tick goes on", { skip: process.platform === "win32" ? "platform:linux: the tick is the Mint box's bash" : false }, async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "factory-health-tick-")));
  t.after(() => removeTemp(root));
  const runner = path.join(root, "runner");
  const tick = path.join(runner, "packages", "repo-checks", "box", "factory-health.sh");
  mkdirSync(path.dirname(tick), { recursive: true });
  copyFileSync(script, tick);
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
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STORYTREE_FACTORY: path.join(root, "no-factory"), STORYTREE_FACTORY_HEALTH_LAST: path.join(root, "last"), STORYTREE_TELL_FROM: tellFrom, STORYTREE_LIBRARY_BACKUPS: path.join(root, "library-backups"), STORYTREE_ACTIVITY_PRUNE_LAST: path.join(root, "activity-prune.last"), STORYTREE_ACTIVITY_PRUNE_LOG: path.join(root, "activity-prune.log") },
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
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STORYTREE_FACTORY: path.join(root, "no-factory"), STORYTREE_FACTORY_HEALTH_LAST: path.join(root, "last"), STORYTREE_TELL_FROM: tellFrom, STORYTREE_LIBRARY_BACKUPS: path.join(root, "library-backups"), STORYTREE_ACTIVITY_PRUNE_LAST: path.join(root, "activity-prune.last"), STORYTREE_ACTIVITY_PRUNE_LOG: path.join(root, "activity-prune.log"), ...extra },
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
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STORYTREE_FACTORY: path.join(root, "no-factory"), STORYTREE_FACTORY_HEALTH_LAST: path.join(root, "health-last"), STORYTREE_TELL_FROM: checkout, STORYTREE_LIBRARY_BACKUPS: backups, STORYTREE_ACTIVITY_PRUNE_LAST: last, STORYTREE_ACTIVITY_PRUNE_LOG: log, ...extra },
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

  const factory = path.join(root, "factory");
  const holder = path.join(factory, "plugins", "micks-dev-loop", "src", "heavy-lock.mjs");
  mkdirSync(path.dirname(holder), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: factory });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "one"], { cwd: factory });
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
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOLDER_DIR: root, STORYTREE_FACTORY: factory, STORYTREE_FACTORY_HEALTH_LAST: last, STORYTREE_FACTORY_HEALTH_LIMIT: "2s", STORYTREE_TELL_FROM: tellFrom, STORYTREE_LIBRARY_BACKUPS: path.join(root, "library-backups"), STORYTREE_ACTIVITY_PRUNE_LAST: path.join(root, "activity-prune.last"), STORYTREE_ACTIVITY_PRUNE_LOG: path.join(root, "activity-prune.log") },
  });
  tick.stdout.on("data", (chunk) => (output += chunk));
  tick.stderr.on("data", (chunk) => (output += chunk));
  tick.on("exit", (code, signal) => (exit = { code, signal }));

  await waitUntil(() => exit, 30000, "the tick to end within its recording limit, not hang on the recording");
  assert.notEqual(exit.code, 0, output);
  assert.match(output, /limit/i);

  const hung = pidIn(path.join(root, "pnpm.pid"));
  const hungChild = pidIn(path.join(root, "child.pid"));
  assert.ok(hung && hungChild, `the recording started both processes: ${output}`);
  await waitUntil(() => !alive(hung), 10000, "the hung recording to be gone");
  await waitUntil(() => !alive(hungChild), 10000, "the hung recording's child to be gone");
  assert.equal(alive(unrelated.pid), true);
  assert.ok(existsSync(path.join(root, "released")), "the lock's holder exited on its own, letting the lock go");
  assert.equal(existsSync(last), false);
});

test("7.24 · the factory-health tick runs pnpm through the corepack beside its node when PATH holds no pnpm, for its install, telling, retention pass and recording, and does not fail with 127", { skip: process.platform === "win32" ? "platform:linux: the tick is the Mint box's bash" : false }, async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "factory-health-corepack-")));
  t.after(() => removeTemp(root));
  const runner = path.join(root, "runner");
  const tick = path.join(runner, "packages", "repo-checks", "box", "factory-health.sh");
  mkdirSync(path.dirname(tick), { recursive: true });
  copyFileSync(script, tick);
  const checkout = path.join(root, "storytree");
  mkdirSync(checkout);

  const factory = path.join(root, "factory");
  const holder = path.join(factory, "plugins", "micks-dev-loop", "src", "heavy-lock.mjs");
  mkdirSync(path.dirname(holder), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: factory });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "one"], { cwd: factory });
  writeFileSync(holder, [
    'import { spawnSync } from "node:child_process";',
    'const at = process.argv.indexOf("--");',
    'const done = spawnSync(process.argv[at + 1], process.argv.slice(at + 2), { stdio: "inherit" });',
    'process.exit(done.status ?? 1);',
    '',
  ].join("\n"));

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
