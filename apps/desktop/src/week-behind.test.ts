import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { removeTemp, scaled, waitUntil } from "@storytree/test-waits";

// @ts-expect-error: a plain .mjs check script, outside the typed source
const weekBehind = () => import("../week-behind.mjs");

const healthy = {
  kept: true,
  shown: { story: true, session: true },
  deadlineMs: 120_000,
  said: [] as string[],
  errors: [] as string[],
  ended: undefined as { code: number | null; signal: string | null } | undefined,
  memory: { peakMb: 912, at: 4_200, split: { browser: 400, renderer: 512 }, readings: [{ at: 0 }, { at: 4_200 }] } as
    | { peakMb: number; at: number | undefined; split: Record<string, number>; readings: unknown[] }
    | undefined,
  limitMb: 1_200,
};

async function problems(seen: Partial<typeof healthy> & { hung?: boolean }): Promise<string[]> {
  const { weekBehindProblems } = await weekBehind();
  return weekBehindProblems({ ...healthy, ...seen });
}

const kinds = (lines: string[]) => lines.map((line) => ["did not finish loading", "error", "memory"].find((kind) => line.startsWith(kind)) ?? "other");
const peaking = (peakMb: number) => ({ ...healthy.memory!, peakMb });

test("1.54 · an opening that showed the new story and session, showed and logged no error and peaked at the limit has no problem", async () => {
  assert.deepEqual(await problems({ memory: peaking(1_200) }), []);
});

test("1.54 · a new story or a new session that never showed is named as not finishing loading, saying which", async () => {
  const noStory = await problems({ shown: { story: false, session: true } });
  const noSession = await problems({ shown: { story: true, session: false } });
  const neither = await problems({ shown: { story: false, session: false } });
  for (const lines of [noStory, noSession, neither]) assert.deepEqual(kinds(lines), ["did not finish loading"], lines.join("\n"));
  assert.match(noStory[0]!, /story/);
  assert.match(noSession[0]!, /session/);
  assert.notEqual(noStory[0], noSession[0]);
});

test("1.54 · a page that said it could not be read or refreshed, though the story and session showed, is an error saying what it said", async () => {
  for (const said of ["The sessions could not be read", "This map could not be refreshed"]) {
    const lines = await problems({ said: [said] });
    assert.deepEqual(kinds(lines), ["error"], lines.join("\n"));
    assert.ok(lines[0]!.includes(said), lines[0]);
  }
});

test("1.54 · every line the app logged as an error is named as an error, beside what the page said", async () => {
  const logged = "page error: RangeError: Maximum call stack size exceeded";
  const alone = await problems({ errors: [logged] });
  assert.deepEqual(kinds(alone), ["error"], alone.join("\n"));
  assert.ok(alone[0]!.includes(logged), alone[0]);

  const all = ["The sessions could not be read", logged, "library: connection terminated unexpectedly"];
  const lines = await problems({ said: [all[0]!], errors: [all[1]!, all[2]!] });
  assert.deepEqual([...new Set(kinds(lines))], ["error"], lines.join("\n"));
  for (const text of all) assert.ok(lines.join("\n").includes(text), `${text} is not named in:\n${lines.join("\n")}`);
});

test("1.54 · a peak one MB over the limit is named as memory, saying the peak", async () => {
  const lines = await problems({ memory: peaking(1_201) });
  assert.deepEqual(kinds(lines), ["memory"], lines.join("\n"));
  assert.match(lines[0]!, /1,?201/);
});

test("1.54 · an opening that did not finish loading, showed an error and went over the limit names all three", async () => {
  const lines = await problems({ shown: { story: true, session: false }, said: ["The arcs could not be read"], memory: peaking(1_900) });
  assert.deepEqual(kinds(lines).sort(), ["did not finish loading", "error", "memory"], lines.join("\n"));
});

test("1.54 · an app that ended by itself before both showed did not finish loading, saying its code or signal", async () => {
  for (const [ended, said] of [[{ code: null, signal: "SIGSEGV" }, /SIGSEGV/], [{ code: 133, signal: null }, /133/]] as const) {
    const lines = await problems({ shown: { story: false, session: false }, ended });
    assert.deepEqual([...new Set(kinds(lines))], ["did not finish loading"], lines.join("\n"));
    assert.match(lines.join("\n"), said);
  }
});

test("1.54 · an app that ended by itself after both showed is an error, by a signal or with exit code 0", async () => {
  const killed = await problems({ ended: { code: null, signal: "SIGKILL" } });
  assert.deepEqual(kinds(killed), ["error"], killed.join("\n"));
  assert.match(killed[0]!, /SIGKILL/);
  const exited = await problems({ ended: { code: 0, signal: null } });
  assert.deepEqual(kinds(exited), ["error"], exited.join("\n"));
});

test("1.54 · an earlier start that kept no reading, or an opening with no memory reading, is a failure of its own and never a pass", async () => {
  const neverBehind = await problems({ kept: false });
  assert.deepEqual(kinds(neverBehind), ["other"], neverBehind.join("\n"));
  for (const memory of [undefined, { peakMb: 0, at: undefined, split: {}, readings: [] }]) {
    const unread = await problems({ memory });
    assert.deepEqual(kinds(unread), ["other"], unread.join("\n"));
    assert.notEqual(unread[0], neverBehind[0]);
  }
  const both = await problems({ kept: false, memory: undefined });
  assert.deepEqual(kinds(both), ["other", "other"], both.join("\n"));
});

async function exported(name: string) {
  const part = (await weekBehind())[name];
  assert.equal(typeof part, "function", `week-behind.mjs exports ${name}`);
  return part;
}

function temporary(t: TestContext): string {
  const folder = mkdtempSync(path.join(tmpdir(), "week-behind-"));
  t.after(() => removeTemp(folder));
  return folder;
}

type Seen = { story: boolean; session: boolean; kept: number | undefined; said: string[] };
const nothingYet = { story: false, session: false, kept: undefined as number | undefined, texts: [] as string[] };

test("1.54 · a page text saying something could not be read or refreshed, cannot be reached or went wrong is kept once, after it has left the screen, and other status texts are not", async () => {
  const addLook = await exported("addLook");
  const failures = ["The sessions could not be read", "This map COULD NOT BE REFRESHED", "Something went wrong", "The library cannot be reached"];
  let seen: Seen = addLook(undefined, { ...nothingYet, texts: ["Loading the forest", failures[0], "Saved"] });
  assert.deepEqual(seen.said, [failures[0]]);
  seen = addLook(seen, { ...nothingYet, texts: [failures[0], failures[1], "12 stories"] });
  seen = addLook(seen, { ...nothingYet, texts: [failures[2], failures[3]] });
  seen = addLook(seen, nothingYet);
  assert.deepEqual(seen.said, failures);
});

test("1.54 · a story or session that showed at one look stays shown, and the reading kept is the latest a look gave", async () => {
  const addLook = await exported("addLook");
  const after = (seen: Seen | undefined, look: Partial<typeof nothingYet> & { story?: boolean; session?: boolean }): Seen => addLook(seen, { ...nothingYet, ...look });
  const state = ({ story, session, kept }: Seen) => [story, session, kept];
  let seen = after(undefined, {});
  assert.deepEqual(state(seen), [false, false, undefined]);
  seen = after(seen, { story: true, kept: 299_412 });
  assert.deepEqual(state(seen), [true, false, 299_412]);
  seen = after(seen, { session: true });
  assert.deepEqual(state(seen), [true, true, 299_412]);
  seen = after(seen, { kept: 300_000 });
  assert.deepEqual(state(seen), [true, true, 300_000]);
});

test("1.54 · an app was behind only when it kept a reading more than 10,000 lines before the newest", async () => {
  const wasBehind = await exported("wasBehind");
  assert.equal(wasBehind({ kept: 300_000, newest: 600_004 }), true);
  assert.equal(wasBehind({ kept: 300_000, newest: 310_001 }), true);
  assert.equal(wasBehind({ kept: 300_000, newest: 310_000 }), false);
  assert.equal(wasBehind({ kept: 600_004, newest: 600_004 }), false);
  assert.equal(wasBehind({ kept: undefined, newest: 600_004 }), false);
});

test("1.54 · the errors the app logged are its app.log entries whose first line it also wrote to stderr, whole, without their time, once each", async () => {
  const loggedErrors = await exported("loggedErrors");
  const at = (second: number, text: string) => `2026-12-29T09:00:0${second}.412Z ${text}\n`;
  const overflow = "page error: RangeError: Maximum call stack size exceeded\n    at readPage (page-reading.ts:40:3)\n    at draw (page.ts:12:1)";
  const dropped = "library: connection terminated unexpectedly";
  const log = at(0, "storytree 0.3 started") + at(1, overflow) + at(2, "backups: written") + at(3, dropped)
    + at(4, "closing the windows\nlibrary: still open") + at(5, dropped);
  const stderr = [
    "DevTools listening on ws://127.0.0.1:40123/devtools/browser/1",
    "[1229/090000.1:ERROR:bus.cc(407)] Failed to connect to the bus",
    overflow,
    "warning: backups: written late",
    dropped,
    "library: still open",
    dropped,
    "",
  ].join("\n");
  assert.deepEqual(loggedErrors({ log, stderr }), [overflow, dropped]);
  assert.deepEqual(loggedErrors({ log: "", stderr }), []);
});

test("1.54 · an app that did not quit when told to is an error saying so", async () => {
  assert.deepEqual(await problems({ hung: false }), []);
  const lines = await problems({ hung: true });
  assert.deepEqual(kinds(lines), ["error"], lines.join("\n"));
  assert.match(lines[0]!, /not quit/i);
});

function running(t: TestContext, script: string): ChildProcess {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const child = spawn(process.execPath, ["-e", script], { env, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => void child.kill("SIGKILL"));
  return child;
}

test("1.54 · an app that had already ended by itself is given with its exit code, and did not hang", { timeout: scaled(30_000) }, async (t) => {
  const endApp = await exported("endApp");
  const child = running(t, "process.exit(3)");
  await once(child, "exit");
  const result = await endApp(child, { quitMs: scaled(2_000) });
  assert.deepEqual(result.ended, { code: 3, signal: null });
  assert.equal(result.hung, false);
});

const QUITS = 'process.on("SIGTERM", () => process.exit(7)); setInterval(() => {}, 1000); console.log("ready")';
const STAYS = 'process.on("SIGTERM", () => console.log("told")); setInterval(() => {}, 1000); console.log("ready")';
const SIGNALS = {
  skip: process.platform === "win32" && "platform:win32: Windows delivers no SIGTERM to a process",
  timeout: scaled(60_000),
};

test("1.54 · an app is ended by SIGTERM, one still there after its time to quit is killed and hung, and one a signal had ended is given with that signal", SIGNALS, async (t) => {
  const endApp = await exported("endApp");

  const killed = running(t, 'process.kill(process.pid, "SIGKILL")');
  await once(killed, "exit");
  const already = await endApp(killed, { quitMs: scaled(2_000) });
  assert.deepEqual(already.ended, { code: null, signal: "SIGKILL" });
  assert.equal(already.hung, false);

  const quits = running(t, QUITS);
  await once(quits.stdout!, "data");
  const quit = await endApp(quits, { quitMs: scaled(20_000), wait: () => new Promise<void>(() => {}) });
  assert.equal(quit.ended, undefined);
  assert.equal(quit.hung, false);
  assert.equal(quits.exitCode, 7, "it was sent SIGTERM and had ended when the answer came");

  const stays = running(t, STAYS);
  const says = talking(stays);
  assert.equal(await says(), "ready");
  const asked: number[] = [];
  let heard: string | undefined;
  const hung = await endApp(stays, {
    quitMs: 4_321,
    wait: async (ms: number) => {
      asked.push(ms);
      heard = await says();
    },
  });
  assert.deepEqual(asked, [4_321], "the wait it was given is asked, once, for the time to quit");
  assert.equal(heard, "told", "it was told to quit and was still there when its time ran out");
  assert.equal(hung.ended, undefined);
  assert.equal(hung.hung, true);
  assert.equal(stays.signalCode, "SIGKILL", "it was killed and had ended when the answer came");
});

test("1.54 · given no wait, an app that quits within its time to quit is not hung, and one that ignores SIGTERM is killed and hung", SIGNALS, async (t) => {
  const endApp = await exported("endApp");

  const quits = running(t, QUITS);
  await once(quits.stdout!, "data");
  assert.deepEqual(await endApp(quits, { quitMs: scaled(20_000) }), { ended: undefined, hung: false });
  assert.equal(quits.exitCode, 7);

  const stays = running(t, STAYS);
  await once(stays.stdout!, "data");
  assert.deepEqual(await endApp(stays, { quitMs: 50 }), { ended: undefined, hung: true });
  assert.equal(stays.signalCode, "SIGKILL");
});

test("1.56 · what a run saw is kept in the folder, made if missing: every output, the memory readings and the app's logs", async (t) => {
  const keepSeen = await exported("keepSeen");
  const root = temporary(t);
  const home = path.join(root, "home");
  mkdirSync(home);
  const log = "2026-12-29T09:00:01.412Z storytree 0.3 started\n";
  const older = "2026-12-29T08:59:59.000Z page error: the sessions could not be read\n";
  writeFileSync(path.join(home, "app.log"), log);
  writeFileSync(path.join(home, "app.log.1"), older);
  const memory = { limitMb: 1_640, first: { peakMb: 1_266, at: 4_200, split: { browser: 400, renderer: 866 }, readings: [{ at: 0, totalMb: 90, split: { browser: 90 } }] }, second: { peakMb: 1_331 } };
  const outputs = ["DevTools listening on ws://127.0.0.1:40123\n", "library: connection terminated unexpectedly\n"];
  const folder = path.join(root, "results", "week-behind");

  await keepSeen(folder, { home, outputs, memory });
  const kept = (file: string) => readFileSync(path.join(folder, file), "utf8");
  const output = kept("output.txt");
  assert.ok(output.includes(outputs[0]!) && output.includes(outputs[1]!), output);
  assert.ok(output.indexOf(outputs[0]!) < output.indexOf(outputs[1]!), output);
  assert.deepEqual(JSON.parse(kept("memory.json")), memory);
  assert.equal(kept("app.log"), log);
  assert.equal(kept("app.log.1"), older);

  const bare = path.join(root, "bare-home");
  mkdirSync(bare);
  const second = path.join(root, "second");
  await keepSeen(second, { home: bare, outputs, memory });
  assert.deepEqual(readdirSync(second).sort(), ["memory.json", "output.txt"]);
});

const HOLDER = `
const held = Buffer.alloc(Number(process.argv[1]) * 1048576, 1);
process.stdin.on("end", () => process.exit(held[0] - 1)).resume();
console.log(process.pid);
`;

const APP = `
const { spawn } = require("node:child_process");
const held = Buffer.alloc(64 * 1048576, 1);
const HOLDER = ${JSON.stringify(HOLDER)};
let child;
const network = spawn(process.execPath, ["-e", HOLDER, "48", "--type=utility", "--utility-sub-type=network.mojom.NetworkService"], { stdio: ["pipe", "pipe", "inherit"] });
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const [command, mb] = line.split(" ");
  if (command === "take") {
    child = spawn("sh", ["-c", '"$0" -e "$1" "$2" $FLAGS; :', process.execPath, HOLDER, mb], { env: { ...process.env, FLAGS: "--type=renderer" }, stdio: ["pipe", "pipe", "inherit"] });
    child.stdout.once("data", (pid) => console.log(child.pid + " " + String(pid).trim()));
    child.on("close", () => console.log("given"));
  }
  if (command === "give") child.stdin.end();
  if (command === "churn") {
    let left = 100;
    const next = () => (left-- > 0 ? spawn("true").on("exit", next) : console.log("churned"));
    next();
  }
}).on("close", () => process.exit(held[0] - 1));
network.stdout.once("data", (pid) => console.log(String(pid).trim()));
`;

const DATABASE = `
import mmap, os, sys
shared = mmap.mmap(-1, 320 * 1048576)
for at in range(0, len(shared), 4096):
    shared[at] = 1
read, write = os.pipe()
backends = []
for _ in range(2):
    pid = os.fork()
    if pid == 0:
        for at in range(0, len(shared), 4096):
            shared[at]
        os.write(write, b"x")
        sys.stdin.buffer.read()
        os._exit(0)
    backends.append(pid)
if os.fork() == 0:
    os._exit(0)
touched = 0
while touched < 2:
    touched += len(os.read(read, 2 - touched))
print(os.getpid(), *backends, flush=True)
sys.stdin.buffer.read()
`;

function talking(child: ChildProcess) {
  const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
  return async () => {
    const { value, done } = await lines.next();
    assert.equal(done, false, `the process ${child.spawnargs[0]} ended before it answered`);
    return value as string;
  };
}

function smaps(pid: number, field: "Pss" | "Rss"): number {
  const read = new RegExp(`^${field}:\\s+(\\d+) kB`, "m").exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"));
  return Number(read![1]) / 1024;
}

const total = (pids: number[], field: "Pss" | "Rss") => pids.reduce((sum, pid) => sum + smaps(pid, field), 0);

test("1.55 · the peak is the most the app's process tree and its detached database's held together at one moment, shared memory counted once, and what ends later does not lower it", {
  skip: process.platform !== "linux" && "platform:linux: the reading comes from /proc",
  timeout: scaled(60_000),
}, async (t) => {
  const { appMemory } = await weekBehind();
  const pgdata = mkdtempSync(path.join(tmpdir(), "week-behind-pgdata-"));
  type Reading = { at: number; totalMb: number; split: Record<string, number> };
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const app = spawn(process.execPath, ["-e", APP], { env, stdio: ["pipe", "pipe", "inherit"] });
  let database: ChildProcess | undefined;
  let sampler: { readings: Reading[]; stop(): Promise<{ peakMb: number; at: number; split: Record<string, number>; readings: Reading[] }> } | undefined;
  t.after(async () => {
    app.stdin.end();
    database?.stdin!.end();
    await sampler?.stop();
    await removeTemp(pgdata);
  });
  const fromApp = talking(app);
  const tell = (line: string) => app.stdin.write(`${line}\n`);
  const network = Number(await fromApp());

  sampler = appMemory({ pid: app.pid, pgdata, everyMs: 25 });
  const live = sampler!.readings;
  assert.ok(Array.isArray(live), "appMemory gives its readings as they come");
  const held = async () => {
    const from = live.length;
    await waitUntil(() => live.length >= from + 2, 10_000, "two more readings of the app's memory");
  };
  await held();

  database = spawn("python3", ["-I", "-c", DATABASE], { detached: true, stdio: ["pipe", "pipe", "inherit"] });
  const databasePids = (await talking(database)()).split(" ").map(Number);
  writeFileSync(path.join(pgdata, "postmaster.pid"), `${databasePids[0]}\n${pgdata}\n1735459200\n5432\n`);
  tell("take 128");
  const childPids = (await fromApp()).split(" ").map(Number);
  const together = [app.pid!, network, ...childPids, ...databasePids];
  const expected = total(together, "Pss");
  const databaseHeld = total(databasePids, "Pss");
  const perKind: [string, number][] = [["browser", smaps(app.pid!, "Pss")], ["renderer", smaps(childPids[1]!, "Pss")], ["utility NetworkService", smaps(network, "Pss")], ["postgres", databaseHeld]];
  const countedPerProcess = total(together, "Rss");
  await held();
  tell("give");
  assert.equal(await fromApp(), "given");

  tell("take 96");
  await fromApp();
  await held();
  tell("give");
  assert.equal(await fromApp(), "given");
  tell("churn");
  assert.equal(await fromApp(), "churned");
  const databaseGone = once(database, "exit");
  database.stdin!.end();
  await databaseGone;
  await held();

  const reading = await sampler!.stop();
  sampler = undefined;
  assert.ok(countedPerProcess - expected > 300, `the fixture shares too little to tell a shared page counted once: ${countedPerProcess} MB against ${expected} MB`);
  assert.ok(Math.abs(reading.peakMb - expected) <= 40, `peak ${reading.peakMb} MB, when the processes held ${expected} MB together`);
  const split = Object.values(reading.split);
  const splitTotal = split.reduce((sum, mb) => sum + mb, 0);
  assert.ok(Math.abs(splitTotal - reading.peakMb) <= 3, `the split ${JSON.stringify(reading.split)} does not add to the peak ${reading.peakMb} MB`);
  assert.deepEqual(Object.keys(reading.split).sort(), ["browser", "postgres", "renderer", "sh", "utility NetworkService"]);
  for (const [kind, mb] of perKind) assert.ok(Math.abs(reading.split[kind]! - mb) <= 30, `${kind} is given ${reading.split[kind]} MB, when it held ${mb} MB`);

  const readings = reading.readings;
  assert.deepEqual(readings, live);
  assert.ok(readings.every((one, n) => n === 0 || one.at > readings[n - 1]!.at), `the times do not rise: ${readings.map((one) => one.at).join(", ")}`);
  for (const one of readings) {
    const parts = Object.values(one.split).reduce((sum, mb) => sum + mb, 0);
    assert.ok(Math.abs(parts - one.totalMb) <= 1, `a reading's split does not add to its total: ${JSON.stringify(one)}`);
  }
  assert.equal(Math.max(...readings.map((one) => one.totalMb)), reading.peakMb);
  const top = readings.find((one) => one.totalMb === reading.peakMb)!;
  assert.deepEqual({ at: top.at, split: top.split }, { at: reading.at, split: reading.split });
  for (const [when, one] of [["first", readings[0]!], ["last", readings.at(-1)!]] as const) {
    assert.ok(one.totalMb < reading.peakMb - 300, `the ${when} reading holds ${one.totalMb} MB, against a peak of ${reading.peakMb} MB`);
  }
});

const workflows = new URL("../../../.github/workflows/", import.meta.url);
const NIGHTLY = "week-behind-nightly.yml";
const starts = (file: string) => [...readFileSync(new URL(file, workflows), "utf8").matchAll(/^[ \t]*- cron:[ \t]*["']([^"']+)["']/gm)].map((match) => match[1]!);

function nightly(): string {
  assert.ok(existsSync(new URL(NIGHTLY, workflows)), `.github/workflows/${NIGHTLY} is missing`);
  return readFileSync(new URL(NIGHTLY, workflows), "utf8").replace(/\r\n/g, "\n").replace(/^[ \t]*#.*\n/gm, "");
}

test("1.56 · the week-behind check runs daily at 02:47 UTC, when no other workflow starts, and by hand, read-only", () => {
  const workflow = nightly();
  assert.deepEqual(starts(NIGHTLY), ["47 2 * * *"]);
  const others = readdirSync(workflows).filter((file) => file !== NIGHTLY && /\.ya?ml$/.test(file)).flatMap(starts);
  assert.ok(others.length >= 3, `the other nightlies' schedules were not read: ${others.join(", ")}`);
  assert.deepEqual(others.filter((cron) => cron.split(/\s+/).slice(0, 2).join(" ") === "47 2"), []);
  const triggers = /^on:\n((?: .*\n|\n)+)/m.exec(workflow)?.[1] ?? "";
  assert.deepEqual([...triggers.matchAll(/^  ([\w-]+):/gm)].map((match) => match[1]).sort(), ["schedule", "workflow_dispatch"]);
  assert.match(workflow, /^permissions:\n  contents: read\n(?!  )/m);
  assert.doesNotMatch(workflow, /:\s*write\b|write-all/);
});

test("1.56 · one time-limited job builds the desktop app from the ref it was started on, runs the check under xvfb-run and keeps the check's folder when it fails", () => {
  const workflow = nightly();
  const jobs = workflow.slice(workflow.indexOf("\njobs:\n") + "\njobs:\n".length);
  assert.equal([...jobs.matchAll(/^  [\w-]+:\s*$/gm)].length, 1, "one job");
  assert.match(jobs, /^    timeout-minutes: [1-9]\d*$/m);
  assert.doesNotMatch(workflow, /continue-on-error|\|\| true/);

  const steps = jobs.split(/^      - /m).slice(1);
  const step = (what: string, found: RegExp) => {
    const at = steps.findIndex((text) => found.test(text));
    assert.notEqual(at, -1, `no step ${what}`);
    return { at, text: steps[at]! };
  };
  const checkout = step("checks out the repository", /uses: actions\/checkout@/);
  for (const [, ref] of checkout.text.matchAll(/^[ \t]*ref:[ \t]*(\S.*)$/gm)) assert.match(ref!.trimEnd(), /^\$\{\{ github\.(ref|ref_name|sha) \}\}$/);
  const build = step("builds the desktop app", /pnpm --filter @storytree\/desktop (run )?build/);
  const check = step("runs the check under xvfb-run", /xvfb-run .*apps\/desktop\/check-week-behind\.mjs/);
  assert.ok(checkout.at < build.at && build.at < check.at, "checkout, then build, then check");
  const upload = step("uploads an artifact", /uses: actions\/upload-artifact@/);
  assert.ok(upload.at > check.at, "the upload follows the check");
  assert.match(upload.text, /^[ \t]*if: (\$\{\{ )?(failure|always)\(\)/m);
  const folder = /^[ \t]*path:[ \t]*(\S.*)$/m.exec(upload.text)?.[1]?.trimEnd();
  assert.ok(folder, "the upload names the folder it keeps");
  assert.ok(check.text.includes(folder), `the check is not given ${folder}, the folder the upload keeps`);
  if (/(^|\/)\./.test(folder)) assert.match(upload.text, /include-hidden-files: true/);
});
