import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { NEW_LINE } from "@storytree/library";
import { ACTIVITY_DATABASE, openActivityLog } from "@storytree/session-management";
import { chromium } from "playwright-core";
import { startApp, throwawayApp } from "./throwaway-app.mjs";
import { CLEAR_FIRST_LAUNCH } from "./src/main/smoke-first-launch.ts";
import { appMemory, PEAK_LIMIT_MB, weekBehindProblems } from "./week-behind.mjs";

const PROJECT = "week-behind";
const DEADLINE_MS = 180_000;
const SETTLE_MS = 6_000;
const QUIT_MS = 60_000;
const DAY_MS = 86_400_000;
const MISSED_AT_MOST = 10_000;

const PLAN = { stories: 42, capabilities: 272, contracts: 4_027, arcs: 1_555, increments: 6_222, updated: 3_855, closed: 6_054 };
const SIZES = { story: 900, capability: 900, contract: 897, arc: 964, increment: 2_216, updatedIncrement: 6_465, health: 866 };
const VERSIONS = { story: 2, capability: 2, contract: 1, arc: 2, increment: 4, health: 1 };
const GAP_CHANGES = 14_000;
const GAP = { incrementUpdated: 4_565, healthCreated: 1_556, healthUpdated: 1_185, contractUpdated: 539, incrementCreated: 514, contractCreated: 400, arcCreated: 132 };

const LINES = [
  ["door-answered", 63_161, 173], ["command-started", 57_774, 822], ["command-run", 57_439, 254], ["pool-looked", 17_640, 23],
  ["usage-measured", 16_513, 268], ["hook-times", 9_756, 5_938], ["branch-state", 7_306, 156], ["note-read", 3_971, 198],
  ["subagent-ended", 3_423, 245], ["subagent-started", 3_181, 303], ["file-edited", 3_037, 328], ["prompt-submitted", 2_692, 199],
  ["claimed", 2_648, 215], ["tool-called", 2_131, 107], ["tool-requested", 2_099, 317], ["turn-ended", 1_072, 176],
  ["session-started", 713, 205], ["session-named", 575, 101], ["session-ended", 518, 215], ["closed", 407, 121],
  ["closed-out", 379, 197], ["released", 233, 122], ["merged", 228, 169],
];
const CYCLE = 10_000;
const CYCLES = 30;
const SLOTS = 40;
const OPENING_A_SESSION = new Set(["session-started", "session-named"]);
const ENDING_A_SESSION = new Set(["released", "merged", "closed", "closed-out", "session-ended"]);
const PADDED = { "command-started": "command", "subagent-started": "task", "file-edited": "files", claimed: "reason", "closed-out": "why", "session-named": "title" };

const many = (count, make) => Array.from({ length: count }, (_, n) => make(n));
const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);
const WORDS = "The forest draws each story as an island and each capability as a tree on it. ";
const text = (length) => WORDS.repeat(Math.ceil(Math.max(1, length) / WORDS.length)).slice(0, Math.max(1, length));

let ids = 0;
const node = (type, fields, field, size) => ({ type, id: `${type}_${(++ids).toString(16).padStart(12, "0")}`, fields, field, size });
const created = (one) => ({ action: "created", ...one });
const updated = (one, fields = {}, size = one.size) => ({ action: "updated", ...one, size, fields: { ...one.fields, ...fields } });

const storyNode = (title) => node("story", { title }, "description", SIZES.story);
const capabilityNode = (title, story, fields = {}) => node("capability", { title, story: story.id, proposed: false, ...fields }, "description", SIZES.capability);
const contractNode = (title, capability) => node("contract", { title, capability: capability.id }, "description", SIZES.contract);
const arcNode = (n) => node("arc", { title: `Seeded arc ${n}`, intent: `Seeded intent ${n}`, endState: `Seeded end state ${n}` }, "description", SIZES.arc);
const incrementNode = (n, arc, capability, fields) =>
  node("increment", { arc: arc.id, title: `Seeded increment ${n}`, objective: `Seeded objective ${n}`, capabilities: [capability.id], ...fields }, "body", SIZES.increment);
const healthNode = (contract, column) =>
  ({ type: "health", id: `health_${contract.id}_${column}`, fields: { node: contract.id, column, state: "passing", by: "seed" }, field: "note", size: SIZES.health });

function dated(changes, [from, to], born) {
  return changes.map(({ action, type, id, fields, field, size }, n) => {
    const at = new Date(from + ((n + 1) / (changes.length + 1)) * (to - from)).toISOString();
    if (!born.has(id)) born.set(id, at);
    const record = { id, type, version: VERSIONS[type], fields: { ...fields, [field]: "" }, createdAt: born.get(id), updatedAt: at };
    record.fields[field] = text(size - JSON.stringify(record).length);
    return { action, record };
  });
}

function earlierPlan(parked) {
  const outcome = (n) => ({ date: parked.slice(0, 10), pr: `#${n}`, disposition: "landed" });
  const stories = many(PLAN.stories, (n) => storyNode(`Seeded story ${n + 1}`));
  const capabilities = [];
  for (let n = 0; n < PLAN.capabilities; n++) {
    const linked = n > 0 && n < PLAN.stories ? { dependsOn: [capabilities[n - 1].id] } : {};
    capabilities.push(capabilityNode(`${Math.floor(n / PLAN.stories) + 1} · Seeded capability ${n + 1}`, stories[n % PLAN.stories], linked));
  }
  const contracts = many(PLAN.contracts, (n) => {
    const capability = capabilities[n % PLAN.capabilities];
    return contractNode(`${Math.floor((n % PLAN.capabilities) / PLAN.stories) + 1}.${Math.floor(n / PLAN.capabilities) + 1} · Seeded contract ${n + 1}`, capability);
  });
  const arcs = many(PLAN.arcs, (n) => arcNode(n + 1));
  const first = many(PLAN.increments, (n) => {
    const born = n >= PLAN.updated && n < PLAN.closed ? { status: "closed", outcome: outcome(n) } : { status: "proposal", parked };
    return incrementNode(n + 1, arcs[n % PLAN.arcs], capabilities[n % PLAN.capabilities], born);
  });
  const closings = first.slice(0, PLAN.updated).map((one, n) => updated(one, { status: "closed", outcome: outcome(n) }, SIZES.updatedIncrement));
  const increments = first.map((one, n) => (n < PLAN.updated ? closings[n] : one));
  const health = contracts.map((contract) => healthNode(contract, "reported"));
  const changes = [...[...stories, ...capabilities, ...contracts, ...arcs, ...first, ...health].map(created), ...closings];
  return { changes, stories, capabilities, contracts, arcs, increments, health };
}

function gapPlan(plan, parked) {
  const share = (GAP_CHANGES - 2) / sum(Object.values(GAP));
  const counts = Object.fromEntries(Object.entries(GAP).map(([kind, count]) => [kind, Math.round(count * share)]));
  counts.incrementUpdated += GAP_CHANGES - 2 - sum(Object.values(counts));
  const { capabilities, contracts, arcs, increments, health } = plan;
  const newContracts = many(counts.contractCreated, (n) => contractNode(`Seeded later contract ${n + 1}`, capabilities[n % capabilities.length]));
  const kinds = [
    many(counts.arcCreated, (n) => created(arcNode(PLAN.arcs + n + 1))),
    many(counts.incrementCreated, (n) => created(incrementNode(PLAN.increments + n + 1, arcs[n % arcs.length], capabilities[n % capabilities.length], { status: "proposal", parked }))),
    newContracts.map(created),
    [...newContracts.map((contract) => healthNode(contract, "reported")), ...many(counts.healthCreated - newContracts.length, (n) => healthNode(contracts[n], "verified"))].map(created),
    many(counts.healthUpdated, (n) => updated(health[n], { state: n % 2 === 0 ? "failing" : "passing" })),
    many(counts.contractUpdated, (n) => updated(contracts[(n * 7) % contracts.length])),
    many(counts.incrementUpdated, (n) => updated(increments[n % increments.length], {}, SIZES.updatedIncrement)),
  ];
  const mixed = kinds.flatMap((changes) => changes.map((change, n) => ({ change, key: (n + 0.5) / changes.length }))).sort((a, b) => a.key - b.key).map(({ change }) => change);
  const story = storyNode("The new story");
  const capability = capabilityNode("1 · The new capability", story);
  return { changes: [...mixed, created(story), created(capability)], story: story.id };
}

function snapshotOf(events) {
  const records = new Map(events.map(({ record }) => [record.id, record]));
  return {
    format: "storytree-project-snapshot",
    version: 1,
    project: PROJECT,
    takenAt: new Date().toISOString(),
    records: [...records.values()],
    history: events.map(({ action, record }, n) => ({ seq: n + 1, recordId: record.id, type: record.type, action, record, actor: "session:seed", at: record.updatedAt })),
  };
}

function lineDetail(kind, n, increment, at) {
  const subagent = `sub-~session~-${Math.floor(n / SLOTS)}`;
  const reading = { at, harness: "claude-code", event: "PostToolUse", total: 412, parts: { startup: 210, connect: 96, write: 88, handoff: 18 } };
  const details = {
    "door-answered": { door: "tool", verb: "open", outcome: "answered", next: [] },
    "command-started": { command: "", call: `c${n}` },
    "command-run": { call: `c${n}` },
    "pool-looked": { ready: 1, free: 2 },
    "usage-measured": { context: { window: 1_000_000, tokens: 80_000, percent: 8 }, rateLimits: [{ kind: "five_hour", percentUsed: 12 }] },
    "hook-times": { readings: many(Math.round(5_900 / (JSON.stringify(reading).length + 1)), () => reading) },
    "branch-state": { of: "claude/~session~", open: false, how: "merged" },
    "note-read": { note: "note_000000000001", found: "search", read: "whole" },
    "subagent-ended": { subagent },
    "subagent-started": { subagent, type: "builder" },
    "tool-called": { tool: "Read" },
    "tool-requested": { tool: "Read", call: `t${n}`, agent: "orchestrator" },
    "session-started": { how: "startup", model: "claude-sonnet-5" },
    "session-ended": { reason: "other" },
    claimed: { increment, branch: "claude/~session~" },
    closed: { increment, disposition: "landed" },
    "closed-out": { safe: true, running: 0 },
    released: { increment },
    merged: { increment, holder: "~session~", branch: "claude/~session~", pr: 1 },
  };
  return details[kind] ?? {};
}

function padded(kind, detail, size) {
  const field = PADDED[kind] ?? "transcript";
  const filled = (words) => ({ ...detail, [field]: field === "files" ? [words] : words });
  const short = size - JSON.stringify(filled("")).length;
  return field === "transcript" && short <= 0 ? detail : filled(text(short));
}

function lineDeck(increments, at) {
  const total = sum(LINES.map(([, count]) => count));
  const counts = LINES.map(([, count]) => Math.max(1, Math.round((count / total) * CYCLE)));
  counts[0] += CYCLE - sum(counts);
  const lines = LINES.flatMap(([kind, , size], index) => many(counts[index], (n) => {
    const slot = n % SLOTS;
    const detail = padded(kind, lineDetail(kind, n, increments[slot].id, at), size);
    NEW_LINE.parse({ session: "seed", harness: "claude-code", source: "hook", kind, ...(kind === "command-run" ? { command: "pnpm test" } : {}), ...detail });
    const key = OPENING_A_SESSION.has(kind) ? 0 : ENDING_A_SESSION.has(kind) ? 1 : (n + 0.5) / counts[index];
    return { key, kind, slot, detail: JSON.stringify(detail) };
  }));
  return lines.sort((a, b) => a.key - b.key).map(({ kind, slot, detail }, n) => ({ n, kind, slot, detail }));
}

async function step(name, work) {
  const began = performance.now();
  const result = await work();
  console.log(`check-week-behind: ${name} took ${((performance.now() - began) / 1000).toFixed(1)} s`);
  return result;
}

const { Pool } = createRequire(path.resolve("packages/library/package.json"))("pg");

async function withDatabase(server, database, work) {
  const url = new URL(server);
  url.pathname = `/${database}`;
  const pool = new Pool({ connectionString: url.href, max: 1 });
  try {
    return await work(pool);
  } finally {
    await pool.end();
  }
}

const projectDatabase = (server, work) => withDatabase(server, `storytree_${PROJECT}`, work);
const activityDatabase = (server, work) => withDatabase(server, ACTIVITY_DATABASE, work);

async function addLines(server, deck, window, sessions) {
  await activityDatabase(server, async (pool) => {
    await pool.query(
      `INSERT INTO activity (project, at, session, harness, source, kind, folder, detail)
       SELECT $1, $2::timestamptz + ($3::timestamptz - $2::timestamptz) * ((c.c * $4::int + d.n)::float8 / ($4::int * $5::int)),
              s.session, 'claude-code', 'hook', d.kind, '/work/' || s.session, replace(d.detail, '~session~', s.session)::jsonb
         FROM generate_series(0, $5::int - 1) AS c(c)
        CROSS JOIN jsonb_to_recordset($6::jsonb) AS d(n int, kind text, slot int, detail text)
        CROSS JOIN LATERAL (SELECT $7::text || (c.c * $8::int + d.slot) AS session) AS s
        ORDER BY c.c, d.n`,
      [PROJECT, new Date(window[0]).toISOString(), new Date(window[1]).toISOString(), CYCLE, CYCLES, JSON.stringify(deck), sessions, SLOTS],
    );
    await pool.query("VACUUM (ANALYZE) activity");
  });
}

async function addChanges(server, events) {
  await projectDatabase(server, async (pool) => {
    const { rows: [{ last }] } = await pool.query("SELECT coalesce(max(seq), 0) AS last FROM record_event");
    for (let from = 0; from < events.length; from += 2_000) {
      await pool.query(
        `INSERT INTO record_event (record_id, type, action, record, actor, at)
         SELECT e.value->'record'->>'id', e.value->'record'->>'type', e.value->>'action', e.value->'record', 'session:seed', (e.value->'record'->>'updatedAt')::timestamptz
           FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS e(value, position)
          ORDER BY e.position`,
        [JSON.stringify(events.slice(from, from + 2_000))],
      );
    }
    await pool.query(
      `INSERT INTO record (id, type, version, fields, created_at, updated_at)
       SELECT DISTINCT ON (record_id) record_id, type, (record->>'version')::int, record->'fields', (record->>'createdAt')::timestamptz, (record->>'updatedAt')::timestamptz
         FROM record_event WHERE seq > $1 ORDER BY record_id, seq DESC
       ON CONFLICT (id) DO UPDATE SET fields = excluded.fields, updated_at = excluded.updated_at`,
      [last],
    );
    await pool.query("VACUUM (ANALYZE) record");
    await pool.query("VACUUM (ANALYZE) record_event");
  });
}

async function addNewSession(storytree) {
  const session = "the-new-session";
  const log = await openActivityLog(storytree);
  try {
    const own = { session, harness: "claude-code", source: "hook" };
    const at = new Date().toISOString();
    await log.appendMany(PROJECT, [
      { kind: "session-started", how: "startup" },
      { kind: "session-named", title: "The new session" },
      { kind: "prompt-submitted" },
      { kind: "tool-requested", tool: "Read", call: "new-1", agent: "orchestrator" },
    ].map((line) => ({ line: { ...own, ...line }, at })));
  } finally {
    await log.close();
  }
  return session;
}

async function look({ story, session, key }) {
  const drew = JSON.parse(document.body?.dataset.drew ?? "{}");
  const ready = document.body?.dataset.state === "ready";
  const said = [...document.querySelectorAll('[role="status"], [role="alert"], [data-surface-id="app-message"]')]
    .map((element) => element.textContent ?? "")
    .filter((line) => /could not be|cannot be reached|something went wrong/i.test(line));
  let kept;
  if (key !== undefined && (await indexedDB.databases()).some(({ name }) => name === "storytree.kept-readings")) {
    const asked = (request) => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const database = await asked(indexedDB.open("storytree.kept-readings"));
    try {
      kept = (await asked(database.transaction("folds").objectStore("folds").get(key)))?.last?.seq;
    } finally {
      database.close();
    }
  }
  return {
    ready,
    stories: drew.stories?.length ?? 0,
    story: ready && (drew.stories ?? []).includes(story),
    session: [...document.querySelectorAll("[data-session-id]")].some((element) => element.dataset.sessionId === session),
    arcs: document.querySelector(".arc-rail")?.dataset.arcState,
    said,
    kept,
  };
}

const within = (promise, ms) => Promise.race([promise, pause(Math.max(0, ms), undefined, { ref: false })]);

async function pageOf(browser, deadline) {
  while (Date.now() < deadline) {
    const page = browser.contexts().flatMap((context) => context.pages()).find((one) => !one.url().startsWith("devtools:"));
    if (page !== undefined) return page;
    await pause(100);
  }
  throw new Error("the app opened no window");
}

async function watch(page, args, done, deadline, running) {
  const seen = { story: false, session: false, said: new Set(), kept: undefined, doneAt: undefined };
  const began = Date.now();
  let asked;
  while (running() && Date.now() < (seen.doneAt === undefined ? deadline : seen.doneAt + SETTLE_MS)) {
    asked ??= page.evaluate(CLEAR_FIRST_LAUNCH).then(() => page.evaluate(look, args)).catch(() => null);
    const answer = await Promise.race([asked, pause(500)]);
    if (answer === undefined) continue;
    asked = undefined;
    if (answer !== null) {
      seen.story ||= answer.story;
      seen.session ||= answer.session;
      seen.kept = answer.kept ?? seen.kept;
      for (const line of answer.said) seen.said.add(line);
      if (seen.doneAt === undefined && done(answer)) {
        seen.doneAt = Date.now();
        console.log(`check-week-behind: the page showed what it was watched for after ${((seen.doneAt - began) / 1000).toFixed(1)} s`);
      }
    }
    await pause(500);
  }
  return seen;
}

async function opening(app, { args, done, screenshot }) {
  const child = startApp(["--remote-debugging-port=0"], { stdio: ["ignore", "pipe", "pipe"] });
  const sampling = appMemory({ pid: child.pid, pgdata: app.pgdata });
  let output = "";
  let stderr = "";
  let exit;
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve((exit = { code, signal }))));
  const drained = new Promise((resolve) => child.stderr.once("end", resolve));
  child.stdout.on("data", (chunk) => { output += chunk; });
  const listening = new Promise((resolve) => child.stderr.on("data", (chunk) => {
    output += chunk;
    stderr += chunk;
    const found = /DevTools listening on (ws:\/\/\S+)\s/.exec(stderr);
    if (found !== null) resolve(found[1]);
  }));
  let seen = { story: false, session: false, said: new Set(), kept: undefined };
  let memory;
  let ended;
  let hung = false;
  let browser;
  try {
    const deadline = Date.now() + DEADLINE_MS;
    const endpoint = await within(Promise.race([listening, exited.then(() => undefined)]), deadline - Date.now());
    if (endpoint === undefined) throw new Error("the app offered no debugging port");
    browser = await chromium.connectOverCDP(endpoint, { timeout: Math.max(1, deadline - Date.now()) });
    const page = await pageOf(browser, deadline);
    seen = await watch(page, args, done, deadline, () => exit === undefined);
    memory = sampling.stop();
    await page.screenshot({ path: screenshot, timeout: 60_000 }).catch((error) => console.log(`check-week-behind: no screenshot: ${error.message}`));
  } catch (error) {
    console.log(`check-week-behind: the app could not be watched: ${error.message}`);
  } finally {
    memory ??= sampling.stop();
    ended = exit;
    if (exit === undefined) {
      child.kill("SIGTERM");
      if ((await within(exited, QUIT_MS)) === undefined) {
        hung = true;
        child.kill("SIGKILL");
        await exited;
      }
    }
    await within(drained, 5_000);
    await browser?.close().catch(() => {});
  }
  return { ...seen, memory, ended, output, stderr, hung };
}

function read(file) {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

function loggedErrors(home, stderr) {
  const written = new Set(stderr.split("\n").map((line) => line.trimEnd()));
  const entries = ["app.log.1", "app.log"].map((file) => read(path.join(home, file))).join("")
    .split(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z /m).map((entry) => entry.trimEnd()).filter((entry) => entry !== "");
  return [...new Set(entries.filter((entry) => written.has(entry.split("\n")[0].trimEnd())))];
}

async function endPostgres(pgdata) {
  const file = path.join(pgdata, "postmaster.pid");
  const pid = Number(read(file).split("\n")[0]);
  if (!(pid > 0)) return;
  try {
    process.kill(pid, "SIGQUIT");
  } catch {
    return;
  }
  for (let tries = 0; tries < 100 && existsSync(file); tries++) await pause(100);
}

const peakOf = (memory) => `${Math.round(memory.peakMb)} MB (${Object.entries(memory.split).map(([kind, mb]) => `${kind} ${Math.round(mb)}`).join(", ")})`;

const results = path.resolve(process.env.STORYTREE_WEEK_BEHIND_OUT ?? ".pgtest/week-behind");
mkdirSync(results, { recursive: true });
const app = await throwawayApp("storytree-week-behind-");
let problems;
try {
  const now = Date.now();
  const before = [now - 35 * DAY_MS, now - 7 * DAY_MS];
  const gap = [before[1], now - 60_000];
  const parked = new Date(before[0]).toISOString();
  const born = new Map();
  const plan = earlierPlan(parked);
  const claimed = plan.increments.slice(-SLOTS);

  await app.seeded(async (storytree, server) => {
    await step("seeding the project before the gap", () => storytree.restore(PROJECT, snapshotOf(dated(plan.changes, before, born))));
    await step("opening the activity log", async () => (await openActivityLog(storytree)).close());
    await step(`adding ${CYCLES * CYCLE} earlier lines`, () => addLines(server, lineDeck(claimed, parked), before, "seed-earlier-"));
  });

  const first = await step("the first opening", () => opening(app, {
    args: { key: `storytree.page-reading.v1:${PROJECT}` },
    done: (page) => page.ready && page.stories >= PLAN.stories && page.arcs === "ready" && page.kept !== undefined && read(path.join(app.home, "app.log")).includes("backups: "),
    screenshot: path.join(results, "first-opening.png"),
  }));

  const missed = gapPlan(plan, parked);
  let session;
  let newest;
  await app.seeded(async (storytree, server) => {
    await step(`adding ${missed.changes.length} changes`, () => addChanges(server, dated(missed.changes, gap, born)));
    await step(`adding ${CYCLES * CYCLE} missed lines`, () => addLines(server, lineDeck(claimed, new Date(gap[0]).toISOString()), gap, "seed-missed-"));
    session = await addNewSession(storytree);
    newest = await activityDatabase(server, async (pool) => Number((await pool.query("SELECT max(seq) AS newest FROM activity WHERE project = $1", [PROJECT])).rows[0].newest));
  });
  console.log(`check-week-behind: the first opening kept its reading up to line ${first.kept}; the log now ends at line ${newest}`);

  const second = await step("the second opening", () => opening(app, {
    args: { story: missed.story, session },
    done: (page) => page.story && page.session,
    screenshot: path.join(results, "screenshot.png"),
  }));

  const openings = [first, second];
  const errors = loggedErrors(app.home, openings.map(({ stderr }) => stderr).join("\n"));
  if (openings.some(({ hung }) => hung)) errors.push(`the app did not quit within ${QUIT_MS / 1000} s of being told to`);
  writeFileSync(path.join(results, "output.txt"), openings.map(({ output }, n) => `--- opening ${n + 1} ---\n${output}`).join(""));
  writeFileSync(path.join(results, "memory.json"), JSON.stringify({ limitMb: PEAK_LIMIT_MB, first: first.memory, second: second.memory }));
  for (const file of ["app.log", "app.log.1"]) if (existsSync(path.join(app.home, file))) copyFileSync(path.join(app.home, file), path.join(results, file));
  console.log(`check-week-behind: the first opening peaked at ${peakOf(first.memory)}`);
  console.log(`check-week-behind: the second opening, a week behind, peaked at ${peakOf(second.memory)}`);

  problems = weekBehindProblems({
    kept: first.kept !== undefined && newest - first.kept > MISSED_AT_MOST,
    shown: { story: second.story, session: second.session },
    deadlineMs: DEADLINE_MS,
    said: [...new Set(openings.flatMap((one) => [...one.said]))],
    errors,
    ended: second.ended ?? first.ended,
    memory: second.memory,
    limitMb: PEAK_LIMIT_MB,
  });
} finally {
  await endPostgres(app.pgdata);
  app.remove();
}
for (const problem of problems) console.error(`check-week-behind: ${problem}`);
console.log(`check-week-behind: ${problems.length === 0 ? "passed" : "failed"}; what it saw is in ${results}`);
process.exit(problems.length === 0 ? 0 : 1);
