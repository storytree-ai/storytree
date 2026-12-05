import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

import { connect, type Storytree } from "@storytree/library";
import { removeTemp, waitUntil } from "@storytree/test-waits";

import { liveReadings, planUsageStore, type PlanUsageDb, type PlanUsageReading } from "./index.js";
import * as planUsage from "./index.js";

interface KimiApi {
  recordKimiUsage(db: PlanUsageDb, payload: unknown, options: { machine: string; now: Date }): Promise<unknown>;
  readKimiUsage(options: { command: string }): Promise<unknown>;
  kimiUsage: { start(host: { log(line: string): void; stopping: AbortSignal }): Promise<unknown> | unknown };
}
const kimi = planUsage as unknown as KimiApi;

const NOW = new Date("2026-12-04T09:00:00.000Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

const PAYLOAD = {
  code: 0,
  msg: "success",
  data: {
    kind: "ok",
    quota: {
      usages: {
        limit5h: { usedRatio: 0, resetAt: "2026-12-04T10:47:25Z" },
        monthTotal: { usedRatio: 0.2482, resetAt: "2027-01-02T00:00:00Z" },
        monthCode: { usedRatio: 0.2478, resetAt: "2027-01-02T00:00:00Z" },
      },
      extraUsage: null,
    },
  },
  request_id: "r1",
};

const usagesOf = (monthTotal: unknown, limit5h: unknown) => ({ ...PAYLOAD, data: { kind: "ok", quota: { usages: { limit5h, monthTotal, monthCode: { usedRatio: 0.99, resetAt: "2027-01-02T00:00:00Z" } }, extraUsage: null } } });
const windowOf = (usedRatio: unknown, resetAt: unknown) => ({ usedRatio, resetAt });
const GOOD_MONTH = windowOf(0.25, "2027-01-02T00:00:00Z");
const GOOD_FIVE = windowOf(0.5, "2026-12-04T10:47:25Z");

const inOrder = (readings: PlanUsageReading[]) => [...readings].sort((a, b) => a.window.localeCompare(b.window));

async function database(t: TestContext) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const server = await connect({ url });
  t.after(() => server.close());
  const tag = randomBytes(4).toString("hex");
  const own: Pick<Storytree, "ownDatabase"> = { ownDatabase: (name, options) => server.ownDatabase(`${name}-${tag}`, options) };
  return planUsageStore(own);
}

test("1.3 · the monthly total and five-hour windows of a usage payload are recorded for Kimi, each with its percent, reset, source, machine and the local fetch time, never the month's code window", async (t) => {
  const db = await database(t);
  await kimi.recordKimiUsage(db, PAYLOAD, { machine: "mint", now: NOW });
  assert.deepEqual(inOrder(await liveReadings(db, NOW)), [
    { engine: "kimi", window: "five-hours", percent: 0, resetsAt: "2026-12-04T10:47:25.000Z", source: "Kimi Code CLI usage route", machine: "mint", seenAt: NOW.toISOString() },
    { engine: "kimi", window: "month", percent: 24.82, resetsAt: "2027-01-02T00:00:00.000Z", source: "Kimi Code CLI usage route", machine: "mint", seenAt: NOW.toISOString() },
  ]);
  await kimi.recordKimiUsage(db, usagesOf(windowOf(0.3, "2027-01-02T00:00:00Z"), windowOf(1, "2026-12-04T15:00:00Z")), { machine: "mint", now: at(15) });
  assert.deepEqual(inOrder(await liveReadings(db, at(16))).map(({ window, percent, resetsAt, seenAt }) => ({ window, percent, resetsAt, seenAt })), [
    { window: "five-hours", percent: 100, resetsAt: "2026-12-04T15:00:00.000Z", seenAt: at(15).toISOString() },
    { window: "month", percent: 30, resetsAt: "2027-01-02T00:00:00.000Z", seenAt: at(15).toISOString() },
  ]);
});

test("1.3 · a payload with no monthly total records no month reading even when the month's code window is there", async (t) => {
  const db = await database(t);
  await kimi.recordKimiUsage(db, { ...PAYLOAD, data: { kind: "ok", quota: { usages: { limit5h: GOOD_FIVE, monthCode: GOOD_MONTH } } } }, { machine: "mint", now: NOW });
  assert.deepEqual((await liveReadings(db, NOW)).map(({ window }) => window), ["five-hours"]);
});

test("1.3 · a payload of kind error records nothing, even carrying windows and a success code", async (t) => {
  const db = await database(t);
  const errors: unknown[] = [
    { code: 0, msg: "success", data: { kind: "error", quota: { usages: { limit5h: GOOD_FIVE, monthTotal: GOOD_MONTH } } } },
    { code: 0, msg: "success", data: { kind: "error" } },
    { code: 0, msg: "success", data: { kind: "unauthorized", quota: { usages: { limit5h: GOOD_FIVE, monthTotal: GOOD_MONTH } } } },
    { code: 0, msg: "success", data: null },
    { code: 0, msg: "success" },
    null,
    "ok",
    42,
  ];
  for (const payload of errors) await kimi.recordKimiUsage(db, payload, { machine: "mint", now: NOW });
  assert.deepEqual(await liveReadings(db, NOW), []);
});

test("1.3 · a window that is missing or malformed records nothing for it, the other is still recorded, and an earlier reading of the malformed window stays as it was", async (t) => {
  const db = await database(t);
  await kimi.recordKimiUsage(db, usagesOf(windowOf(0.25, "2027-01-02T00:00:00Z"), windowOf(0.1, "2026-12-04T10:00:00Z")), { machine: "mint", now: NOW });
  const bad: [string, unknown][] = [
    ["a ratio below 0", windowOf(-0.01, "2027-02-01T00:00:00Z")],
    ["a ratio above 1", windowOf(1.01, "2027-02-01T00:00:00Z")],
    ["a ratio that is a string", windowOf("0.5", "2027-02-01T00:00:00Z")],
    ["a ratio that is null", windowOf(null, "2027-02-01T00:00:00Z")],
    ["a missing ratio", { resetAt: "2027-02-01T00:00:00Z" }],
    ["a reset that is not a date", windowOf(0.5, "soon")],
    ["a reset that is a number", windowOf(0.5, 1_800_000_000)],
    ["a reset that is empty", windowOf(0.5, "")],
    ["a missing reset", { usedRatio: 0.5 }],
    ["a window that is null", null],
    ["a window that is a number", 7],
    ["a window that is missing", undefined],
  ];
  let step = 0;
  for (const [what, broken] of bad) {
    step += 1;
    await kimi.recordKimiUsage(db, usagesOf(broken, windowOf(step / 16, "2026-12-04T11:00:00Z")), { machine: "mint", now: at(step) });
    const live = inOrder(await liveReadings(db, at(step)));
    assert.deepEqual(live.map(({ window, percent, seenAt }) => ({ window, percent, seenAt })), [
      { window: "five-hours", percent: step * 6.25, seenAt: at(step).toISOString() },
      { window: "month", percent: 25, seenAt: NOW.toISOString() },
    ], `${what} in the month`);
  }
  for (const [what, broken] of bad) {
    step += 1;
    await kimi.recordKimiUsage(db, usagesOf(windowOf(0.4, "2027-02-01T00:00:00Z"), broken), { machine: "mint", now: at(step) });
    const live = inOrder(await liveReadings(db, at(step)));
    assert.deepEqual(live.map(({ window, percent, seenAt }) => ({ window, percent, seenAt })), [
      { window: "five-hours", percent: bad.length * 6.25, seenAt: at(bad.length).toISOString() },
      { window: "month", percent: 40, seenAt: at(step).toISOString() },
    ], `${what} in the five hours`);
  }
});

test("1.3 · a ratio of exactly 0 and of exactly 1 are recorded as 0 and 100 percent", async (t) => {
  const db = await database(t);
  await kimi.recordKimiUsage(db, usagesOf(windowOf(1, "2027-01-02T00:00:00Z"), windowOf(0, "2026-12-04T10:00:00Z")), { machine: "mint", now: NOW });
  assert.deepEqual(inOrder(await liveReadings(db, NOW)).map(({ window, percent }) => ({ window, percent })), [{ window: "five-hours", percent: 0 }, { window: "month", percent: 100 }]);
});

interface Fake {
  readonly command: string;
  readonly token: string;
  pid(): Promise<number>;
  args(): Promise<string[]>;
  requests(): Promise<{ method: string; url: string; authorization?: string }[]>;
}

const PROCESS_SKIP = process.platform === "win32" ? "platform:win32; a fake kimi executable needs a POSIX shebang; the reading's behaviour is covered on the other platforms" : false;

async function fakeKimi(t: TestContext, serves: { status: number; body: string; printed?: string; expected?: string; exit?: boolean; readyLine?: string }, commandPath?: string): Promise<Fake> {
  const folder = await mkdtemp(join(tmpdir(), "fake-kimi-"));
  t.after(() => removeTemp(folder));
  const token = `tok_${randomBytes(12).toString("hex")}`;
  const config = {
    token: serves.printed ?? token,
    expect: serves.expected ?? serves.printed ?? token,
    status: serves.status,
    body: serves.body,
    exit: serves.exit === true,
    readyLine: serves.readyLine,
    pidFile: join(folder, "pid"),
    argsFile: join(folder, "args"),
    requestsFile: join(folder, "requests"),
  };
  const command = commandPath ?? join(folder, "kimi");
  await mkdir(dirname(command), { recursive: true });
  await writeFile(
    command,
    `#!${process.execPath}
const http = require("node:http");
const fs = require("node:fs");
const config = ${JSON.stringify(config)};
const args = process.argv.slice(2);
if (args[0] !== "web" || !args.includes("--json")) process.exit(2);
fs.writeFileSync(config.pidFile, String(process.pid));
fs.writeFileSync(config.argsFile, JSON.stringify(args));
if (config.exit) process.exit(17);
const server = http.createServer((req, res) => {
  fs.appendFileSync(config.requestsFile, JSON.stringify({ method: req.method, url: req.url, authorization: req.headers.authorization }) + "\\n");
  if (req.method !== "GET" || req.url.split("?")[0] !== "/api/v1/oauth/usage" || req.headers.authorization !== "Bearer " + config.expect) {
    res.writeHead(401, { "content-type": "application/json" });
    res.end("{}");
    return;
  }
  res.writeHead(config.status, { "content-type": "application/json" });
  res.end(config.body);
});
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  const ready = JSON.stringify({ origin: "http://127.0.0.1:" + port, ws_url: "ws://127.0.0.1:" + port + "/ws", token: config.token, kimi_agent_protocol_version: "1.0.0" });
  console.log(config.readyLine === undefined ? ready : config.readyLine.replaceAll("{token}", config.token));
});
`,
  );
  await chmod(command, 0o755);
  t.after(async () => {
    const pid = Number(await readFile(config.pidFile, "utf8").catch(() => ""));
    if (pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
  });
  return {
    command,
    token: config.token,
    pid: async () => Number(await readFile(config.pidFile, "utf8")),
    args: async () => JSON.parse(await readFile(config.argsFile, "utf8")) as string[],
    requests: async () => (await readFile(config.requestsFile, "utf8").catch(() => "")).split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as { method: string; url: string; authorization?: string }),
  };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const stopped = (pid: number) => waitUntil(async () => !alive(pid), 10_000, `the fake kimi (pid ${pid}) to be stopped`);

test("1.3 · reading starts kimi's web server in its json mode, asks its usage route with the bearer token its ready line gave, returns the payload and stops the process it started", { skip: PROCESS_SKIP }, async (t) => {
  const fake = await fakeKimi(t, { status: 200, body: JSON.stringify(PAYLOAD) });
  assert.deepEqual(await kimi.readKimiUsage({ command: fake.command }), PAYLOAD);
  const args = await fake.args();
  assert.equal(args[0], "web");
  assert.ok(args.includes("--json"), JSON.stringify(args));
  assert.deepEqual(await fake.requests(), [{ method: "GET", url: "/api/v1/oauth/usage", authorization: `Bearer ${fake.token}` }]);
  await stopped(await fake.pid());
});

test("1.3 · a command that cannot be spawned rejects that it could not be started, without naming its token-bearing command or a bearer header", { skip: PROCESS_SKIP }, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "missing-kimi-"));
  t.after(() => removeTemp(folder));
  const token = `tok_${randomBytes(12).toString("hex")}`;
  const logged: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) t.mock.method(console, method, (...parts: unknown[]) => void logged.push(parts.map(String).join(" ")));
  const error = await kimi.readKimiUsage({ command: join(folder, token) }).then(() => undefined, (thrown: unknown) => thrown);
  assert.ok(error instanceof Error, "a spawn failure rejects");
  assert.equal(error.message, "kimi could not be started");
  const said = [error.message, error.stack ?? "", String((error as { cause?: unknown }).cause ?? ""), ...logged].join("\n");
  assert.ok(!said.includes(token), "the token-bearing command is not said");
  assert.doesNotMatch(said, /bearer/i);
});

test("1.3 · a child that closes before its ready line rejects, stops the child it started and leaks neither its token nor a bearer header", { skip: PROCESS_SKIP }, async (t) => {
  const fake = await fakeKimi(t, { status: 200, body: JSON.stringify(PAYLOAD), exit: true });
  const logged: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) t.mock.method(console, method, (...parts: unknown[]) => void logged.push(parts.map(String).join(" ")));
  const error = await kimi.readKimiUsage({ command: fake.command }).then(() => undefined, (thrown: unknown) => thrown);
  assert.ok(error instanceof Error, "an early close rejects");
  assert.equal(error.message, "kimi ended before it was ready");
  await stopped(await fake.pid());
  assert.deepEqual(await fake.requests(), []);
  const said = [error.message, error.stack ?? "", String((error as { cause?: unknown }).cause ?? ""), ...logged].join("\n");
  assert.ok(!said.includes(fake.token), "the token is not said");
  assert.doesNotMatch(said, /bearer/i);
});

test("1.3 · an invalid ready line rejects, stops the child it started and leaks neither the token on that line nor a bearer header", { skip: PROCESS_SKIP }, async (t) => {
  const fake = await fakeKimi(t, { status: 200, body: JSON.stringify(PAYLOAD), readyLine: "not-json {token}" });
  const logged: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) t.mock.method(console, method, (...parts: unknown[]) => void logged.push(parts.map(String).join(" ")));
  const error = await kimi.readKimiUsage({ command: fake.command }).then(() => undefined, (thrown: unknown) => thrown);
  assert.ok(error instanceof Error, "an invalid ready line rejects");
  assert.equal(error.message, "kimi's ready line was not the origin and token expected");
  await stopped(await fake.pid());
  assert.deepEqual(await fake.requests(), []);
  const said = [error.message, error.stack ?? "", String((error as { cause?: unknown }).cause ?? ""), ...logged].join("\n");
  assert.ok(!said.includes(fake.token), "the token on the invalid line is not said");
  assert.doesNotMatch(said, /bearer/i);
});

test("1.3 · a reading that fails (not JSON, an HTTP 500, a token the route refuses) throws, stops the process it started, and neither its error nor any log line carries the token or the bearer header", { skip: PROCESS_SKIP }, async (t) => {
  const failures: [string, { status: number; body: string; printed?: string; expected?: string }][] = [
    ["a body that is not JSON", { status: 200, body: "<html>not json</html>" }],
    ["an HTTP 500", { status: 500, body: "boom" }],
    ["a token the route refuses", { status: 200, body: JSON.stringify(PAYLOAD), expected: "another" }],
  ];
  for (const [what, serves] of failures) {
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) t.mock.method(console, method, (...parts: unknown[]) => void logged.push(parts.map(String).join(" ")));
    const fake = await fakeKimi(t, serves);
    const error = await kimi.readKimiUsage({ command: fake.command }).then(() => undefined, (thrown: unknown) => thrown);
    assert.ok(error instanceof Error, `${what} throws`);
    await stopped(await fake.pid());
    const said = [error.message, error.stack ?? "", String((error as { cause?: unknown }).cause ?? ""), ...logged].join("\n");
    assert.ok(!said.includes(fake.token), `${what}: the token is not said`);
    assert.ok(!/bearer/i.test(said), `${what}: the bearer header is not said`);
    t.mock.restoreAll();
  }
});

test("1.3 · a successful reading logs nothing with the token, and the readings recorded from it never contain it", { skip: PROCESS_SKIP }, async (t) => {
  const db = await database(t);
  const logged: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) t.mock.method(console, method, (...parts: unknown[]) => void logged.push(parts.map(String).join(" ")));
  const fake = await fakeKimi(t, { status: 200, body: JSON.stringify(PAYLOAD) });
  await kimi.recordKimiUsage(db, await kimi.readKimiUsage({ command: fake.command }), { machine: "mint", now: NOW });
  t.mock.restoreAll();
  assert.equal((await liveReadings(db, NOW)).length, 2);
  assert.ok(!JSON.stringify(await liveReadings(db, NOW)).includes(fake.token));
  assert.ok(!logged.join("\n").includes(fake.token));
});

test("1.3 · the kimi-usage service, with no kimi binary to be found and a directory named kimi on PATH, logs the explicit not-found line and records nothing without throwing", async (t) => {
  const empty = await mkdtemp(join(tmpdir(), "no-kimi-"));
  await mkdir(join(empty, "home"));
  await mkdir(join(empty, "path", "kimi"), { recursive: true });
  t.after(() => removeTemp(empty));
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.PATH = join(empty, "path");
  process.env.HOME = join(empty, "home");
  process.env.USERPROFILE = join(empty, "home");
  const lines: string[] = [];
  await kimi.kimiUsage.start({ log: (line) => void lines.push(line), stopping: new AbortController().signal });
  assert.deepEqual(lines, ["kimi usage: kimi was not found on PATH or in ~/.kimi-code/bin, so no Kimi plan usage is recorded"]);
});

test("1.3 · the service discovers kimi in ~/.kimi-code/bin with PATH empty, records both windows through the configured library, stops the child and closes its library connection", { skip: PROCESS_SKIP }, async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "run the tests via `pnpm test`, which starts a local Postgres");
  const root = await mkdtemp(join(tmpdir(), "kimi-service-"));
  t.after(() => removeTemp(root));
  const home = join(root, "home");
  const storytreeHome = join(root, "storytree");
  await mkdir(storytreeHome);
  const address = new URL(url);
  const password = decodeURIComponent(address.password);
  address.password = "";
  await writeFile(join(storytreeHome, "settings.json"), JSON.stringify({ library: { location: "postgres", address: address.href } }));
  const fake = await fakeKimi(t, { status: 200, body: JSON.stringify(PAYLOAD) }, join(home, ".kimi-code", "bin", "kimi"));
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, STORYTREE_HOME: process.env.STORYTREE_HOME, PGPASSWORD: process.env.PGPASSWORD };
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.PATH = "";
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.STORYTREE_HOME = storytreeHome;
  process.env.PGPASSWORD = password;
  const observer = await connect({ url });
  t.after(() => observer.close());
  const observerDb = await observer.ownDatabase(`storytree-observer-${randomBytes(4).toString("hex")}`);
  const held = async () => (await observerDb.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend' AND application_name LIKE $2", ["storytree-plan-usage", `storytree % ${process.pid}%`])).rows[0]!.n;
  assert.equal(await held(), 0, "the service has no connection before it starts");
  const lines: string[] = [];
  await kimi.kimiUsage.start({ log: (line) => void lines.push(line), stopping: new AbortController().signal });
  assert.deepEqual(lines, ["kimi usage: recorded month 25%, five hours 0%"]);
  assert.ok(!lines.join("\n").includes(fake.token));
  await stopped(await fake.pid());
  await waitUntil(async () => (await held()) === 0, 3_000, "the service's library connection to be closed");
  assert.deepEqual(await fake.requests(), [{ method: "GET", url: "/api/v1/oauth/usage", authorization: `Bearer ${fake.token}` }]);
  const server = await connect({ url });
  t.after(() => server.close());
  const db = await planUsageStore(server);
  assert.deepEqual(inOrder((await liveReadings(db, NOW)).filter(({ engine }) => engine === "kimi")).map(({ window, percent, resetsAt, source, machine }) => ({ window, percent, resetsAt, source, machine })), [
    { window: "five-hours", percent: 0, resetsAt: "2026-12-04T10:47:25.000Z", source: "Kimi Code CLI usage route", machine: hostname() },
    { window: "month", percent: 24.82, resetsAt: "2027-01-02T00:00:00.000Z", source: "Kimi Code CLI usage route", machine: hostname() },
  ]);
});

test("1.3 · the service whose library is missing logs that the reading could not be recorded, stops the child and leaks no token", { skip: PROCESS_SKIP }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kimi-no-library-"));
  t.after(() => removeTemp(root));
  const home = join(root, "home");
  await mkdir(home);
  const fake = await fakeKimi(t, { status: 200, body: JSON.stringify(PAYLOAD) });
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, STORYTREE_HOME: process.env.STORYTREE_HOME };
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.PATH = dirname(fake.command);
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.STORYTREE_HOME = join(root, "storytree");
  const lines: string[] = [];
  await kimi.kimiUsage.start({ log: (line) => void lines.push(line), stopping: new AbortController().signal });
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^kimi usage: read, but the library is not reachable: /);
  assert.ok(!lines[0]!.includes(fake.token));
  assert.doesNotMatch(lines[0]!, /bearer/i);
  await stopped(await fake.pid());
});

test("1.3 · the service whose usage route fails logs the route failure, stops the child and leaks no token", { skip: PROCESS_SKIP }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kimi-route-failure-"));
  t.after(() => removeTemp(root));
  const home = join(root, "home");
  await mkdir(home);
  const fake = await fakeKimi(t, { status: 500, body: "boom" });
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, STORYTREE_HOME: process.env.STORYTREE_HOME };
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.PATH = dirname(fake.command);
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.STORYTREE_HOME = join(root, "storytree");
  const lines: string[] = [];
  await kimi.kimiUsage.start({ log: (line) => void lines.push(line), stopping: new AbortController().signal });
  assert.deepEqual(lines, ["kimi usage: not recorded: kimi's usage route answered 500"]);
  assert.ok(!lines[0]!.includes(fake.token));
  assert.doesNotMatch(lines[0]!, /bearer/i);
  await stopped(await fake.pid());
});
