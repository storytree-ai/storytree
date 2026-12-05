// Capability 18 · Scheduled processes
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { fc, propertyCheck } from "@storytree/property-checks";
import { removeTemp, waitUntil } from "@storytree/test-waits";

import { prepUnitCommand, type PrepRun } from "./question-prep.js";
import { Q, unitOf, withBox } from "./testing/question-prep.js";

const RUN: PrepRun = {
  name: "prep-2026-12-04-09-1",
  questions: [Q[0]],
  files: {
    brief: "/lanes/question-prep/prep-2026-12-04-09-1.brief.md",
    log: "/lanes/question-prep/prep-2026-12-04-09-1.log",
    err: "/lanes/question-prep/prep-2026-12-04-09-1.err",
    session: "/lanes/question-prep/prep-2026-12-04-09-1.session",
    report: "/lanes/question-prep/prep-2026-12-04-09-1.md",
    exit: "/lanes/question-prep/prep-2026-12-04-09-1.exit",
    ended: "/lanes/question-prep/prep-2026-12-04-09-1.ended",
    pid: "/lanes/question-prep/prep-2026-12-04-09-1.pid",
  },
};

test("18.5 · runs are numbered per hour: the first in an hour is prep-<date>-<hour>-1, the next in the same hour -2, and a new hour starts again at 1", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    await box.unitStarts(box.launched[0]!, 4242);
    await box.unitEnds(box.launched[0]!, 0);
    await box.wake([Q[1]], { at: 60 });
    await box.unitStarts(box.launched[1]!, 4343);
    await box.unitEnds(box.launched[1]!, 0);
    await box.wake([Q[2]], { at: 3600 });

    assert.deepEqual(box.launched.map((run) => run.name), ["prep-2026-12-04-09-1", "prep-2026-12-04-09-2", "prep-2026-12-04-10-1"]);
  });
});

test("18.5 · each attempt's unit is question-<name>-<8 lowercase hex> and is the unit its journal records, so two attempts with the same name in two prep folders (same hour, both n=1) get different units while names stay prep-<date>-<hour>-<n>", async () => {
  await withBox(async (first) => {
    await withBox(async (second) => {
      await first.wake([Q[0]]);
      await second.wake([Q[0]]);
      const a = first.launched[0]!;
      const b = second.launched[0]!;

      assert.deepEqual([a.name, b.name], ["prep-2026-12-04-09-1", "prep-2026-12-04-09-1"]);
      assert.match(unitOf(a), /^question-prep-2026-12-04-09-1-[0-9a-f]{8}$/);
      assert.match(unitOf(b), /^question-prep-2026-12-04-09-1-[0-9a-f]{8}$/);
      assert.notEqual(unitOf(a), unitOf(b), "the same name in another folder is another unit");
      assert.equal((await first.journal(a)).unit, unitOf(a));
      assert.equal((await second.journal(b)).unit, unitOf(b));

      await first.unitStarts(a, 4242);
      await first.unitEnds(a, 0);
      await first.wake([Q[1]], { at: 60 });
      const next = first.launched[1]!;
      assert.equal(next.name, "prep-2026-12-04-09-2");
      assert.match(unitOf(next), /^question-prep-2026-12-04-09-2-[0-9a-f]{8}$/);
      assert.equal((await first.journal(next)).unit, unitOf(next));
    });
  });
});

test("18.5 · a journal written before per-attempt units, whose unit is exactly question-<name>, still reconciles as its exact unit: active keeps the attempt running without a relaunch, terminal with exit 0 and its report succeeds it", async () => {
  await withBox(async (box) => {
    await box.wake([Q[0]]);
    const run = box.launched[0]!;
    const legacy = `question-${run.name}`;
    const journalFile = path.join(box.dir, `${run.name}.questions.json`);
    await writeFile(journalFile, JSON.stringify({ ...(await box.journal(run)), unit: legacy }));
    await box.unitStarts(run, 4242);
    box.live.delete(4242);

    const adopted = await box.wake([Q[1]], { at: 3_600, unitState: (unit) => unit === legacy ? "active" : undefined });
    assert.equal(adopted.state, "running");
    assert.equal(box.launched.length, 1, "no duplicate launch");
    assert.equal((await box.journal(run)).outcome, undefined);

    await box.unitEnds(run, 0);
    const settled = await box.wake([], { at: 3_601, unitState: (unit) => unit === legacy ? "terminal" : undefined });
    assert.equal((await box.journal(run)).outcome?.state, "succeeded");
    assert.equal(box.told.length, 0);
    assert.equal(settled.state, "started", "the follow-on for the pending question starts");
    assert.deepEqual(box.launched[1]?.questions, [Q[1]]);
  });
});

test("18.5 · a journal whose unit is not this attempt's own (another name's unit, a non-hex suffix) or whose files are not this attempt's is not adopted though its unit reads active: past its grace with no pid it is failed with no end mark and nothing runs on its word", async () => {
  const cases: readonly [string, (run: PrepRun) => { unit?: string; files?: unknown }][] = [
    ["a suffix that is not eight lowercase hex", (run) => ({ unit: `question-${run.name}-zzzzzzzz` })],
    ["a suffix of nine hex characters", (run) => ({ unit: `question-${run.name}-0123abcd4` })],
    ["a unit named for another attempt", () => ({ unit: "question-prep-2026-12-04-08-1-0123abcd" })],
    ["files that are another attempt's", (run) => ({ files: { ...run.files, brief: path.join(path.dirname(run.files.brief), "prep-other.brief.md") } })],
  ];
  for (const [what, tamper] of cases) {
    await withBox(async (box) => {
      await box.wake([Q[0]]);
      const run = box.launched[0]!;
      const changed = { ...(await box.journal(run)), ...tamper(run) };
      await writeFile(path.join(box.dir, `${run.name}.questions.json`), JSON.stringify(changed));

      const woke = await box.wake([], { at: 3_600, unitState: (unit) => unit === changed.unit ? "active" : undefined });

      assert.equal(woke.state, "idle", `${what}: the unit is not adopted as running`);
      assert.equal((await box.journal(run)).outcome?.state, "failed", what);
      assert.match((await box.journal(run)).outcome?.reason ?? "", /no end mark/, what);
      assert.deepEqual(box.told.map(({ about }) => about), [Q[0]], what);
    });
  }
});

const UNIT_RUN = { ...RUN, unit: "question-prep-2026-12-04-09-1-0badf00d" } as PrepRun;

test("18.5 · the prep unit's command is systemd-run for its own user unit, named by the run's unit, with the box's PATH and HOME and the repository as its working directory, running one shell script", () => {
  const argv = prepUnitCommand(UNIT_RUN, { home: "/home/owner", path: "/usr/local/bin:/home/owner/.local/bin:/usr/bin", repoDir: "/home/owner/code/storytree03", runLane: "/home/owner/storytree-lanes/run-lane.sh" });
  assert.deepEqual(argv.slice(0, 9), [
    "systemd-run",
    "--user",
    "--collect",
    "--unit=question-prep-2026-12-04-09-1-0badf00d",
    "--setenv=PATH=/usr/local/bin:/home/owner/.local/bin:/usr/bin",
    "--setenv=HOME=/home/owner",
    "--working-directory=/home/owner/code/storytree03",
    "bash",
    "-c",
  ]);
  assert.equal(argv.length, 10);
});

test("18.5 · a caller PATH lacking the home's .local/bin gains it, keeping every caller entry, so a prep started by a service still finds the claude engine; a PATH already holding it gains no second copy", () => {
  const env = { home: "/home/owner", repoDir: "/home/owner/code/storytree03", runLane: "/home/owner/storytree-lanes/run-lane.sh" };
  const entriesOf = (path: string): string[] => {
    const setenv = prepUnitCommand(RUN, { ...env, path }).find((arg) => arg.startsWith("--setenv=PATH="));
    assert.notEqual(setenv, undefined, "the unit command sets PATH");
    return (setenv as string).slice("--setenv=PATH=".length).split(":");
  };
  const service = ["/home/owner/.nvm/versions/node/v24.19.0/bin", "/usr/local/bin", "/usr/bin", "/bin"];

  const lacking = entriesOf(service.join(":"));
  assert.equal(lacking.filter((entry) => entry === "/home/owner/.local/bin").length, 1);
  assert.deepEqual(lacking.filter((entry) => entry !== "/home/owner/.local/bin"), service);

  const holding = entriesOf(["/usr/bin", "/home/owner/.local/bin", "/bin"].join(":"));
  assert.deepEqual([...holding].sort(), ["/bin", "/home/owner/.local/bin", "/usr/bin"]);
});

test("18.5 · for any service-shaped caller PATH over any home, in any order and with empty entries, the unit's PATH holds the home's .local/bin exactly once and every non-empty caller entry in order (escape_ffbe4eb3b781)", async (t) => {
  const servicePaths = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/).chain((user) => {
    const home = `/home/${user}`;
    const folders = ["/usr/local/bin", "/usr/bin", "/bin", "/snap/bin", `${home}/.nvm/versions/node/v24.19.0/bin`, `${home}/.local/bin`];
    return fc.record({
      kept: fc.uniqueArray(fc.constantFrom(...folders), { maxLength: folders.length }),
      gaps: fc.array(fc.boolean(), { minLength: folders.length + 1, maxLength: folders.length + 1 }),
    }).map(({ kept, gaps }) => ({ home, kept, path: [...kept.flatMap((entry, i) => (gaps[i] ? ["", entry] : [entry])), ...(gaps[kept.length] ? [""] : [])].join(":") }));
  });
  await propertyCheck(t, { why: { pattern: "escape_ffbe4eb3b781" } }, fc.property(servicePaths, ({ home, kept, path: callerPath }) => {
    const argv = prepUnitCommand(RUN, { home, path: callerPath, repoDir: `${home}/code/storytree03`, runLane: `${home}/storytree-lanes/run-lane.sh` });
    const setenv = argv.find((arg) => arg.startsWith("--setenv=PATH="));
    assert.notEqual(setenv, undefined, "the unit command sets PATH");
    const entries = (setenv as string).slice("--setenv=PATH=".length).split(":");
    const localBin = `${home}/.local/bin`;
    assert.equal(entries.filter((entry) => entry === localBin).length, 1, `${localBin} is on the unit's PATH once: ${entries.join(":")}`);
    assert.deepEqual(entries.filter((entry) => entry !== localBin), kept.filter((entry) => entry !== localBin), "every non-empty caller entry stays, in order");
    assert.ok(!entries.includes(""), "no empty entry");
  }));
});

test("18.5 · the prep unit's script writes its own global and attempt pids, runs the lane with the brief, log and err files, writes an exit-bearing end mark on every normal exit and leaves both pids for reconciliation, exiting with the lane's status", { skip: process.platform === "win32" ? "platform:win32: the unit's shell script runs under systemd on the Mint box, which Windows has not" : false }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "question-prep-unit-"));
  try {
    const run: PrepRun = {
      name: "prep-2026-12-04-09-2",
      questions: [Q[0]],
      files: {
        brief: path.join(dir, "prep-2026-12-04-09-2.brief.md"),
        log: path.join(dir, "prep-2026-12-04-09-2.log"),
        err: path.join(dir, "prep-2026-12-04-09-2.err"),
        session: path.join(dir, "prep-2026-12-04-09-2.session"),
        report: path.join(dir, "prep-2026-12-04-09-2.md"),
        exit: path.join(dir, "prep-2026-12-04-09-2.exit"),
        ended: path.join(dir, "prep-2026-12-04-09-2.ended"),
        pid: path.join(dir, "prep-2026-12-04-09-2.pid"),
      },
    };
    const runLane = path.join(dir, "run-lane.sh");
    await writeFile(runLane, `printf '%s\\n' "$1" "$2" "$3" > "${dir}/lane.args"\ncat "${dir}/prep.pid" > "${dir}/lane.pid"\nprintf '%s\\n' "$PPID" > "${dir}/lane.ppid"\nexit 7\n`);
    await chmod(runLane, 0o755);
    const argv = prepUnitCommand(run, { home: dir, path: process.env.PATH ?? "", repoDir: dir, runLane });
    const script = argv.at(-1)!.replaceAll("$$", () => "$");

    const result = spawnSync("bash", ["-c", script], { cwd: dir, env: { ...process.env, HOME: dir } });

    assert.equal(result.status, 7, "the unit exits with the lane's status");
    assert.deepEqual((await readFile(path.join(dir, "lane.args"), "utf8")).split("\n").slice(0, 3), [run.files.brief, run.files.log, run.files.err]);
    assert.equal((await readFile(path.join(dir, "lane.pid"), "utf8")).trim(), (await readFile(path.join(dir, "lane.ppid"), "utf8")).trim(), "prep.pid held the starting shell's own pid while the lane ran");
    assert.equal((await readFile(run.files.exit, "utf8")).trim(), "7");
    assert.equal(await readFile(run.files.ended, "utf8"), "7\n");
    const pid = (await readFile(path.join(dir, "prep.pid"), "utf8")).trim();
    assert.equal(pid, (await readFile(path.join(dir, "lane.pid"), "utf8")).trim(), "the global pid remains for reconciliation");
    assert.equal((await readFile(run.files.pid, "utf8")).trim(), pid, "the attempt pid remains for outcome-first cleanup");
  } finally {
    await removeTemp(dir);
  }
});
