import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { scaled } from "@storytree/test-waits";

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

async function problems(seen: Partial<typeof healthy>): Promise<string[]> {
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
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const [command, mb] = line.split(" ");
  if (command === "take") {
    child = spawn("sh", ["-c", '"$0" -e "$1" "$2"; :', process.execPath, HOLDER, mb], { stdio: ["pipe", "pipe", "inherit"] });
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
console.log("ready");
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
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const app = spawn(process.execPath, ["-e", APP], { env, stdio: ["pipe", "pipe", "inherit"] });
  let database: ChildProcess | undefined;
  let sampler: { stop(): Promise<{ peakMb: number; split: Record<string, number>; readings: unknown[] }> } | undefined;
  t.after(async () => {
    app.stdin.end();
    database?.stdin!.end();
    await sampler?.stop();
    rmSync(pgdata, { recursive: true, force: true });
  });
  const fromApp = talking(app);
  const tell = (line: string) => app.stdin.write(`${line}\n`);
  const held = () => pause(scaled(800));
  assert.equal(await fromApp(), "ready");

  sampler = appMemory({ pid: app.pid, pgdata, everyMs: 25 });
  await held();

  database = spawn("python3", ["-I", "-c", DATABASE], { detached: true, stdio: ["pipe", "pipe", "inherit"] });
  const databasePids = (await talking(database)()).split(" ").map(Number);
  writeFileSync(path.join(pgdata, "postmaster.pid"), `${databasePids[0]}\n${pgdata}\n1735459200\n5432\n`);
  tell("take 128");
  const childPids = (await fromApp()).split(" ").map(Number);
  const together = [app.pid!, ...childPids, ...databasePids];
  const expected = total(together, "Pss");
  const databaseHeld = total(databasePids, "Pss");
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
  assert.ok(split.some((mb) => Math.abs(mb - databaseHeld) <= 30), `no kind holds the database's ${databaseHeld} MB at the peak: ${JSON.stringify(reading.split)}`);
  assert.ok(Array.isArray(reading.readings) && reading.readings.length >= 4, `readings over time: ${JSON.stringify(reading.readings)}`);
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
