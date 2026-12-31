import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { WAIT_LIMIT_MS } from "./heavy-lock.mjs";
import { reach } from "./reach.mjs";
import { checkout as gitCheckout, removeTemp, storytree as checkout } from "./testing.mjs";
import { refuseStaleFactory } from "./verbs.mjs";
import { contractHealth } from "@storytree/contract-health";
import { workRecords } from "@storytree/work-records";

const FORCE_EXIT_AFTER_MS = 5000;
process.env.CAPTURE_CHANNEL ??= "chrome";
after(() => { setTimeout(() => process.exit(), FORCE_EXIT_AFTER_MS).unref(); });

const { CATALOGUE } = await reach(checkout, "@storytree/map-renderer/actions");
const { openActivityLog } = await reach(checkout, "@storytree/session-management");
const { scaled, waitUntil } = await reach(checkout, "@storytree/test-waits", ["@storytree/base-dev-loop"]);
const { connect } = await reach(checkout, "@storytree/library");
const { leasesPool, queueOf } = await reach(checkout, "@storytree/leases", ["@storytree/session-management"]);

function configureLeaseHome(home, raw = process.env.STORYTREE_TEST_PG_URL) {
  assert.ok(raw, "run through `pnpm test`, which provides the test Postgres");
  const url = new URL(raw);
  const PGPASSWORD = decodeURIComponent(url.password);
  url.password = "";
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: url.href } }));
  return { PGPASSWORD };
}

async function leaseReader(t, home) {
  const server = await connect({ url: process.env.STORYTREE_TEST_PG_URL });
  const db = await leasesPool(server);
  const key = `heavy-runs:${hostname()}:${home}`;
  t.after(async () => {
    await db.query("DELETE FROM lease_tickets WHERE key = $1", [key]);
    await server.close();
  });
  return { tickets: () => queueOf(db, key) };
}

import { READ_PAGE, actionTable, alternate, checkoutCommit, closeApp, compareAction, comparedRows, compareTable, electronOf, exitCode, forStory, judge, judgedThis, lagHome, libraryAnswers, measureBuilds, newsStream, NotRun, performRound, roundDeadline, seededHome, seededNews, startMeasuring, sumProfiles, summary, thisSide, withAgainst, withSeededLibrary, appHome } from "./desktop-lag.mjs";

test("8.39 pnpm lag:desktop's Electron launcher comes from the checkout's own playwright-core, launchable", async () => {
  assert.equal(typeof (await electronOf(checkout))?.launch, "function");
});

test("8.39 pnpm lag:desktop takes _electron from the checkout's playwright-core whether the name comes as the module's own or as its CommonJS default's", async (t) => {
  const held = process.env.STORYTREE_CHECKOUT;
  delete process.env.STORYTREE_CHECKOUT;
  t.after(() => { if (held !== undefined) process.env.STORYTREE_CHECKOUT = held; });
  for (const [type, source, from] of [
    ["module", 'export const _electron = { from: "the module" };\n', "the module"],
    ["commonjs", 'const api = { _electron: { from: "the default" } };\nmodule.exports = api;\n', "the default"],
  ]) {
    const folder = mkdtempSync(path.join(tmpdir(), "lag-playwright-"));
    t.after(() => removeTemp(folder));
    for (const [name, kind, text] of [[path.join("@storytree", "map-renderer"), "commonjs", ""], ["playwright-core", type, source]]) {
      const at = path.join(folder, "node_modules", name);
      mkdirSync(at, { recursive: true });
      writeFileSync(path.join(at, "package.json"), JSON.stringify({ name: name.replaceAll(path.sep, "/"), type: kind, main: "index.js" }));
      writeFileSync(path.join(at, "index.js"), text);
    }
    assert.deepEqual(await electronOf(folder), { from });
  }
});

test("8.3 pnpm lag:desktop --home starts cold on a new home and warm on one an earlier run left", async () => {
  const from = mkdtempSync(path.join(tmpdir(), "lag-home-from-"));
  const home = path.join(mkdtempSync(path.join(tmpdir(), "lag-home-")), "run");
  try {
    writeFileSync(path.join(from, "settings.json"), '{"library":"cloud"}');
    writeFileSync(path.join(from, "auth.json"), '{"postgres":{"key":"synthetic"}}', { mode: 0o600 });
    const cold = lagHome({ home, homeFrom: from });
    assert.deepEqual(cold, { home, warm: false });
    assert.equal(readFileSync(path.join(home, "settings.json"), "utf8"), '{"library":"cloud"}');
    const auth = path.join(home, "auth.json");
    assert.equal(readFileSync(auth, "utf8"), '{"postgres":{"key":"synthetic"}}');
    if (process.platform !== "win32") assert.equal(statSync(auth).mode & 0o777, 0o600);
    mkdirSync(path.join(home, "electron"));
    writeFileSync(path.join(home, "settings.json"), '{"library":"kept"}');
    assert.deepEqual(lagHome({ home, homeFrom: from }), { home, warm: true });
    assert.equal(readFileSync(path.join(home, "settings.json"), "utf8"), '{"library":"kept"}');
  } finally {
    await removeTemp(from);
    await removeTemp(path.dirname(home));
  }
});

test("8.2 pnpm lag:desktop analysis preserves the measured CPU intervals and their function attribution", async () => {
  const out = mkdtempSync(path.join(tmpdir(), "lag-profile-"));
  try {
    copyFileSync(new URL("./testing/runtime.cpuprofile", import.meta.url), path.join(out, "renderer.cpuprofile"));
    writeFileSync(path.join(out, "result.json"), JSON.stringify({ state: "CPU-only fixture: desktop metrics unmeasured", readyMs: 0, marks: [], ipc: [], ev: [], loaf: [], lag: [], mem: {} }));
    const report = summary(out);
    const cli = execFileSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./desktop-lag.mjs", import.meta.url)), "--analyze", out], {
      cwd: checkout, encoding: "utf8", timeout: 30_000,
    });
    assert.equal(cli.trimEnd(), report);
    assert.match(report, /CPU profile: 122 ms\n/);
    const [self, inclusive] = report.split("Top self:\n")[1].split("\nTop inclusive:\n");
    assert.match(self, /^ +14 measuredWork \[eval1\]:9$/m);
    assert.match(inclusive, /^ +101 measuredWork \[eval1\]:9$/m);
  } finally {
    await removeTemp(out);
  }
});

test("8.22 storytree's command line mounts this plugin's lag instruments, each running its script with the words given after --, and a run that fails is refused with its exit", async () => {
  const { standIn } = await reach(checkout, "@storytree/plugin-loader", ["@storytree/base-dev-loop"]);
  const factory = fileURLToPath(new URL("../../..", import.meta.url));
  const composition = standIn({ parts: [], owners: [], graph: {} }, "verbs", { folder: factory, plugins: { "micks-dev-loop": "micks-dev-loop" } });
  assert.deepEqual(composition.failed, {});
  const family = composition.parts.flat().find(({ name }) => name === "lag-instruments");
  assert.deepEqual(family.verbs.map(({ command }) => command.name), ["reads", "desktop", "box", "tailscale"]);
  const verb = (name) => family.verbs.find(({ command }) => command.name === name);
  const out = mkdtempSync(path.join(tmpdir(), "lag-verb-"));
  try {
    copyFileSync(new URL("./testing/runtime.cpuprofile", import.meta.url), path.join(out, "renderer.cpuprofile"));
    writeFileSync(path.join(out, "result.json"), JSON.stringify({ state: "CPU-only fixture: desktop metrics unmeasured", readyMs: 0, marks: [], ipc: [], ev: [], loaf: [], lag: [], mem: {} }));
    assert.deepEqual(await verb("desktop").act({ args: ["--analyze", out] }, { folder: checkout }), { text: "" });
  } finally {
    await removeTemp(out);
  }
  await assert.rejects(verb("box").act({ args: ["no-such-verb"] }, { folder: checkout }), /pnpm lag:box exited 1/);
});

test("8.41 pnpm lag:desktop refuses to measure from a factory checkout behind origin/main, saying how far behind and how to bring it to main", (t) => {
  const origin = gitCheckout(t);
  const clone = mkdtempSync(path.join(tmpdir(), "lag-factory-"));
  t.after(() => removeTemp(clone));
  execFileSync("git", ["clone", "-q", "--", origin.root, clone], { stdio: "pipe" });
  assert.equal(refuseStaleFactory(clone, []), undefined);
  origin.write("plugin.mjs", "fixed\n");
  origin.git("add", "-A");
  origin.git("commit", "-qm", "the fix");
  assert.throws(() => refuseStaleFactory(clone, ["--action", "idle"]), (error) => /1 commit behind origin\/main/.test(error.message) && /merge --ff-only origin\/main/.test(error.message));
  assert.equal(refuseStaleFactory(clone, ["--analyze", clone]), undefined);
  assert.equal(refuseStaleFactory(clone, ["--help"]), undefined);
  execFileSync("git", ["merge", "-q", "--ff-only", "origin/main"], { cwd: clone, stdio: "pipe" });
  assert.equal(refuseStaleFactory(clone, []), undefined);
  execFileSync("git", ["remote", "set-url", "origin", path.join(clone, "no-such-origin")], { cwd: clone, stdio: "pipe" });
  const warned = [];
  assert.equal(refuseStaleFactory(clone, [], (line) => warned.push(line)), undefined);
  assert.match(warned.join("\n"),/could not tell whether the factory checkout .* is behind origin\/main/);
});

test("8.4 pnpm lag:desktop judges each named action's recorded rounds against its budget, in one table, and an action it could not perform reads NOT RUN in the table and the exit code", async () => {
  const budget = { responseMs: 100, frameMs: 50, settledMs: 1000 };
  const round = (fields) => ({ inputs: 2, response: 40, frames: [], settled: 300, ipc: { "storytree:projectTree": 1 }, ...fields });
  const quick = { name: "open-fewest-island", size: "standard", budget, rounds: [round({}), round({ response: 60, ipc: {} }), round({ response: null })] };
  assert.deepEqual(judge(quick), { name: "open-fewest-island", size: "standard", rounds: 3, response: { median: 40, worst: 60 }, longestFrame: 0,
    settled: { median: 300, worst: 300 }, ipc: 1, verdict: { response: "within", smooth: "within", settled: "within" } });
  const slow = { name: "open-named-island", size: "large", budget, rounds: [round({ response: 140, frames: [{ duration: 180, scripts: ["FrameRequestCallback/render"] }], settled: 1400 }), round({})] };
  assert.deepEqual(judge(slow).verdict, { response: "missed", smooth: "missed", settled: "missed" });
  assert.equal(judge({ ...slow, rounds: [round({ settled: 1400, progressAt: 30, progressHeld: true })] }).verdict.settled, "within");
  assert.equal(judge({ ...slow, rounds: [round({ settled: 1400, progressAt: 300, progressHeld: true })] }).verdict.settled, "missed");
  assert.equal(judge({ ...slow, rounds: [round({ settled: 1400, progressAt: 30, progressHeld: false })] }).verdict.settled, "missed");
  const idle = judge({ name: "idle", budget, rounds: [round({ inputs: 0, response: null, settled: null })] });
  assert.deepEqual([idle.response, idle.settled, idle.verdict], [undefined, undefined, { response: "n/a", smooth: "within", settled: "n/a" }]);
  const missing = { name: "open-library-note", size: "large", budget, rounds: [], notRun: "a Library note is not in view" };
  assert.deepEqual(judge(missing), { name: "open-library-note", size: "large", rounds: 0, notRun: "a Library note is not in view" });

  const rows = [quick, slow, missing].map(judge);
  const table = actionTable(rows).split("\n");
  assert.equal(table.length, 4, "a header and a row per action");
  assert.match(table[0], /^action\s+size\s+rounds\s/);
  assert.match(table[1], /^open-fewest-island\s+standard\s+3\s+40 \/ 60 ms\s+none over 50\s+300 \/ 300 ms\s+1\s+within\s+within\s+within$/);
  assert.match(table[2], /^open-named-island\s+large\s+2\s+40 \/ 140 ms\s+180 ms\s+300 \/ 1400 ms\s+1\s+missed\s+missed\s+missed$/);
  assert.match(table[3], /^open-library-note\s+large\s+0\s+NOT RUN: a Library note is not in view$/);
  assert.equal(exitCode(rows), 3);
  assert.equal(exitCode([quick, slow].map(judge)), 0, "a missed budget is reported, not a failed run");

  const out = mkdtempSync(path.join(tmpdir(), "lag-actions-"));
  try {
    writeFileSync(path.join(out, "result.json"), JSON.stringify({ state: "ready", readyMs: 0, marks: [], actions: [quick, slow, missing], ipc: [], ev: [], loaf: [], lag: [], mem: {} }));
    assert.ok(summary(out).startsWith(`${actionTable(rows)}\n`));
  } finally {
    await removeTemp(out);
  }
});

test("8.6 pnpm lag:desktop starts the app on a home naming the seeded library, its password readable by the user alone, and prints one table across the sizes it ran", async (t) => {
  const home = seededHome(["postgres://storytree", "s%40cret@127.0.0.1:54321/postgres"].join(":"));
  const out = mkdtempSync(path.join(tmpdir(), "lag-sizes-"));
  t.after(() => removeTemp(home));
  try {
    assert.deepEqual(JSON.parse(readFileSync(path.join(home, "settings.json"), "utf8")), { library: { location: "postgres", address: "postgres://storytree@127.0.0.1:54321/postgres" } });
    const auth = path.join(home, "auth.json");
    assert.deepEqual(JSON.parse(readFileSync(auth, "utf8")), { postgres: { key: "s@cret" } });
    if (process.platform !== "win32") assert.equal(statSync(auth).mode & 0o777, 0o600);

    const budget = { responseMs: 100, frameMs: 50, settledMs: 1000 };
    const round = (settled) => ({ inputs: 1, response: 40, frames: [], settled, ipc: { projectTree: 1 } });
    for (const [size, settled] of [["standard", 300], ["large", 1400]]) {
      mkdirSync(path.join(out, size));
      writeFileSync(path.join(out, size, "result.json"), JSON.stringify({ state: "ready", readyMs: 0, size, marks: [], actions: [{ name: "open-named-island", size, budget, rounds: [round(settled)] }], ipc: [], ev: [], loaf: [], lag: [], mem: {} }));
    }
    const table = summary(out).split("\n\n")[0].split("\n");
    assert.equal(table.length, 3, "a header and a row per size");
    assert.match(table[1], /^open-named-island\s+standard\s+1\s.*300 \/ 300 ms.*within$/);
    assert.match(table[2], /^open-named-island\s+large\s+1\s.*1400 \/ 1400 ms.*missed$/);
  } finally {
    await removeTemp(home);
    await removeTemp(out);
  }
});

test("8.6 pnpm lag:desktop by default starts the app under Electron, giving the launcher the built app, the seeded project and a home naming the seeded library", async (t) => {
  const base = mkdtempSync(path.join(tmpdir(), "lag-launch-"));
  t.after(() => removeTemp(base));
  const home = path.join(base, "home"), temp = path.join(base, "temp"), app = path.join(base, "app");
  for (const folder of [home, temp, path.join(app, "dist")]) mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(app, "dist", "main.cjs"), "");
  const { PGPASSWORD } = configureLeaseHome(home);
  const launched = path.join(base, "launched.json"), recorder = path.join(base, "record-launch.mjs"), electron = path.join(base, "electron");
  writeFileSync(recorder, `import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { reach } from ${JSON.stringify(new URL("./reach.mjs", import.meta.url).href)};
const playwright = await reach(process.env.STORYTREE_CHECKOUT, "playwright-core", ["@storytree/map-renderer"]);
(playwright._electron ?? playwright.default._electron).launch = async ({ executablePath, args, env }) => {
  writeFileSync(${JSON.stringify(launched)}, JSON.stringify({ executablePath, args, settings: JSON.parse(readFileSync(path.join(env.STORYTREE_HOME, "settings.json"), "utf8")) }));
  throw new Error("launch recorded, no Electron started");
};
`);
  const { STORYTREE_HEAVY_LOCK_HOLDER: _holder, APP_DIR: _app, ELECTRON_ARGS: _args, ...env } = process.env;
  const run = spawn(process.execPath, ["--import", "tsx", "--import", pathToFileURL(recorder).href, fileURLToPath(new URL("./desktop-lag.mjs", import.meta.url)), "--sizes", "standard", "--out", path.join(base, "out")], {
    cwd: checkout, env: { ...env, STORYTREE_HOME: home, PGPASSWORD, TMPDIR: temp, TMP: temp, TEMP: temp, APP_DIR: app, ELECTRON_EXE: electron }, stdio: ["ignore", "pipe", "pipe"], timeout: 120_000,
  });
  let said = "";
  for (const stream of [run.stdout, run.stderr]) stream.on("data", (data) => { said += data; });
  const code = await new Promise((done) => run.on("close", done));
  assert.ok(existsSync(launched), `the Electron launcher was reached: ${said}`);
  const address = new URL(process.env.STORYTREE_TEST_PG_URL);
  address.password = "";
  assert.deepEqual(JSON.parse(readFileSync(launched, "utf8")), { executablePath: electron, args: [app, "--project", "lag-standard"], settings: { library: { location: "postgres", address: address.toString() } } });
  assert.equal(code, 1, said);
  assert.match(said, /^lag:desktop: launch recorded, no Electron started$/m);
});

test("8.61 · pnpm lag:desktop --chromium draws in software even when the environment asks captures for the graphics card", async (t) => {
  const base = mkdtempSync(path.join(tmpdir(), "lag-drawing-"));
  t.after(() => removeTemp(base));
  const home = path.join(base, "home"), temp = path.join(base, "temp");
  for (const folder of [home, temp]) mkdirSync(folder);
  const { PGPASSWORD } = configureLeaseHome(home);
  const launched = path.join(base, "launched.json"), standIn = path.join(base, "playwright.mjs");
  writeFileSync(standIn, `import { writeFileSync } from "node:fs";
export const chromium = {
  executablePath: () => "/nowhere/chrome",
  launch: async (options) => {
    writeFileSync(${JSON.stringify(launched)}, JSON.stringify(options));
    throw new Error("launch recorded, no browser started");
  },
};
`);
  const { STORYTREE_HEAVY_LOCK_HOLDER: _holder, ...env } = process.env;
  const run = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./desktop-lag.mjs", import.meta.url)), "--chromium", "--snapshot", "code-rows", "--out", path.join(base, "out")], {
    cwd: checkout, env: { ...env, STORYTREE_HOME: home, PGPASSWORD, TMPDIR: temp, TMP: temp, TEMP: temp, CAPTURE_PLAYWRIGHT: standIn, CAPTURE_GRAPHICS: "card" }, stdio: ["ignore", "pipe", "pipe"], timeout: 300_000,
  });
  let said = "";
  for (const stream of [run.stdout, run.stderr]) stream.on("data", (data) => { said += data; });
  await new Promise((done) => run.on("close", done));
  assert.ok(existsSync(launched), `the Chromium launcher was reached: ${said}`);
  const { args } = JSON.parse(readFileSync(launched, "utf8"));
  assert.deepEqual(args.filter((arg) => !["--no-sandbox", "--disable-dev-shm-usage"].includes(arg)).toSorted(),
    ["--enable-unsafe-swiftshader", "--in-process-gpu", "--use-angle=swiftshader-webgl", "--use-gl=angle"], said);
});

test("8.6 pnpm lag:desktop's Chromium page answers the Arcs board's start reads from the seeded library, not the stand-in bridge's empty defaults", async () => {
  const window = { from: "2026-10-28", to: "2026-11-04" };
  const reads = [];
  const library = {
    boardArcs: async (asked) => (reads.push(["boardArcs", asked]), [{ id: "arc_board" }]),
    closedArcs: async (asked) => (reads.push(["closedArcs", asked]), [{ id: "arc_closed" }]),
    prCutover: async () => (reads.push(["prCutover"]), { repository: "storytree-ai/storytree", from: 300 }),
    inherited: async () => (reads.push(["inherited"]), [{ id: "note_inherited" }]),
  };
  const storytree = { openProject: async (name) => (assert.equal(name, "lag"), library) };
  const seeded = await libraryAnswers({ storytree, project: "lag", openActivityLog: async () => ({ close: async () => {} }) });
  const { answers } = seeded;
  assert.deepEqual(await answers.boardArcs("lag", window), [{ id: "arc_board" }]);
  assert.deepEqual(await answers.closedArcs("lag", window), [{ id: "arc_closed" }]);
  assert.deepEqual(await answers.prCutover("lag"), { repository: "storytree-ai/storytree", from: 300 });
  assert.deepEqual(await answers.inherited("lag"), [{ id: "note_inherited" }]);
  assert.deepEqual(reads, [["boardArcs", window], ["closedArcs", window], ["prCutover"], ["inherited"]]);
  await seeded.close();
});

test("8.7 pnpm lag:desktop --against judges each action slower, the same or faster on both builds' medians, and prints a count that differs as its own finding", () => {
  const budget = { responseMs: 100, frameMs: 50, settledMs: 1000 };
  const round = (settled, ipc = { "storytree:projectTree": 1 }) => ({ inputs: 1, response: 40, frames: [], settled, ipc });
  const rounds = (values, ipc) => values.map((settled) => round(settled, ipc));
  const action = (name, values, ipc) => ({ name, size: "large", budget, rounds: rounds(values, ipc) });
  const against = action("open-most-island", [412, 431, 1290, 405, 420]);
  assert.deepEqual(compareAction(action("open-most-island", [425, 980, 418, 433, 409]), against),
    { name: "open-most-island", size: "large", rounds: 5, measure: "settled", against: 420, this: 425, difference: 5, verdict: "same", counts: [] });
  assert.equal(compareAction(action("open-most-island", [512, 531, 1390, 505, 520]), against).verdict, "slower");
  assert.equal(compareAction(against, action("open-most-island", [512, 531, 1390, 505, 520])).verdict, "faster");
  assert.equal(compareAction(action("open-library-note", [31, 30, 120, 28, 32]), action("open-library-note", [12, 10, 123, 27, 11])).verdict, "same");
  assert.equal(compareAction(action("library-and-back", [74, 75, 73]), action("library-and-back", [43, 44, 42])).verdict, "same");
  assert.equal(compareAction(action("close-panel", [460, 462, 458]), action("close-panel", [400, 401, 399])).verdict, "same");
  assert.equal(compareAction(action("close-panel", [135, 136, 134]), action("close-panel", [36, 35, 37])).verdict, "slower");
  const kept = (values) => action("open-app-kept", values);
  assert.equal(compareAction(kept([437, 451, 211, 208, 442]), kept([210, 439, 215, 207, 444])).verdict, "same");
  assert.equal(compareAction(kept([210, 439, 215, 207, 444]), kept([437, 451, 211, 208, 442])).verdict, "same");
  assert.equal(compareAction(kept([437, 451, 211, 442, 440]), kept([210, 439, 215, 207, 212])).verdict, "slower");
  const hover = (response) => ({ name: "hover-sweep", budget, rounds: [{ inputs: 9, response, frames: [], settled: null, ipc: {} }] });
  assert.deepEqual([compareAction(hover(90), hover(30)).measure, compareAction(hover(90), hover(30)).verdict], ["response", "slower"]);
  const idle = (duration) => ({ name: "idle", budget, rounds: [{ inputs: 0, response: null, frames: [{ duration, scripts: [] }], settled: null, ipc: {} }] });
  assert.deepEqual([compareAction(idle(60), idle(160)).measure, compareAction(idle(60), idle(160)).verdict], ["frames", "faster"]);

  const more = action("open-named-island", [300, 301, 299], { "storytree:projectTree": 1, "storytree:arcViews": 3, "storytree:changesSince": 2, "storytree:projectSelection": 1 });
  const fewer = action("open-named-island", [300, 302, 298], { "storytree:projectTree": 1, "storytree:arcViews": 1, "storytree:linesSince": 1 });
  assert.deepEqual(compareAction(more, fewer).counts, [{ channel: "arcViews", against: 1, this: 3 }]);
  assert.deepEqual(compareAction({ ...fewer, rounds: [], notRun: "no island \"x\" on the globe" }, fewer), { name: "open-named-island", size: "large", rounds: 0, notRun: "this build: no island \"x\" on the globe" });

  const rows = [compareAction(more, fewer), compareAction(action("open-most-island", [512, 531, 1390, 505, 520]), against)];
  const table = compareTable(rows).split("\n");
  assert.match(table[0], /^action\s+size\s+rounds\s+measure\s+against p50\s+this p50\s+difference\s+verdict$/);
  assert.match(table[1], /^open-named-island\s+large\s+3\s+settled\s+300 ms\s+300 ms\s+\+0 ms \(\+0%\)\s+same$/);
  assert.match(table[2], /^open-most-island\s+large\s+5\s+settled\s+420 ms\s+520 ms\s+\+100 ms \(\+24%\)\s+slower$/);
  assert.match(table.at(-1), /^count: open-named-island \(large\) arcViews 1 -> 3 per round$/);
});

test("8.8 pnpm lag:desktop --against performs each action's rounds on the two builds in turn, A, B, A, B, and one build's NOT RUN ends the action on both", async () => {
  const order = [];
  const side = (label, failOn) => ({
    mark: async () => {},
    perform: async (action) => {
      order.push(`${label}:${action.name}`);
      if (action.name === failOn) throw new NotRun(`${label} cannot`);
      return { label };
    },
  });
  const actions = [{ name: "one", budget: {} }, { name: "two", budget: {} }];
  const [ours, theirs] = await alternate(actions, 3, [side("A", undefined), side("B", "two")], { deadlineMs: () => 10_000 });
  assert.deepEqual(order, ["A:one", "B:one", "A:one", "B:one", "A:one", "B:one", "A:two", "B:two"]);
  assert.deepEqual(ours.map((done) => [done.name, done.rounds.length, done.notRun]), [["one", 3, undefined], ["two", 1, undefined]]);
  assert.deepEqual(theirs.map((done) => [done.name, done.rounds.length, done.notRun]), [["one", 3, undefined], ["two", 0, "B cannot"]]);
});

test("8.9 pnpm lag:desktop --against <ref> measures that ref in a throwaway worktree it installs and removes afterwards; --against <dir> uses the built app there", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "lag-ref-repo-"));
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "main");
    mkdirSync(path.join(repo, "apps", "desktop"), { recursive: true });
    writeFileSync(path.join(repo, "apps", "desktop", "marker"), "first");
    git("add", ".");
    git("-c", "user.name=lag", "-c", "user.email=lag@example.invalid", "commit", "-q", "-m", "first");
    const first = git("rev-parse", "HEAD");
    writeFileSync(path.join(repo, "apps", "desktop", "marker"), "second");
    git("-c", "user.name=lag", "-c", "user.email=lag@example.invalid", "commit", "-q", "-am", "second");

    const installed = [];
    const seen = await withAgainst(first, { root: repo, install: (tree) => (installed.push(tree), { ok: true }) }, async (appDir) => {
      assert.equal(readFileSync(path.join(appDir, "marker"), "utf8"), "first", "the ref's own files");
      assert.deepEqual(installed, [path.resolve(appDir, "..", "..")], "installed with the repo's provisioning before use");
      return appDir;
    });
    assert.equal(existsSync(seen), false, "the throwaway worktree is removed afterwards");
    assert.doesNotMatch(git("worktree", "list"), /lag-against/);
    await assert.rejects(withAgainst(first, { root: repo, install: () => ({ ok: false, code: 1 }) }, async () => {}), /could not install/);
    assert.doesNotMatch(git("worktree", "list"), /lag-against/);

    const dir = path.join(repo, "apps", "desktop");
    assert.equal(await withAgainst(dir, { root: repo, install: () => assert.fail("no install for a folder") }, async (appDir) => appDir), dir);
    assert.equal(existsSync(dir), true);
  } finally {
    await removeTemp(repo);
  }
});

test("8.30 pnpm lag:desktop --against logs the commit each side measured, and whether this checkout was dirty", async (t) => {
  const repo = mkdtempSync(path.join(tmpdir(), "lag-commit-repo-"));
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "main");
    mkdirSync(path.join(repo, "apps", "desktop"), { recursive: true });
    writeFileSync(path.join(repo, "apps", "desktop", "marker"), "first");
    git("add", ".");
    git("-c", "user.name=lag", "-c", "user.email=lag@example.invalid", "commit", "-q", "-m", "first");
    const head = git("rev-parse", "HEAD");
    assert.equal(checkoutCommit(repo), `${head} (clean)`);
    writeFileSync(path.join(repo, "apps", "desktop", "marker"), "edited");
    assert.equal(checkoutCommit(repo), `${head} (dirty)`, "an uncommitted edit reads dirty");
    assert.equal(thisSide(path.join(repo, "apps", "desktop")), `this ${repo} at ${head} (dirty)`, "this side names the checkout its app sits in");
    const outside = mkdtempSync(path.join(tmpdir(), "lag-commit-none-"));
    t.after(() => removeTemp(outside));
    assert.match(checkoutCommit(outside), /no commit/, "a folder outside git says so rather than failing the run");

    const lines = t.mock.method(console, "log", () => {});
    await withAgainst("main", { root: repo, install: () => ({ ok: true }) }, async () => {});
    const logged = lines.mock.calls.map((call) => call.arguments.join(" ")).join("\n");
    assert.match(logged, new RegExp(`against main \\(${head}\\) checked out in`), "the against ref's commit beside the ref");
  } finally {
    await removeTemp(repo);
  }
});

test("8.26 pnpm lag:desktop stopped by a signal removes its lag-against worktree, and a run's start removes lag-against folders a killed run left over a day ago", { skip: process.platform === "win32" && "platform:posix: Windows cannot send a catchable signal to another Node process" }, async (t) => {
  const repo = mkdtempSync(path.join(tmpdir(), "lag-stop-repo-"));
  const temp = mkdtempSync(path.join(tmpdir(), "lag-stop-temp-"));
  t.after(() => removeTemp(repo));
  t.after(() => removeTemp(temp));
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  mkdirSync(path.join(repo, "apps", "desktop"), { recursive: true });
  writeFileSync(path.join(repo, "apps", "desktop", "marker"), "first");
  git("add", ".");
  git("-c", "user.name=lag", "-c", "user.email=lag@example.invalid", "commit", "-q", "-m", "first");
  const against = (name) => readdirSync(temp).filter((entry) => entry.startsWith(name));

  const script = path.join(temp, "stopped-run.mjs");
  writeFileSync(script, `import { withAgainst } from ${JSON.stringify(new URL("./desktop-lag.mjs", import.meta.url).href)};
await withAgainst("main", { root: ${JSON.stringify(repo)}, install: () => ({ ok: true }) }, async (appDir) => {
  console.log("measuring", appDir);
  await new Promise(() => setInterval(() => {}, 1000));
});`);
  const child = spawn(process.execPath, ["--import", "tsx", script], { env: { ...process.env, TMPDIR: temp }, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  await new Promise((resolve, reject) => {
    child.stdout.on("data", (chunk) => String(chunk).includes("measuring") && resolve());
    child.once("exit", (code) => reject(new Error(`the run ended (${code}) before it measured`)));
  });
  assert.equal(against("lag-against-").length, 1, "the run made its folder");
  child.kill("SIGTERM");
  const [code] = await new Promise((resolve) => child.once("exit", (...ended) => resolve(ended)));
  assert.equal(code, 128 + 15, "a stopped run exits as SIGTERM ended it, not as a pass");
  assert.deepEqual(against("lag-against-"), [], "the stopped run's folder is gone");
  assert.doesNotMatch(git("worktree", "list"), /lag-against/, "and its worktree with it");

  const left = (name, ageMs) => {
    const folder = path.join(temp, name);
    mkdirSync(folder);
    git("worktree", "add", "-q", "--detach", path.join(folder, "checkout"), "main");
    const then = new Date(Date.now() - ageMs);
    utimesSync(folder, then, then);
    return folder;
  };
  const old = left("lag-against-old", 25 * 3_600_000);
  const recent = left("lag-against-recent", 3_600_000);
  const unrelated = path.join(temp, "lag-desktop-keep");
  mkdirSync(unrelated);
  utimesSync(unrelated, new Date(0), new Date(0));
  const listening = process.listenerCount("SIGTERM");
  await withAgainst("main", { root: repo, temp, install: () => ({ ok: true }) }, async () => assert.equal(process.listenerCount("SIGTERM"), listening + 1, "a run listens for its stop while it measures"));
  assert.equal(process.listenerCount("SIGTERM"), listening, "and stops listening once it has cleaned up");
  assert.equal(existsSync(old), false, "a folder left over a day ago is removed");
  assert.equal(existsSync(recent), true, "a folder under a day old may be a live run's, so it stays");
  assert.equal(existsSync(unrelated), true, "only lag-against folders are swept");
  const trees = git("worktree", "list");
  assert.doesNotMatch(trees, /lag-against-old/, "the removed folder's worktree is pruned");
  assert.match(trees, /lag-against-recent/);
});

test("8.27 pnpm lag:desktop stopped by a signal leaves no lag-desktop Postgres or home folder, and a seeded run's start removes the ones a killed run left over a day ago", { skip: process.platform === "win32" && "platform:posix: Windows cannot send a catchable signal to another Node process" }, async (t) => {
  const temp = mkdtempSync(path.join(tmpdir(), "lag-seeded-stop-"));
  t.after(() => removeTemp(temp));
  const left = (name, ageMs) => {
    const folder = path.join(temp, name);
    mkdirSync(folder);
    const then = new Date(Date.now() - ageMs);
    utimesSync(folder, then, then);
    return folder;
  };
  const oldPg = left("lag-desktop-pg-old", 25 * 3_600_000);
  const oldHome = left("lag-desktop-home-old", 25 * 3_600_000);
  const recentPg = left("lag-desktop-pg-recent", 3_600_000);
  const results = left("lag-desktop-2026-11-01T00-00-00-000Z", 25 * 3_600_000);
  const made = () => readdirSync(temp).filter((entry) => /^lag-desktop-(pg|home)-/.test(entry) && !/-(old|recent)$/.test(entry));

  const script = path.join(temp, "stopped-run.mjs");
  writeFileSync(script, `import { appHome, withSeededLibrary } from ${JSON.stringify(new URL("./desktop-lag.mjs", import.meta.url).href)};
await withSeededLibrary([], async ({ home }) => {
  const app = appHome({ homeFrom: "none", seeded: { home } });
  console.log("measuring", JSON.stringify(app));
  await new Promise(() => setInterval(() => {}, 1000));
});`);
  const env = { ...process.env, TMPDIR: temp };
  delete env.STORYTREE_TEST_PG_URL;
  const child = spawn(process.execPath, ["--import", "tsx", script], { env, stdio: ["ignore", "pipe", "inherit"] });
  const servers = () => (process.platform === "win32" ? [] : execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" }).split("\n").filter((line) => line.includes(temp)));
  t.after(() => {
    for (const line of servers()) process.kill(Number(line.trim().split(" ")[0]), "SIGQUIT");
  });
  t.after(() => child.kill("SIGKILL"));
  await new Promise((resolve, reject) => {
    child.stdout.on("data", (chunk) => String(chunk).includes("measuring") && resolve());
    child.once("exit", (code) => reject(new Error(`the run ended (${code}) before it measured`)));
  });
  assert.equal(made().length, 2, "the run made its Postgres folder and a home");
  assert.equal(made().filter((entry) => entry.startsWith("lag-desktop-home-")).length, 1, "the app's home is the seeded run's own");
  assert.equal(existsSync(oldPg), false, "a Postgres folder left over a day ago is removed at the start");
  assert.equal(existsSync(oldHome), false, "and a home folder");
  assert.equal(existsSync(recentPg), true, "a folder under a day old may be a live run's, so it stays");
  assert.equal(existsSync(results), true, "a run's results folder is not swept");
  child.kill("SIGTERM");
  const [code] = await new Promise((resolve) => child.once("exit", (...ended) => resolve(ended)));
  assert.equal(code, 128 + 15, "a stopped run exits as SIGTERM ended it, not as a pass");
  assert.deepEqual(made(), [], "the stopped run's Postgres and home folders are gone");
  assert.deepEqual(servers(), [], "and its Postgres is stopped");
});

test("8.10 pnpm lag:desktop queues the whole run behind the machine's heavy-run lease", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "lag-lock-home-"));
  const env = { ...process.env, STORYTREE_HOME: home, ...configureLeaseHome(home) };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  const heavyLock = pathToFileURL(fileURLToPath(new URL("./heavy-lock.mjs", import.meta.url))).href;
  const holder = spawn(process.execPath, ["--input-type=module", "-e", `
    import { acquireHeavyLock } from ${JSON.stringify(heavyLock)};
    await acquireHeavyLock({ root: process.cwd(), what: 'a-test-run' });
    console.log('holding'); setInterval(() => {}, 1000);
  `], { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] });
  let holderOutput = "";
  holder.stdout.on("data", (chunk) => { holderOutput += chunk; });
  holder.stderr.on("data", (chunk) => { holderOutput += chunk; });
  const holderDone = new Promise((resolve) => holder.once("close", resolve));
  let child;
  try {
    await waitUntil(() => holderOutput.includes("holding"), 20_000, `the separate holder to start: ${holderOutput}`);
    const { tickets } = await leaseReader(t, home);
    const held = await tickets();
    assert.deepEqual(held.map(({ pid, heldAt }) => ({ pid, held: heldAt !== undefined })), [{ pid: holder.pid, held: true }]);
    const noRoom = path.join(home, "no-room-pool.json");
    writeFileSync(noRoom, JSON.stringify({ reserve: { cores: 100000, memory: "100000G" } }));
    child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./desktop-lag.mjs", import.meta.url)), "--chromium", "--sizes", "standard", "--against", home],
      { env: { ...env, STORYTREE_HEAVY_LOCK_HOLDER: "", AGENT_POOL_CONFIG: noRoom }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    await new Promise((resolve, reject) => {
      const read = (data) => {
        output += data;
        if (output.includes(`heavy-run lock: waiting for`) && output.includes(`pid ${holder.pid}`)) resolve();
        if (/seed|lag-against/.test(output)) reject(new Error(`measured before taking the lease:\n${output}`));
      };
      child.stdout.on("data", read);
      child.stderr.on("data", read);
      child.once("exit", (code) => reject(new Error(`exited ${code} without waiting:\n${output}`)));
    });
    assert.deepEqual((await tickets()).map(({ pid }) => pid), [holder.pid, child.pid]);
  } finally {
    child?.kill("SIGKILL");
    holder.kill("SIGKILL");
    await Promise.all([holderDone, child ? waitUntil(() => child.exitCode !== null || child.signalCode !== null, 20_000, "the Chromium child to stop") : undefined]);
    await removeTemp(home);
  }
});

test("8.35 pnpm lag:desktop --help and -h print its usage and exit 0 without taking the heavy-run lease", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "lag-help-home-"));
  const credentials = configureLeaseHome(home, "postgres://storytree@127.0.0.1:1/postgres");
  try {
    for (const flag of ["--help", "-h"]) {
      const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./desktop-lag.mjs", import.meta.url)), flag],
        { env: { ...process.env, STORYTREE_HOME: home, ...credentials, STORYTREE_HEAVY_LOCK_HOLDER: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      child.stdout.on("data", (data) => { output += data; });
      child.stderr.on("data", (data) => { output += data; });
      const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
      const code = await new Promise((resolve) => child.once("exit", (exit) => resolve(exit)));
      clearTimeout(timer);
      assert.equal(code, 0, `${flag} exited ${code}:\n${output}`);
      assert.doesNotMatch(output, /heavy-run lock/, `${flag} queued for the heavy-run lock:\n${output}`);
      for (const usage of ["pnpm lag:desktop --live", "pnpm lag:desktop --chromium", "--against", "--analyze"]) assert.match(output, new RegExp(usage.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `${flag} printed no ${usage}:\n${output}`);
      assert.match(output, /Mint box[^]*--chromium/, `${flag} did not say the Mint box measures with --chromium:\n${output}`);
      assert.match(output, /pnpm --filter @storytree\/desktop build/, `${flag} did not say how to build the desktop app first:\n${output}`);
    }
  } finally {
    await removeTemp(home);
  }
});

test("8.36 pnpm lag:desktop --story names its story in every island step that names one, an action's setup as well as its perform", () => {
  const catalogue = forStory(CATALOGUE, "another story");
  const named = (steps) => steps.filter((step) => step.kind === "island" && typeof step.island === "object").map((step) => step.island.story);
  for (const name of ["click-fold", "open-fold", "open-contract"]) assert.deepEqual([...new Set(named(catalogue.find((action) => action.name === name).setup))], ["another story"], name);
  for (const action of catalogue) for (const story of [...named(action.setup), ...named(action.perform)]) assert.equal(story, "another story", action.name);
  assert.deepEqual(catalogue.find((action) => action.name === "close-panel").setup.find((step) => step.kind === "island").island, "most");
});

test("8.40 pnpm lag:desktop picks a part by its name on the map: the island faced, wheeled in until one of its parts' names shows uncovered, and that name clicked", async () => {
  const pick = { name: "pick", setup: [], perform: [{ kind: "part", island: { story: "The library" } }], settled: { selected: "island", panel: "open", still: true },
    budget: { responseMs: 100, frameMs: 50, settledMs: 1000 }, limitMs: 10_000 };
  const fake = (shownAfter) => {
    const did = [];
    let notches = 0;
    let gliding = 0;
    let clicked = false;
    const page = {
      did,
      evaluate: async (source) => {
        if (source.includes("planet-nameplate.capability")) {
          if (!source.includes('"story_a"') || notches < shownAfter || gliding > 0) return [];
          return [{ capability: "capability_hidden", x: 0, y: 0, visible: false }, { capability: "capability_covered", x: 500, y: 500, visible: true },
            { capability: "capability_1", x: 410, y: 290, visible: true }];
        }
        if (source.includes("elementFromPoint")) return source.includes("(500, 500)") ? "div.app-bar" : null;
        if (source.includes("face(")) return did.push(source.match(/face\((.*)\)/)[1]);
        if (source.includes("islands()")) return [{ story: "story_b", title: "Story 2", capabilities: 4, x: 100, y: 100, visible: true },
          { story: "story_a", title: "The library", capabilities: 3, x: 400 + notches, y: 300, visible: true }];
        if (source.includes("window.__ev.filter")) return { ev: [{ start: 1010, duration: 40 }], loaf: [] };
        if (source.includes("requestAnimationFrame")) {
          const still = gliding === 0;
          if (!still) gliding--;
          return { t: 1200, inputs: 1, selected: clicked ? "story_a" : undefined, panelOpen: clicked, still, progress: false, startSettled: true };
        }
        return { t: 1000, inputs: 0 };
      },
      mouse: {
        move: async (x, y) => did.push(`move ${x},${y}`),
        wheel: async (x, y) => { notches++; gliding = 2; did.push(`wheel ${y}`); },
        click: async (x, y) => { clicked = true; did.push(`click ${x},${y}`); },
      },
    };
    return page;
  };
  const ipc = { mark: async () => 0, since: async () => ({}) };
  const page = fake(2);
  const round = await performRound(page, pick, ipc);
  assert.deepEqual(page.did, ['{"kind":"story","story":"story_a"}', "move 400,300", "wheel -120", "move 401,300", "wheel -120", "click 410,290"]);
  assert.deepEqual([round.island, round.settled, round.response], ["story_a", 200, 40]);
  const never = fake(Infinity);
  await assert.rejects(performRound(never, pick, ipc), (error) => error instanceof NotRun && /no part's name shows on the island "The library"/.test(error.message));
  assert.ok(!never.did.some((input) => input.startsWith("click")));
  assert.deepEqual(forStory([pick], "another story")[0].perform, [{ kind: "part", island: { story: "another story" } }]);
});

test("8.44 pnpm lag:desktop's note step waits, unmeasured, frame by frame up to the action's limit for a Library note laid out in view, then clicks it; with none by then it reads NOT RUN", async () => {
  const open = { name: "open-note", setup: [], perform: [{ kind: "note" }], settled: { note: "any", panel: "open" },
    budget: { responseMs: 100, frameMs: 50, settledMs: 1000 }, limitMs: 10_000 };
  const fake = (laidAfter) => {
    const did = [];
    let frames = 0;
    let clicked = false;
    return {
      did,
      evaluate: async (source) => {
        if (source.includes("notes()")) return frames < laidAfter ? [] : [{ note: "note_hidden", x: 0, y: 0, visible: false }, { note: "note_a", x: 320, y: 240, visible: true }];
        if (source.includes("elementFromPoint")) return null;
        if (source.includes("window.__ev.filter")) return { ev: [{ start: 1010, duration: 14 }], loaf: [] };
        if (source.includes("requestAnimationFrame")) {
          frames++;
          return { t: 1200, inputs: 1, note: clicked ? "note_a" : undefined, panelOpen: clicked, still: true, progress: false, startSettled: true };
        }
        return { t: 1000, inputs: 0 };
      },
      mouse: { click: async (x, y) => { clicked = true; did.push(`click ${x},${y}`); } },
    };
  };
  const ipc = { mark: async () => 0, since: async () => ({}) };
  const page = fake(3);
  const round = await performRound(page, open, ipc);
  assert.deepEqual(page.did, ["click 320,240"]);
  assert.deepEqual([round.settled, round.response], [200, 14]);
  const never = fake(Infinity);
  await assert.rejects(performRound(never, { ...open, limitMs: 0 }, ipc), (error) => error instanceof NotRun && /a Library note is not in view/.test(error.message));
  assert.deepEqual(never.did, []);
});

test("8.17 pnpm lag:desktop performs a start action as a real start of the page, the kept keys it names forgotten first, timed from the start's navigation with its first progress watched from its first frame", async () => {
  const fresh = CATALOGUE.find((action) => action.name === "open-app-fresh");
  const did = [];
  const readings = [
    { t: 300, inputs: 0, progress: true, startSettled: false },
    { t: 900, inputs: 0, progress: true, startSettled: false },
    { t: 1400, inputs: 0, progress: false, startSettled: true },
  ];
  const page = {
    evaluate: async (source) => {
      if (source.includes("localStorage")) return did.push(`forget ${source.match(/^[^[]*(\[[^\]]*\])/)[1]}`);
      if (source.includes("__progressAt")) return 40;
      if (source.includes("__startSettledAt")) return 1100;
      if (source.includes("window.__ev.filter")) return { ev: [], loaf: [{ start: 100, duration: 80, scripts: [] }] };
      if (source.includes("requestAnimationFrame")) return readings.shift() ?? { t: 1500, inputs: 0, progress: false, startSettled: true };
      return { t: 5000, inputs: 7 };
    },
    reload: async (options) => did.push(`reload ${options.waitUntil}`),
  };
  const round = await performRound(page, fresh, { mark: async () => 0, since: async () => ({}) });
  assert.deepEqual(did, ['forget ["storytree.forest.tree.v1:","storytree.forest.drawing.v1:"]', "reload domcontentloaded"]);
  assert.equal(round.settled, 1100, "the page's own data-start flip, not the probe's late reading of it");
  assert.equal(round.inputs, 0);
  assert.equal(round.response, null);
  assert.equal(round.progressAt, 40);
  assert.equal(round.progressHeld, true);
  assert.deepEqual(judge({ name: fresh.name, budget: fresh.budget, rounds: [round] }).verdict, { response: "n/a", smooth: "missed", settled: "within" });
});

test("8.18 pnpm lag:desktop turns the map by a Ctrl+drag from an uncovered point of its canvas, reads its frames, and reads NOT RUN when the map did not turn", async () => {
  const turn = CATALOGUE.find((action) => action.name === "turn-forest");
  const fake = (stuck) => {
    const did = [];
    let moves = 0;
    const page = {
      did,
      evaluate: async (source) => {
        if (source.includes("getBoundingClientRect")) return { matches: 0, box: null };
        if (source.includes("elementFromPoint")) return null;
        if (source.includes("__turnFrames = [")) return did.push("record frames");
        if (source.includes("__turnFrames")) return [0, 16, 33, 50, 134, 150];
        if (source.includes("islands()")) return did.includes("up") && !stuck ? [[140, 100], [300, 220]] : [[100, 100], [300, 200]];
        if (source.includes("window.__ev.filter")) return { ev: [], loaf: [{ start: 50, duration: 84, scripts: [] }] };
        if (source.includes("requestAnimationFrame")) return { t: 2000, inputs: 3, mode: "forest", panelOpen: false, still: true, progress: false, startSettled: true };
        return { t: 1000, inputs: 0 };
      },
      locator: () => ({ first: () => ({ boundingBox: async () => ({ x: 0, y: 0, width: 800, height: 600 }) }) }),
      keyboard: { press: async (key) => did.push(`press ${key}`), down: async (key) => did.push(`down ${key}`), up: async (key) => did.push(`up ${key}`) },
      mouse: { move: async () => { moves++; }, down: async () => did.push("down"), up: async () => did.push("up") },
      moves: () => moves,
    };
    return page;
  };
  const ipc = { mark: async () => 0, since: async () => ({}) };
  const page = fake(false);
  const round = await performRound(page, turn, ipc);
  assert.deepEqual(page.did, ["press Escape", "record frames", "down Control", "down", "up", "up Control"]);
  assert.ok(page.moves() >= 360, "a drag of many steps");
  assert.deepEqual(round.turn, { p50: 17, p95: 84, max: 84, over: 1 });
  assert.equal(round.settled, null, "a turn has nothing to settle");
  const row = judge({ name: turn.name, budget: turn.budget, rounds: [round, round] });
  assert.deepEqual([row.response, row.turn, row.verdict], [undefined, { p50: 17, p95: 84, max: 84, over: 2 }, { response: "n/a", smooth: "missed", settled: "n/a" }]);
  assert.match(actionTable([row]).split("\n").at(-1), /^turn-forest frames: p50 17 \/ p95 84 ms, longest 84 ms, 2 over 50 ms$/);

  const compared = compareAction({ name: turn.name, budget: turn.budget, rounds: [{ ...round, turn: { ...round.turn, p95: 160 } }] }, { name: turn.name, budget: turn.budget, rounds: [round] });
  assert.deepEqual([compared.measure, compared.against, compared.this, compared.verdict], ["frame p95", 84, 160, "slower"]);

  await assert.rejects(performRound(fake(true), turn, ipc), (error) => error instanceof NotRun && /did not turn/.test(error.message));
});

test("8.21 pnpm lag:desktop ends a round that stalls within its deadline NOT RUN naming the wait it stalled in, writes result.json and stops the app it started", async () => {
  const turn = CATALOGUE.find((action) => action.name === "turn-forest");
  const idle = CATALOGUE.find((action) => action.name === "idle");
  const never = new Promise(() => {});
  const page = {
    evaluate: async (source) => {
      if (source.includes("requestAnimationFrame")) return never;
      if (source.includes("getBoundingClientRect")) return { matches: 0, box: null };
      if (source.includes("elementFromPoint")) return null;
      return source.includes("islands()") ? [[1, 1]] : { t: 0, inputs: 0 };
    },
    locator: () => ({ first: () => ({ boundingBox: async () => ({ x: 0, y: 0, width: 800, height: 600 }) }) }),
    keyboard: { press: async () => {}, down: async () => {}, up: async () => {} },
    mouse: { move: async () => {}, down: async () => {}, up: async () => {} },
    waitForTimeout: async () => {},
    addInitScript: async () => {},
    context: () => ({ newCDPSession: async () => ({ send: async (method) => (method === "Profiler.stop" ? never : {}) }) }),
  };
  const ipc = { mark: async () => 0, since: async () => ({}), all: async () => [] };
  const out = mkdtempSync(path.join(tmpdir(), "lag-stall-"));
  try {
    const { side, finish } = await startMeasuring({ page, ipc, state: "ready", readyMs: 1, extra: async () => ({}) }, { out, size: "live", deadlineMs: 50 });
    const performed = await alternate([turn, idle], 10, [side], { deadlineMs: () => 100 });
    const [stalled, after] = performed[0];
    assert.equal(stalled.notRun, `stalled: nothing for 100 ms while waiting for turn-forest's setup step 3 (wait): a frame of the page (requestAnimationFrame), to read whether it shows ${JSON.stringify(turn.setup[2].until)}`);
    assert.match(after.notRun, /^not performed: turn-forest stalled/);
    await finish(performed[0]);
    const kept = JSON.parse(readFileSync(path.join(out, "result.json"), "utf8"));
    assert.deepEqual(kept.actions.map((action) => action.notRun === undefined), [false, false]);
    assert.equal(exitCode(kept.actions.map(judge)), 3);

    const stuck = { ...page, evaluate: async () => never };
    const ready = await startMeasuring({ page: stuck, ipc, state: "ready", readyMs: 1, extra: async () => ({}) }, { out, size: "live", deadlineMs: 50 });
    const [[first]] = await alternate([idle], 3, [ready.side], { deadlineMs: () => 100 });
    assert.equal(first.notRun, "not performed: the run stalled past state ready, nothing for 50 ms while waiting for the page to start watching its frames and inputs");

    const press = { name: "press", setup: [], perform: [{ kind: "key", key: "Enter" }], settled: {}, budget: {}, limitMs: 10 };
    const deaf = await startMeasuring({ page: { ...page, keyboard: { press: () => never } }, ipc, state: "ready", readyMs: 1, extra: async () => ({}) }, { out, size: "live", deadlineMs: 50 });
    const [[pressed]] = await alternate([press], 1, [deaf.side], { deadlineMs: () => 100 });
    assert.equal(pressed.notRun, "stalled: nothing for 100 ms while waiting for press's step 1 (key Enter)");
  } finally {
    await removeTemp(out);
  }

  for (const action of CATALOGUE) {
    const idleMs = action.perform.reduce((sum, step) => sum + (step.kind === "idle" ? step.ms : 0), 0);
    assert.ok(roundDeadline(action) > action.limitMs * (action.setup.length + action.perform.length + 1) + idleMs, action.name);
  }

  const killed = [];
  await closeApp({ close: () => never, process: () => ({ kill: (signal) => killed.push(signal) }) }, 50);
  assert.deepEqual(killed, ["SIGKILL"]);
  const closed = [];
  await closeApp({ close: async () => closed.push("closed"), process: () => ({ kill: (signal) => killed.push(signal) }) }, 50);
  assert.deepEqual([closed, killed], [["closed"], ["SIGKILL"]]);
});

test("8.47 pnpm lag:desktop measures a turn whose every move answers though its drag outlasts the round's deadline, and performs the action after it; a drag whose move stops answering reads stalled naming the turn step", async () => {
  const turn = CATALOGUE.find((action) => action.name === "turn-forest");
  const idle = CATALOGUE.find((action) => action.name === "idle");
  const never = new Promise(() => {});
  const slowly = () => new Promise((resolve) => setTimeout(resolve, 3));
  const fake = (silentAfter) => {
    let moves = 0;
    return {
      evaluate: async (source) => {
        if (source.includes("getBoundingClientRect")) return { matches: 0, box: null };
        if (source.includes("elementFromPoint")) return null;
        if (source.includes("__turnFrames = [")) return undefined;
        if (source.includes("__turnFrames")) return [0, 16, 33, 50, 134, 150];
        if (source.includes("islands()")) return [[100 + moves, 100], [300, 200]];
        if (source.includes("window.__ev.filter")) return { ev: [], loaf: [{ start: 50, duration: 84, scripts: [] }] };
        if (source.includes("requestAnimationFrame")) return { t: 2000, inputs: 3, mode: "forest", panelOpen: false, still: true, progress: false, startSettled: true };
        return { t: 1000, inputs: 0 };
      },
      locator: () => ({ first: () => ({ boundingBox: async () => ({ x: 0, y: 0, width: 800, height: 600 }) }) }),
      keyboard: { press: async () => {}, down: async () => {}, up: async () => {} },
      mouse: {
        move: async () => {
          moves++;
          if (moves > silentAfter) return never;
          await slowly();
        },
        down: async () => {},
        up: async () => {},
      },
      waitForTimeout: async () => {},
      addInitScript: async () => {},
      context: () => ({ newCDPSession: async () => ({ send: async () => ({}) }) }),
      moves: () => moves,
    };
  };
  const ipc = { mark: async () => 0, since: async () => ({}), all: async () => [] };
  const out = mkdtempSync(path.join(tmpdir(), "lag-turn-stall-"));
  try {
    const loaded = fake(Infinity);
    const { side } = await startMeasuring({ page: loaded, ipc, state: "ready", readyMs: 1, extra: async () => ({}) }, { out, size: "live", deadlineMs: 50 });
    const [[turned, after]] = await alternate([turn, idle], 1, [side], { deadlineMs: () => 100 });
    assert.equal(turned.notRun, undefined);
    assert.equal(loaded.moves(), 361);
    assert.equal(turned.rounds.length, 1);
    assert.deepEqual(turned.rounds[0].turn, { p50: 17, p95: 84, max: 84, over: 1 });
    assert.equal(after.notRun, undefined);
    assert.equal(after.rounds.length, 1);

    const deaf = await startMeasuring({ page: fake(40), ipc, state: "ready", readyMs: 1, extra: async () => ({}) }, { out, size: "live", deadlineMs: 50 });
    const [[silent, later]] = await alternate([turn, idle], 1, [deaf.side], { deadlineMs: () => 100 });
    assert.equal(silent.notRun, "stalled: nothing for 100 ms while waiting for turn-forest's step 1 (turn)");
    assert.equal(later.notRun, "not performed: turn-forest stalled, nothing for 100 ms while waiting for turn-forest's step 1 (turn)");
  } finally {
    await removeTemp(out);
  }
});

test("8.32 pnpm lag:desktop performs every action again while a steady stream of library writes arrives, the same stream for both builds, and reports each action with news apart from without", async (t) => {
  const timer = () => {
    const timers = [];
    return { timers, schedule: (run, ms) => timers.push({ run, ms }), cancel: (id) => { timers[id - 1].cancelled = true; } };
  };
  const written = [];
  const clock = timer();
  const stream = newsStream(async (n) => written.push(n), { everyMs: 2000, ...clock });
  assert.deepEqual(clock.timers.map((one) => one.ms), [2000]);
  clock.timers[0].run();
  assert.equal(await stream.after(0), stream.writes[0]);
  assert.deepEqual([written, clock.timers.length], [[0], 2]);
  await stream.stop();
  assert.equal(clock.timers[1].cancelled, true, "stopped, it writes no more");

  const reports = [];
  const library = { list: async (kind) => (assert.equal(kind, "contract"), [{ id: "contract_a" }, { id: "contract_b" }]), reportHealth: async (id, state) => reports.push([id, state]) };
  const seededClock = timer();
  const seeded = await seededNews({ openProject: async (name) => (assert.equal(name, "lag-standard"), library) }, "lag-standard", seededClock);
  for (let n = 0; n < 3; n++) {
    seededClock.timers[n].run();
    await waitUntil(() => seededClock.timers.length === n + 2, 5000, `the stream's write ${n} to end`);
  }
  await seeded.stop();
  assert.deepEqual(reports, [["contract_a", "failing"], ["contract_b", "passing"], ["contract_a", "failing"]]);

  const order = [];
  let streams = 0;
  let open = 0;
  const news = async () => {
    streams += 1;
    open += 1;
    order.push("news starts");
    return { after: async () => Date.now(), stop: async () => { open -= 1; order.push("news stops"); } };
  };
  const finished = [];
  const build = (label) => ({ open: async (use) => use(label) });
  const measuring = (label) => ({
    side: { mark: async () => {}, perform: async (action, withNews) => (order.push(`${label}:${action.name}${withNews === undefined ? "" : "+news"}`), { inputs: 1, response: 10, frames: [], settled: withNews === undefined ? 100 : 400, ipc: { "storytree:projectTree": 1, "storytree:arcViews": withNews === undefined ? 1 : 2 } }) },
    finish: async (performed) => finished.push([label, performed]),
  });
  const budget = { responseMs: 100, frameMs: 50, settledMs: 1000 };
  await measureBuilds([build("A"), build("B")], { actions: [{ name: "close-panel", setup: [], perform: [], budget, limitMs: 100 }], rounds: 1, size: "standard", news, start: async (session) => measuring(session) });
  assert.deepEqual(order, ["A:close-panel", "B:close-panel", "news starts", "A:close-panel+news", "B:close-panel+news", "news stops"]);
  assert.equal(streams, 1, "both builds hear one stream");
  assert.equal(open, 0);
  for (const [, performed] of finished) assert.deepEqual(performed.map((action) => [action.name, action.news]), [["close-panel", undefined], ["close-panel", true]]);

  const stuck = { mark: async () => {}, perform: () => new Promise(() => {}) };
  const pressed = [{ name: "close-panel", setup: [], perform: [], budget, limitMs: 100 }];
  const [[stalledQuiet]] = await alternate(pressed, 1, [stuck], { deadlineMs: () => 20 });
  const [[stalledNews]] = await alternate(pressed, 1, [stuck], { deadlineMs: () => 20, news: {} });
  assert.match(stalledQuiet.notRun, /^stalled: /);
  assert.match(stalledNews.notRun, /^not performed: close-panel stalled/);

  const [quiet, withNews] = finished[0][1].map((action) => judge({ ...action, size: "standard" }));
  assert.equal(quiet.news, undefined);
  assert.equal(withNews.news, true);
  const table = actionTable([quiet, withNews]).split("\n");
  assert.match(table[1], /^close-panel\s+standard\s+1\s/);
  assert.match(table[2], /^close-panel\s+standard\+news\s+1\s.*400 \/ 400 ms/);
  const out = mkdtempSync(path.join(tmpdir(), "lag-news-"));
  t.after(() => removeTemp(out));
  for (const side of ["this", "against"]) {
    mkdirSync(path.join(out, "standard", side), { recursive: true });
    const performed = finished[side === "this" ? 0 : 1][1].map((action) => ({ ...action, size: "standard", rounds: action.rounds.map((round) => (side === "this" && action.news ? { ...round, settled: 900, ipc: { "storytree:arcViews": 5 } } : round)) }));
    writeFileSync(path.join(out, "standard", side, "result.json"), JSON.stringify({ actions: performed }));
  }
  const compared = comparedRows(out);
  assert.deepEqual(compared.map((row) => [row.name, row.news, row.verdict, row.against, row.this]), [["close-panel", undefined, "same", 100, 100], ["close-panel", true, "slower", 400, 900]]);
  assert.deepEqual(compared[1].counts, [], "a news batch's own reads fall in whichever round it lands in, so news rows count no reads");
  assert.match(compareTable(compared).split("\n")[2], /^close-panel\s+standard\+news\s+1\s+settled\s+400 ms\s+900 ms/);
});

const BASELINE = "06ce3f098cac20aeb330403d3b1155fd8727aa56";

function fetchBaseline() {
  try {
    execFileSync("git", ["cat-file", "-e", `${BASELINE}^{commit}`], { cwd: checkout, stdio: "pipe" });
  } catch {
    execFileSync("git", ["fetch", "--depth=1", "--", "origin", BASELINE], { cwd: checkout, stdio: "pipe" });
  }
}

test("8.52 pnpm lag:desktop --against seeds equivalent libraries through each checkout's own schema and gives both sides the same logical news writes", { timeout: scaled(300_000) }, async () => {
  fetchBaseline();
  await withAgainst("06ce3f09", { root: checkout }, async (appDir) => {
    const comparedCheckout = path.resolve(appDir, "..", "..");
    const oldLibrary = await import(pathToFileURL(path.join(comparedCheckout, "packages", "library", "src", "index.ts")).href);
    const oldSessions = await import(pathToFileURL(path.join(comparedCheckout, "packages", "session-management", "src", "index.ts")).href);
    const content = async (library, activityLog, url, project) => {
      const [tree, arcs] = await Promise.all([library.projectTree(), workRecords(library).arcViews()]);
      const log = await activityLog(url);
      let lines;
      try {
        lines = (await log.since(project, 0)).lines;
      } finally {
        await log.close();
      }
      return {
        stories: tree.stories.map((story) => ({
          title: story.title,
          capabilities: story.capabilities.map((capability) => ({
            title: capability.title,
            contracts: capability.contracts.map((contract) => contract.title),
          })),
        })),
        arcs: arcs.map((arc) => ({
          title: arc.arc.fields.title,
          increments: arc.increments.map((increment) => increment.fields.title),
          questions: arc.questions.map((question) => question.fields.title),
        })),
        activity: lines.map((line) => ({ kind: line.kind, session: line.session, files: line.files })),
      };
    };
    const newsWrites = async (storytree, project) => {
      const reports = [];
      const timers = [];
      const reporting = {
        openProject: async (name) => {
          const library = await storytree.openProject(name);
          const titles = new Map((await library.list("contract")).map((contract) => [contract.id, contract.fields.title]));
          return {
            ...library,
            reportHealth: async (id, state) => {
              reports.push([titles.get(id), state]);
              return contractHealth(library).reportHealth(id, state);
            },
          };
        },
      };
      const stream = await seededNews(reporting, project, { schedule: (run) => timers.push(run), cancel: () => {} });
      for (let n = 0; n < 2; n++) {
        timers[n]();
        await waitUntil(() => timers.length === n + 2, 5000, `the compared seed's news write ${n} to end`);
      }
      await stream.stop();
      return reports;
    };
    await withSeededLibrary(["standard"], async (seeded) => {
      const compared = seeded.against ?? seeded;
      const old = await oldLibrary.connect({ url: compared.url });
      const oldOnThis = compared.url === seeded.url ? old : await oldLibrary.connect({ url: seeded.url });
      try {
        const comparedProject = await old.openProject(compared.projects.standard);
        const comparedContent = await content(comparedProject, oldSessions.openActivityLog, compared.url, compared.projects.standard);
        assert.ok(seeded.against, "the compared checkout receives a library seeded through its own code");
        assert.notDeepEqual(
          [compared.url, compared.projects.standard],
          [seeded.url, seeded.projects.standard],
          "the two builds do not share one seeded project",
        );
        const thisProject = await seeded.storytree.openProject(seeded.projects.standard);
        assert.deepEqual(await content(thisProject, openActivityLog, seeded.url, seeded.projects.standard), comparedContent, "both seeds hold the same logical project content");
        await assert.rejects(
          oldOnThis.openProject(seeded.projects.standard).then((library) => library.projectTree()),
          oldLibrary.NewerSchemaError,
          "the fixture really spans the baseline's schema boundary",
        );
        const thisWrites = await newsWrites(seeded.storytree, seeded.projects.standard);
        const againstWrites = await newsWrites(compared.storytree, compared.projects.standard);
        const expectedWrites = [["1.1 · Promise 1.1.1", "failing"], ["1.1 · Promise 2.1.1", "passing"]];
        assert.deepEqual(thisWrites, expectedWrites, "this library receives the seeded contracts' health reports in title order");
        assert.deepEqual(againstWrites, expectedWrites, "the compared library receives the same logical reports in the same order");
      } finally {
        if (oldOnThis !== old) await oldOnThis.close();
        await old.close();
      }
    }, { against: comparedCheckout });
  });
});

test("8.52 pnpm lag:desktop --chromium --against 06ce3f09 reaches both sides' quiet and kept-through-news comparison across the schema bump", { timeout: 2 * WAIT_LIMIT_MS + 900_000 }, async (t) => {
  fetchBaseline();
  const out = mkdtempSync(path.join(tmpdir(), "lag-schema-comparison-out-"));
  const temp = mkdtempSync(path.join(tmpdir(), "lag-schema-comparison-temp-"));
  t.after(() => removeTemp(out));
  t.after(() => removeTemp(temp));
  const home = mkdtempSync(path.join(tmpdir(), "lag-schema-comparison-home-"));
  t.after(() => removeTemp(home));
  const credentials = configureLeaseHome(home);
  const child = spawn(process.execPath, [
    "--import", "tsx", fileURLToPath(new URL("./desktop-lag.mjs", import.meta.url)),
    "--chromium", "--against", "06ce3f09", "--sizes", "standard", "--action", "open-contract",
    "--rounds", "1", "--recorder", "off", "--out", out,
  ], {
    cwd: checkout,
    env: { ...process.env, TMPDIR: temp, STORYTREE_HOME: home, ...credentials },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill("SIGKILL"));
  const thisLine = /^\d\d:\d\d:\d\d\.\d{3} this .+ at \S+ \((?:clean|dirty)\)$/m;
  let output = "";
  const read = (data) => { output += data; };
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  const queued = () => output.includes("heavy-run lock: waiting for") && !thisLine.test(output);
  const runLimitMs = 600_000;
  let heldAt;
  let timedOut = false;
  while (!ended() && !timedOut) {
    const seen = output.length;
    await waitUntil(() => ended() || output.length > seen, queued() ? 2 * WAIT_LIMIT_MS : 120_000, `the comparison to print more or end; it printed:\n${output}`);
    if (heldAt === undefined && thisLine.test(output)) heldAt = Date.now();
    timedOut = !ended() && heldAt !== undefined && Date.now() - heldAt >= runLimitMs;
  }
  assert.equal(timedOut, false, `the comparison ran past 10 minutes once it held the heavy-run lock:\n${output}`);
  const code = child.exitCode;
  assert.equal(code, 0, `the schema-spanning comparison failed:\n${output}`);
  assert.match(output, thisLine, `the run never printed its "this <checkout> at <sha>" line:\n${output}`);
  for (const side of ["this", "against"]) {
    const result = JSON.parse(readFileSync(path.join(out, "standard", side, "result.json"), "utf8"));
    assert.equal(result.state, "ready", `${side} became ready:\n${output}`);
    assert.equal(result.page, "chromium");
    assert.deepEqual(result.actions.map((action) => [action.name, action.news, action.rounds.length, action.notRun]), [
      ["open-contract", undefined, 1, undefined],
      ["open-contract", true, 1, undefined],
    ], `${side} measured quiet and news rounds:\n${output}`);
    for (const action of result.actions) {
      assert.equal(action.rounds[0].lost, undefined, `${side}'s kept action survived its news`);
      assert.equal(typeof action.rounds[0].settled, "number", `${side}'s action settled`);
    }
  }
  assert.match(output, /open-contract\s+standard\s+1\s/);
  assert.match(output, /open-contract\s+standard\+news\s+1\s/);
  assert.doesNotMatch(output, /NOT RUN|NewerSchemaError|could not be read/);
});

test("8.52 pnpm lag:desktop's seeded-library lifecycle uses the configured Postgres and finishes closing its library before returning", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`");
  const temp = mkdtempSync(path.join(tmpdir(), "lag-seeded-lifecycle-"));
  t.after(() => removeTemp(temp));
  let releaseDrop;
  const dropped = new Promise((resolve) => { releaseDrop = resolve; });
  t.after(() => releaseDrop());
  let seeded;
  let dropStarted = 0;
  let finished = false;
  const running = withSeededLibrary(["standard"], async (context) => {
    seeded = context;
    const dropProject = context.storytree.dropProject;
    context.storytree.dropProject = async (project) => {
      await dropProject(project);
      dropStarted += 1;
      await dropped;
    };
  }, { temp });
  void running.then(() => { finished = true; }, () => { finished = true; });
  await waitUntil(() => seeded !== undefined || finished, 120_000, "the seeding to end");
  await waitUntil(() => dropStarted === 1 || finished, 60_000, "the seeded project's cleanup to start");
  await new Promise((resolve) => setImmediate(resolve));
  if (finished) await running;
  assert.equal(finished, false, "withSeededLibrary returned before its project cleanup finished");
  releaseDrop();
  await running;
  assert.equal(seeded.url, url, "a one-sided seeded run keeps the configured Postgres");
  await assert.rejects(seeded.storytree.listProjects(), /This library server connection is closed/);
});

test("8.33 pnpm lag:desktop reads a round LOST under news when its settled state never comes, or when a kept action is undone once news has arrived after it settled; a lost round costs the action's limit", async () => {
  const limitMs = 300;
  const keep = { name: "open-contract", setup: [], perform: [{ kind: "dblclick", selector: ".panel-handle" }], settled: { panel: "open" }, budget: { responseMs: 100, frameMs: 50, settledMs: 1000 }, limitMs, keptThroughNews: true };
  const pageOf = ({ undoneAt = Infinity, never = false } = {}) => {
    let reads = 0;
    const did = [];
    const windows = [];
    return {
      did,
      windows,
      evaluate: async (source) => {
        if (source.includes("getBoundingClientRect")) return { matches: 1, box: { x: 10, y: 20, width: 100, height: 10 } };
        if (source.includes("window.__ev.filter")) return (windows.push(source), { ev: [], loaf: [] });
        if (source.includes("requestAnimationFrame")) {
          reads += 1;
          await new Promise((resolve) => setTimeout(resolve, 5));
          return { t: reads * 10, inputs: 1, panelOpen: !never && reads < undoneAt, progress: false };
        }
        return { t: 0, inputs: 0 };
      },
      mouse: { dblclick: async (x, y) => did.push(["dblclick", x, y]), click: async () => did.push(["click"]) },
    };
  };
  let written;
  const news = { after: async (at) => (written = at + 5) };
  const calls = () => [{ channel: "changesSince", at: written - 10, ended: written + 1 }, { channel: "storytree:changes-since", at: written + 3, ms: 2 }];
  const ipc = { mark: async () => 0, since: async () => ({}), all: async () => calls() };

  const kept = pageOf();
  const held = await performRound(kept, keep, ipc, {}, news);
  assert.deepEqual(kept.did, [["dblclick", 60, 25]], "a double-click at the handle's middle");
  assert.equal(held.lost, undefined);
  assert.ok(held.settled < limitMs);

  const undone = await performRound(pageOf({ undoneAt: 3 }), keep, ipc, {}, news);
  assert.equal(undone.lost, true);
  assert.equal(undone.settled, limitMs);
  await assert.rejects(performRound(pageOf(), keep, { ...ipc, all: async () => calls().slice(0, 1) }, {}, news), (error) => error instanceof NotRun && /no library news reached the page/.test(error.message));
  const neverPage = pageOf({ never: true });
  const never = await performRound(neverPage, keep, ipc, {}, news);
  assert.deepEqual([never.lost, never.settled], [true, limitMs]);
  assert.match(neverPage.windows[0], new RegExp(`e\\.start <= ${limitMs}\\b`), "its frames are read up to the limit");
  await assert.rejects(performRound(pageOf({ never: true }), keep, ipc, {}), NotRun);
  assert.equal((await performRound(pageOf({ undoneAt: 3 }), { ...keep, keptThroughNews: undefined }, ipc, {}, news)).lost, undefined);

  const row = judge({ name: keep.name, size: "standard", news: true, budget: keep.budget, rounds: [held, undone] });
  assert.equal(row.lost, 1);
  assert.equal(row.verdict.settled, "lost");
  assert.match(actionTable([row]).split("\n")[1], /\slost$/);
  const rounds = (settled, lost) => Array.from({ length: 3 }, () => ({ inputs: 1, response: 10, frames: [], settled, ipc: {}, ...(lost ? { lost } : {}) }));
  assert.equal(compareAction({ name: keep.name, news: true, rounds: rounds(limitMs, true) }, { name: keep.name, news: true, rounds: rounds(40) }).verdict, "slower");
});

test("8.42 pnpm lag:desktop --against profiles each side over its rounds' action windows, a round's first input to settled, one profile per round and their sum", async (t) => {
  const press = { name: "press", setup: [], perform: [{ kind: "key", key: "Enter" }], settled: {}, budget: {}, limitMs: 100 };
  const pageOf = (log) => ({
    evaluate: async (source) => {
      if (source.includes("requestAnimationFrame")) return (log.push("settled read"), { t: 1, inputs: 1 });
      if (source.includes("window.__ev.filter")) return { ev: [], loaf: [] };
      if (source === "window.__ev" || source === "window.__loaf") return [];
      return { t: 0, inputs: 0 };
    },
    keyboard: { press: async () => log.push("input") },
    waitForTimeout: async () => {},
    addInitScript: async () => {},
    context: () => ({
      newCDPSession: async () => ({
        send: async (method) => {
          log.push(method);
          if (method !== "Profiler.stop") return {};
          const root = { id: 1, callFrame: { functionName: "(root)", url: "", lineNumber: -1 }, children: [2] };
          return { profile: { nodes: [root, { id: 2, callFrame: { functionName: "place", url: "tour.js", lineNumber: 0 } }], startTime: 0, endTime: 2000, samples: [2, 2], timeDeltas: [1000, 1000] } };
        },
      }),
    }),
  });
  const out = mkdtempSync(path.join(tmpdir(), "lag-windows-"));
  t.after(() => removeTemp(out));
  const logs = { this: [], against: [] };
  const ipc = { mark: async () => 0, since: async () => ({}), all: async () => [] };
  const build = (side) => ({ out: path.join(out, side), open: async (use) => use({ page: pageOf(logs[side]), ipc, state: "ready", readyMs: 1, extra: async () => ({}) }) });
  await measureBuilds([build("this"), build("against")], { actions: [press], rounds: 2, size: "standard" });

  for (const side of ["this", "against"]) {
    const profiled = logs[side].filter((entry) => entry !== "Profiler.enable" && entry !== "Profiler.setSamplingInterval");
    assert.deepEqual(profiled, ["Profiler.start", "input", "settled read", "Profiler.stop", "settled read", "settled read", "Profiler.start", "input", "settled read", "Profiler.stop", "settled read", "settled read"], side);
    assert.deepEqual(readdirSync(path.join(out, side, "rounds")), ["001-press.cpuprofile", "002-press.cpuprofile"]);
    const summed = JSON.parse(readFileSync(path.join(out, side, "renderer.cpuprofile"), "utf8"));
    assert.equal(summed.samples.length, 4);
    assert.deepEqual(summed.nodes.map((node) => [node.id, node.children]), [[1, [2, 4]], [2, undefined], [4, undefined]], "one root over both rounds' calls");
    assert.match(summary(path.join(out, side)), /CPU profile: 4 ms\nTop self:\n\s+4 place tour\.js:1/);
  }

  await measureBuilds([build("this"), build("against")], { actions: [press], rounds: 1, size: "standard" });
  assert.deepEqual(readdirSync(path.join(out, "this", "rounds")), ["001-press.cpuprofile"]);

  const never = { name: "never", setup: [], perform: [{ kind: "key", key: "Enter" }], settled: { panel: "open" }, budget: {}, limitMs: 20 };
  const profilerCalls = (log) => log.filter((entry) => entry === "input" || entry === "Profiler.start" || entry === "Profiler.stop");
  const broken = { this: [], against: [] };
  const brokenBuild = (side, folder = "broken") => ({ out: path.join(out, folder, side), open: async (use) => use({ page: pageOf(broken[side]), ipc, state: "ready", readyMs: 1, extra: async () => ({}) }) });
  await measureBuilds([brokenBuild("this"), brokenBuild("against")], { actions: [never, press, never], rounds: 1, size: "standard" });
  assert.deepEqual(profilerCalls(broken.this), ["Profiler.start", "input", "Profiler.stop", "Profiler.start", "input", "Profiler.stop", "Profiler.start", "input", "Profiler.stop"]);
  assert.deepEqual(readdirSync(path.join(out, "broken", "this", "rounds")), ["001-press.cpuprofile"]);
  assert.equal(JSON.parse(readFileSync(path.join(out, "broken", "this", "renderer.cpuprofile"), "utf8")).samples.length, 2);
  await measureBuilds([brokenBuild("this", "empty"), brokenBuild("against", "empty")], { actions: [never], rounds: 1, size: "standard" });
  for (const kept of ["rounds", "renderer.cpuprofile"]) assert.equal(existsSync(path.join(out, "empty", "this", kept)), false, kept);
  assert.equal(existsSync(path.join(out, "empty", "this", "result.json")), true);

  const alone = [];
  await measureBuilds([{ out: path.join(out, "alone"), open: async (use) => use({ page: pageOf(alone), ipc, state: "ready", readyMs: 1, extra: async () => ({}) }) }], { actions: [press], rounds: 2, size: "standard" });
  assert.equal(alone.indexOf("Profiler.start"), alone.indexOf("Profiler.setSamplingInterval") + 1);
  assert.deepEqual(alone.filter((entry) => entry === "Profiler.stop"), ["Profiler.stop"]);
  assert.equal(existsSync(path.join(out, "alone", "rounds")), false);
});

test("8.42 pnpm lag:desktop --against sums a long round's profile: a 40 s window's 200,000 samples are not too many for the stack", () => {
  const profile = (samples) => ({ nodes: [{ id: 1, children: [2] }, { id: 2 }], startTime: 0, endTime: samples * 200, samples: Array(samples).fill(2), timeDeltas: Array(samples).fill(200) });
  const summed = sumProfiles([profile(2), profile(200_000)]);
  assert.equal(summed.samples.length, 200_002);
  assert.equal(summed.timeDeltas.length, 200_002);
  assert.equal(summed.samples.at(-1), 4, "the second round's samples point at its node, moved past the first's ids");
});

test("8.45 judgedThis gives this side's judged action at each size a comparison kept, quiet and under news, NOT RUN as such, and none of the other side's", async (t) => {
  const out = mkdtempSync(path.join(tmpdir(), "lag-judged-"));
  t.after(() => removeTemp(out));
  const budget = { responseMs: 100, frameMs: 50, settledMs: 1000 };
  const round = (response, frame, settled) => ({ inputs: 1, response, frames: [{ duration: frame }], settled, ipc: {} });
  const write = (size, side, actions) => {
    mkdirSync(path.join(out, size, side), { recursive: true });
    writeFileSync(path.join(out, size, side, "result.json"), JSON.stringify({ actions }));
  };
  write("standard", "this", [
    { name: "close-panel", size: "standard", budget, rounds: [round(30, 60, 200), round(10, 20, 100), round(50, 40, 300)] },
    { name: "close-panel", size: "standard", news: true, budget, rounds: [round(70, 80, 500)] },
    { name: "open-library-note", size: "standard", budget, rounds: [], notRun: "a Library note is not in view" },
  ]);
  write("standard", "against", [{ name: "close-panel", size: "standard", budget, rounds: [round(900, 900, 900)] }]);
  write("large", "this", [{ name: "close-panel", size: "large", budget, rounds: [round(15, 25, 150), round(35, 45, 350)] }]);
  write("large", "against", [{ name: "close-panel", size: "large", budget, rounds: [round(800, 800, 800)] }]);

  const judged = judgedThis(out).map(({ name, size, news, rounds, response, longestFrame, settled, notRun }) => ({ name, size, news, rounds, response, longestFrame, settled, notRun }));
  assert.deepEqual(judged, [
    { name: "close-panel", size: "standard", news: undefined, rounds: 3, response: { median: 30, worst: 50 }, longestFrame: 60, settled: { median: 200, worst: 300 }, notRun: undefined },
    { name: "close-panel", size: "standard", news: true, rounds: 1, response: { median: 70, worst: 70 }, longestFrame: 80, settled: { median: 500, worst: 500 }, notRun: undefined },
    { name: "open-library-note", size: "standard", news: undefined, rounds: 0, response: undefined, longestFrame: undefined, settled: undefined, notRun: "a Library note is not in view" },
    { name: "close-panel", size: "large", news: undefined, rounds: 2, response: { median: 15, worst: 35 }, longestFrame: 45, settled: { median: 150, worst: 350 }, notRun: undefined },
  ]);
});

test("8.54 pnpm lag:desktop's page read gives the app menu's pressed section while the menu is open and whether its pane is drawn, the teaching journal shown and the feedback corner shown", async () => {
  const { READ_PAGE } = await import("./desktop-lag.mjs");
  assert.equal(typeof READ_PAGE, "string", "desktop-lag.mjs does not export READ_PAGE");
  const { pathToFileURL: toUrl } = await import("node:url");
  const kit = await import(toUrl(path.join(checkout, "apps", "desktop", "src", "capture", "index.ts")).href);
  const browser = await kit.launch();
  try {
    const page = await browser.newPage();
    const read = async (body, script = "") => {
      await page.setContent(body);
      if (script) await page.evaluate(script);
      const state = await page.evaluate(READ_PAGE);
      return { menu: state.menu, menuDrawn: state.menuDrawn, journal: state.journal, feedback: state.feedback };
    };
    const menu = (library = "", plan = "") => `<button data-app-section="decoy" aria-pressed="true"></button>
      <div id="app-menu" popover><button data-app-section="plan" aria-pressed="false"></button><button data-app-section="library" aria-pressed="true"></button></div>
      <section id="app-plan" ${plan}><p>plan</p></section><section id="app-library" ${library}><div class="inner"><p>library</p></div></section>`;
    const show = `document.querySelector("#app-menu").showPopover()`;
    const base = { journal: false, feedback: false };

    assert.deepEqual(await read(menu()), { ...base, menu: undefined, menuDrawn: false }, "a closed menu reads no pressed section");
    assert.deepEqual(await read(menu(), show), { ...base, menu: "library", menuDrawn: true }, "an open menu reads its pressed section, not the decoy outside it, and its drawn pane");
    assert.deepEqual(await read(menu("hidden"), show), { ...base, menu: "library", menuDrawn: false }, "a hidden pane is not drawn");
    assert.deepEqual(await read(menu('aria-busy="true"'), show), { ...base, menu: "library", menuDrawn: false }, "a busy pane is not drawn");
    assert.deepEqual(await read(`${menu()}`.replace('<div class="inner">', '<div class="inner" aria-busy="true">'), show), { ...base, menu: "library", menuDrawn: false }, "a pane with a busy descendant is not drawn");
    assert.deepEqual(await read(menu("", 'aria-busy="true"'), show), { ...base, menu: "library", menuDrawn: true }, "another section's busy pane does not count");

    assert.equal((await read(`<div class="teaching-journal"><p>none yet</p></div>`)).journal, false, "a journal with no h3 is not shown");
    assert.equal((await read(`<h3>elsewhere</h3><div class="teaching-journal"></div>`)).journal, false, "an h3 outside the journal is not its h3");
    assert.equal((await read(`<div class="teaching-journal"><h3>Journal</h3></div>`)).journal, true, "a journal holding an h3 is shown");

    const corner = (picker, composer) => `<div class="feedback-corner"><div data-corner-picker ${picker}></div><form data-corner-composer ${composer}></form></div>`;
    assert.equal((await read(corner("hidden", "hidden"))).feedback, false, "a corner with its picker and composer hidden is not shown");
    assert.equal((await read(corner("", "hidden"))).feedback, true, "a shown picker shows the corner");
    assert.equal((await read(corner("hidden", ""))).feedback, true, "a shown composer shows the corner");
    assert.equal((await read(`<div data-corner-picker></div>`)).feedback, false, "a picker outside the feedback corner is not the corner's");
  } finally {
    await browser.close();
  }
});

const SWITCHER_PAGE = (options) => `<select id="project">${options}</select>
  <script>
    document.body.dataset.project = "alpha";
    window.changes = [];
    document.querySelector("#project").addEventListener("change", (event) => {
      const chosen = event.target.value;
      window.changes.push([chosen, document.body.dataset.project]);
      setTimeout(() => { document.body.dataset.project = chosen; }, 300);
    });
  </script>`;
const SWITCHER_OPTIONS = `<option value="">Choose</option><option value="__new" data-app-new-project>New project</option>`
  + `<option value="alpha" selected>alpha</option><option value="beta">beta</option><option value="gamma">gamma</option>`;
const SWITCH_ROUND = { name: "switch-and-back", setup: [{ kind: "switch", to: "other" }], perform: [{ kind: "switch", to: "home" }], settled: { still: true },
  budget: { responseMs: 100, frameMs: 50, settledMs: 1000 }, limitMs: 10_000 };

async function withSwitcherPage(options, use) {
  const kit = await import(pathToFileURL(path.join(checkout, "apps", "desktop", "src", "capture", "index.ts")).href);
  const browser = await kit.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(SWITCHER_PAGE(options));
    return await use(page);
  } finally {
    await browser.close();
  }
}

test("8.55 pnpm lag:desktop's page read gives the project on show from body's data-project, and none when the page names none", async () => {
  const kit = await import(pathToFileURL(path.join(checkout, "apps", "desktop", "src", "capture", "index.ts")).href);
  const browser = await kit.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<p>no project yet</p>`);
    assert.equal((await page.evaluate(READ_PAGE)).project, undefined, "a page naming no project reads none");
    await page.evaluate(`document.body.dataset.project = "lag-standard"`);
    assert.equal((await page.evaluate(READ_PAGE)).project, "lag-standard");
    await page.evaluate(`document.body.dataset.project = "lag-other"`);
    assert.equal((await page.evaluate(READ_PAGE)).project, "lag-other");
  } finally {
    await browser.close();
  }
});

test("8.55 pnpm lag:desktop's switch step chooses the first other project the switcher lists, or the run's own other, then home, waiting each time until the page names it", async () => {
  const ipc = { mark: async () => 0, since: async () => ({}) };
  await withSwitcherPage(SWITCHER_OPTIONS, async (page) => {
    const round = await performRound(page, SWITCH_ROUND, ipc, { home: "alpha" });
    assert.ok(round, "the round was performed");
    assert.deepEqual(await page.evaluate("window.changes"), [["beta", "alpha"], ["alpha", "beta"]],
      "other is the first project listed that is neither home, the empty choice nor the new-project option");
    assert.equal(await page.evaluate("document.body.dataset.project"), "alpha", "the perform step returned only once the page named home");
  });
  await withSwitcherPage(SWITCHER_OPTIONS, async (page) => {
    await performRound(page, SWITCH_ROUND, ipc, { home: "alpha", other: "gamma" });
    assert.deepEqual(await page.evaluate("window.changes"), [["gamma", "alpha"], ["alpha", "gamma"]], "the run's own other project is the one switched to");
  });
  await withSwitcherPage(SWITCHER_OPTIONS, async (page) => {
    await page.evaluate(`document.querySelector("#project").value = "beta"; document.body.dataset.project = "beta"`);
    await performRound(page, { ...SWITCH_ROUND, setup: [], perform: [{ kind: "switch", to: "home" }] }, ipc, { home: "alpha" });
    assert.deepEqual(await page.evaluate("window.changes"), [["alpha", "beta"]], "home is the project the track keeps, not the one on show");
    assert.equal(await page.evaluate("document.body.dataset.project"), "alpha");
  });
});

test("8.55 pnpm lag:desktop's switch step reads NOT RUN when the switcher lists no other project, and when the page never names the project chosen", async () => {
  const ipc = { mark: async () => 0, since: async () => ({}) };
  const only = `<option value="">Choose</option><option value="__new" data-app-new-project>New project</option><option value="alpha" selected>alpha</option>`;
  await withSwitcherPage(only, async (page) => {
    await assert.rejects(performRound(page, SWITCH_ROUND, ipc, { home: "alpha" }), (error) => error instanceof NotRun && /no other project/.test(error.message));
    assert.deepEqual(await page.evaluate("window.changes"), [], "nothing was chosen");
  });
  await withSwitcherPage(SWITCHER_OPTIONS, async (page) => {
    await page.evaluate(`document.querySelector("#project").addEventListener("change", () => { document.body.dataset.project = "alpha"; }, true)`);
    await page.evaluate(`window.setTimeout = () => 0`);
    await assert.rejects(performRound(page, { ...SWITCH_ROUND, limitMs: 400 }, ipc, { home: "alpha" }), NotRun);
  });
});

test("8.55 pnpm lag:desktop's measuring page keeps the project it showed at ready as home and the run's other project, for the switch steps of its rounds", async (t) => {
  const out = mkdtempSync(path.join(tmpdir(), "lag-switch-"));
  t.after(() => removeTemp(out));
  const ipc = { mark: async () => 0, since: async () => ({}), all: async () => [] };
  const session = (page, extra = {}) => ({ page, ipc, state: "ready", readyMs: 1, extra: async () => ({}), ...extra });
  await withSwitcherPage(SWITCHER_OPTIONS, async (page) => {
    const { side } = await startMeasuring(session(page, { other: "gamma" }), { out, size: "live" });
    await side.perform(SWITCH_ROUND);
    assert.deepEqual(await page.evaluate("window.changes"), [["gamma", "alpha"], ["alpha", "gamma"]], "home is alpha, which the page showed at ready, and other the session's gamma");
  });
  await withSwitcherPage(SWITCHER_OPTIONS, async (page) => {
    const { side } = await startMeasuring(session(page), { out, size: "live" });
    await side.perform(SWITCH_ROUND);
    assert.deepEqual(await page.evaluate("window.changes"), [["beta", "alpha"], ["alpha", "beta"]], "with no other given, the first other project the switcher lists");
  });
});

test("8.55 pnpm lag:desktop's seeded library seeds a second, small project lag-other beside the sizes, hands it on as the context's other, and drops it after", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`");
  const temp = mkdtempSync(path.join(tmpdir(), "lag-seeded-other-"));
  t.after(() => removeTemp(temp));
  let seen;
  await withSeededLibrary(["standard"], async (context) => {
    const standard = await context.storytree.openProject(context.projects.standard);
    const other = await context.storytree.openProject("lag-other");
    seen = {
      name: context.other,
      projects: (await context.storytree.listProjects()).filter((name) => name.startsWith("lag-")).sort(),
      otherStories: (await other.projectTree()).stories.length,
      standardStories: (await standard.projectTree()).stories.length,
      otherArcs: (await workRecords(other).arcViews()).length,
      standardArcs: (await workRecords(standard).arcViews()).length,
    };
  }, { temp });
  assert.equal(seen.name, "lag-other");
  assert.deepEqual(seen.projects, ["lag-other", "lag-standard"], "both are seeded beside each other while the run measures");
  assert.ok(seen.otherStories > 0 && seen.otherStories < seen.standardStories, `lag-other has a story and fewer than the standard size's ${seen.standardStories}, not ${seen.otherStories}`);
  assert.ok(seen.otherArcs < seen.standardArcs, `lag-other has fewer arcs than the standard size's ${seen.standardArcs}, not ${seen.otherArcs}`);
  const server = await connect({ url });
  try {
    assert.deepEqual((await server.listProjects()).filter((name) => name.startsWith("lag-")), [], "both projects are dropped after the run");
  } finally {
    await server.close();
  }
});

test("8.55 pnpm lag:desktop's Chromium page, given a second project, lists both, makes the one chosen current, and answers each read from the library of the project it names", async () => {
  const library = (name) => ({
    projectTree: async () => ({ project: name }),
    changesSince: async (cursor) => ({ project: name, cursor }),
    frontCovers: async (id) => [`${name}:cover:${id}`],
    relatedNotes: async (id) => [`${name}:related:${id}`],
    inherited: async () => [`${name}:inherited`],
    arcViews: async () => [`${name}:arcs`],
    boardArcs: async (closed) => [`${name}:board:${closed}`],
    closedArcs: async (window) => [`${name}:closed:${window}`],
    holds: async () => [`${name}:holds`],
    prCutover: async () => ({ project: name }),
  });
  const storytree = { openProject: async (name) => library(name) };
  const openActivityLog = async () => ({ since: async (name, cursor) => ({ project: name, cursor }), close: async () => {} });
  const seeded = await libraryAnswers({ storytree, project: "lag-standard", other: "lag-other", openActivityLog });
  const { answers } = seeded;
  const both = ["lag-standard", "lag-other"];
  assert.deepEqual(await answers.listProjects(), both);
  assert.deepEqual(await answers.projectSelection(), { projects: both, current: "lag-standard" });
  assert.deepEqual(await answers.chooseProject("lag-other"), { projects: both, current: "lag-other" });
  assert.deepEqual(await answers.projectSelection(), { projects: both, current: "lag-other" }, "the choice stays");
  assert.deepEqual(await answers.chooseProject("lag-standard"), { projects: both, current: "lag-standard" });
  for (const name of both) {
    assert.deepEqual(await answers.projectTree(name), { project: name });
    assert.deepEqual(await answers.changesSince(name, 7), { project: name, cursor: 7 });
    assert.deepEqual(await answers.linesSince(name, 9), { project: name, cursor: 9 });
    assert.deepEqual(await answers.frontCovers(name, "cap_1"), [`${name}:cover:cap_1`]);
    assert.deepEqual(await answers.relatedNotes(name, "cap_1"), [`${name}:related:cap_1`]);
    assert.deepEqual(await answers.inherited(name), [`${name}:inherited`]);
    assert.deepEqual(await answers.arcViews(name), [`${name}:arcs`]);
    assert.deepEqual(await answers.boardArcs(name, true), [`${name}:board:true`]);
    assert.deepEqual(await answers.closedArcs(name, "w"), [`${name}:closed:w`]);
    assert.deepEqual(await answers.holds(name), [`${name}:holds`]);
    assert.deepEqual(await answers.prCutover(name), { project: name });
  }
  await seeded.close();

  const alone = await libraryAnswers({ storytree, project: "lag-standard", openActivityLog });
  assert.deepEqual(await alone.answers.listProjects(), ["lag-standard"], "without a second project only the one is listed");
  await alone.close();
});

test("8.56 pnpm lag:desktop's seeded library answers feedbackSetup with the corner offered and no declared surfaces", async () => {
  const storytree = { openProject: async () => ({}) };
  const openActivityLog = async () => ({ close: async () => {} });
  const seeded = await libraryAnswers({ storytree, project: "lag-standard", openActivityLog });
  try {
    assert.equal(typeof seeded.answers.feedbackSetup, "function", "the seeded answers carry feedbackSetup");
    assert.deepEqual(await seeded.answers.feedbackSetup(), { offered: true, surfaces: [] });
  } finally {
    await seeded.close();
  }
});
