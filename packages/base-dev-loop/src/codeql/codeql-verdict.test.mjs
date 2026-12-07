import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { codeqlVerdict, failsCheck, readAlerts } from "./codeql-verdict.mjs";

const script = fileURLToPath(new URL("./codeql-verdict.mjs", import.meta.url));

const alert = (number, level, severity = "warning") => ({
  number,
  rule: { id: `js/rule-${number}`, severity, security_severity_level: level, description: `secret description ${number}` },
});

test("5.4 · an alert fails the check at security severity high or critical, or at severity error when it has no security severity; medium, low, warning and note do not", () => {
  assert.equal(failsCheck(alert(1, "critical")), true);
  assert.equal(failsCheck(alert(1, "high")), true);
  assert.equal(failsCheck(alert(1, "medium", "error")), false, "a security severity decides, whatever the severity");
  assert.equal(failsCheck(alert(1, "low", "error")), false);
  assert.equal(failsCheck(alert(1, undefined, "error")), true);
  assert.equal(failsCheck(alert(1, null, "error")), true);
  assert.equal(failsCheck(alert(1, undefined, "warning")), false);
  assert.equal(failsCheck(alert(1, undefined, "note")), false);
});

test("5.4 · the verdict is red exactly when the ref has an alert at the failing level that main does not, naming the numbers ascending and no alert text", () => {
  const onRef = [alert(30, "high"), alert(12, "critical"), alert(21, "high"), alert(40, "medium"), alert(41, undefined, "warning"), alert(50, "high")];
  const onMain = [alert(21, "high"), alert(60, "high")];
  const verdict = codeqlVerdict({ enabled: "true", ref: "refs/pull/9/merge", onRef, onMain: onMain });
  assert.equal(verdict.red, true);
  assert.deepEqual(verdict.alerts, [12, 30, 50]);
  assert.match(verdict.reason, /#12/);
  assert.match(verdict.reason, /#30/);
  assert.match(verdict.reason, /#50/);
  assert.doesNotMatch(verdict.reason, /#21|#40|#41|#60/);
  assert.doesNotMatch(verdict.reason, /js\/rule|secret description/);

  const green = codeqlVerdict({ enabled: "true", ref: "refs/pull/9/merge", onRef: [alert(21, "high"), alert(40, "medium"), alert(41, undefined, "note")], onMain });
  assert.equal(green.red, false);
  assert.deepEqual(green.alerts, []);
  const clean = codeqlVerdict({ enabled: "true", ref: "refs/pull/9/merge", onRef: [], onMain });
  assert.equal(clean.red, false);
});

test("5.4 · main's own ref is judged against itself and is green, and anything but the string true judges nothing", () => {
  const high = [alert(7, "critical")];
  const main = codeqlVerdict({ enabled: "true", ref: "refs/heads/main" });
  assert.equal(main.red, false);
  assert.deepEqual(main.alerts, []);
  assert.equal(codeqlVerdict({ enabled: "true", ref: "refs/heads/main", onRef: high, onMain: [] }).red, false);
  for (const enabled of [undefined, "", "false", "True", "1", "TRUE"]) {
    const off = codeqlVerdict({ enabled, ref: "refs/pull/9/merge", onRef: high, onMain: [] });
    assert.equal(off.red, false, `enabled ${JSON.stringify(enabled)}`);
    assert.deepEqual(off.alerts, []);
    assert.match(off.reason, /nothing/i);
  }
});

test("5.4 · every page of a ref's open CodeQL alerts is read with the bearer token until a page holds fewer than 100, and a failed read throws naming its status", async () => {
  const pages = { 1: Array.from({ length: 100 }, (_, i) => alert(i + 1, "high")), 2: Array.from({ length: 100 }, (_, i) => alert(i + 101, "high")), 3: [alert(201, "high")] };
  const asked = [];
  const fetch = async (url, init) => {
    asked.push({ url: String(url), headers: init?.headers });
    const page = Number(new URL(url).searchParams.get("page"));
    return { ok: true, status: 200, json: async () => pages[page] };
  };
  const read = await readAlerts("refs/pull/9/merge", { fetch, token: "tok123", api: "https://api.example.test", repo: "o/r" });
  assert.deepEqual(read.map((one) => one.number), Array.from({ length: 201 }, (_, i) => i + 1));
  assert.deepEqual(asked.map((one) => one.url), [1, 2, 3].map((page) =>
    `https://api.example.test/repos/o/r/code-scanning/alerts?ref=refs%2Fpull%2F9%2Fmerge&state=open&tool_name=CodeQL&per_page=100&page=${page}`));
  for (const one of asked) assert.equal(one.headers.Authorization, "Bearer tok123");

  const exact = async (url) => ({ ok: true, status: 200, json: async () => (new URL(url).searchParams.get("page") === "1" ? pages[1] : []) });
  assert.equal((await readAlerts("refs/heads/main", { fetch: exact, token: "t", api: "https://a.test", repo: "o/r" })).length, 100, "a full page asks for the next");

  const refused = async () => ({ ok: false, status: 403, json: async () => ({ message: "Resource not accessible" }) });
  await assert.rejects(readAlerts("refs/heads/main", { fetch: refused, token: "t", api: "https://a.test", repo: "o/r" }), /403/);
});

const run = (args, env) => new Promise((resolve) => {
  execFile(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" }, (error, stdout, stderr) => {
    resolve({ code: error ? error.code : 0, out: stdout, err: stderr });
  });
});

const serve = async (alertsByRef, status = 200) => {
  const asked = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    asked.push({ path: url.pathname, ref: url.searchParams.get("ref"), auth: request.headers.authorization });
    response.writeHead(status, { "content-type": "application/json" });
    const page = Number(url.searchParams.get("page"));
    response.end(JSON.stringify(status === 200 ? (page === 1 ? alertsByRef[url.searchParams.get("ref")] ?? [] : []) : { message: "boom" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { asked, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
};

test("5.4 · the command line's read writes ref.json and main.json from the alerts API, and reads nothing when not enabled or on main", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codeql-read-"));
  const api = await serve({ "refs/pull/9/merge": [alert(12, "high")], "refs/heads/main": [alert(3, "critical")] });
  try {
    const env = { CODEQL_ADVANCED_SETUP: "true", CODEQL_REF: "refs/pull/9/merge", GITHUB_TOKEN: "tok9", GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: api.url };
    const done = await run(["read", dir], env);
    assert.equal(done.code, 0, done.err);
    assert.deepEqual(JSON.parse(await readFile(join(dir, "ref.json"), "utf8")).map((one) => one.number), [12]);
    assert.deepEqual(JSON.parse(await readFile(join(dir, "main.json"), "utf8")).map((one) => one.number), [3]);
    assert.deepEqual(api.asked.map((one) => one.ref).sort(), ["refs/heads/main", "refs/pull/9/merge"]);
    assert.ok(api.asked.every((one) => one.path === "/repos/o/r/code-scanning/alerts" && one.auth === "Bearer tok9"));
  } finally {
    await api.close();
  }
  const idle = await mkdtemp(join(tmpdir(), "codeql-idle-"));
  const dead = { CODEQL_REF: "refs/pull/9/merge", GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: "http://127.0.0.1:1" };
  for (const env of [{ ...dead, CODEQL_ADVANCED_SETUP: "false" }, { ...dead, CODEQL_ADVANCED_SETUP: "true", CODEQL_REF: "refs/heads/main" }]) {
    const none = await run(["read", idle], env);
    assert.equal(none.code, 0, none.err);
    await assert.rejects(readFile(join(idle, "ref.json")), /ENOENT/);
  }
});

test("5.4 · the command line's read exits 1 with a message naming the status when the alerts cannot be read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codeql-fail-"));
  const api = await serve({}, 500);
  try {
    const failed = await run(["read", dir], { CODEQL_ADVANCED_SETUP: "true", CODEQL_REF: "refs/pull/9/merge", GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: api.url });
    assert.equal(failed.code, 1);
    assert.match(failed.err + failed.out, /500/);
  } finally {
    await api.close();
  }
});

test("5.4 · the command line's judge prints the reason and exits 1 on a new high alert, 0 otherwise, and 0 when not enabled or on main", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codeql-judge-"));
  await writeFile(join(dir, "ref.json"), JSON.stringify([alert(12, "high"), alert(5, "high"), alert(8, "low")]));
  await writeFile(join(dir, "main.json"), JSON.stringify([alert(5, "high")]));
  const env = { CODEQL_ADVANCED_SETUP: "true", CODEQL_REF: "refs/pull/9/merge" };
  const red = await run(["judge", dir], env);
  assert.equal(red.code, 1);
  assert.match(red.out + red.err, /#12/);
  assert.doesNotMatch(red.out + red.err, /#5\b|#8\b|js\/rule|secret description/);

  await writeFile(join(dir, "ref.json"), JSON.stringify([alert(5, "high"), alert(8, "low")]));
  const green = await run(["judge", dir], env);
  assert.equal(green.code, 0, green.out + green.err);

  await writeFile(join(dir, "ref.json"), JSON.stringify([alert(12, "critical")]));
  assert.equal((await run(["judge", dir], { ...env, CODEQL_ADVANCED_SETUP: "false" })).code, 0);
  assert.equal((await run(["judge", dir], { ...env, CODEQL_REF: "refs/heads/main" })).code, 0);
});

test("5.4 · importing the module as a library runs no command: it prints nothing and exits 0 even with the job's environment set", async () => {
  const href = new URL("./codeql-verdict.mjs", import.meta.url).href;
  const done = await new Promise((resolve) => {
    execFile(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(href)});`],
      { env: { PATH: process.env.PATH, CODEQL_ADVANCED_SETUP: "true", CODEQL_REF: "refs/pull/9/merge" }, encoding: "utf8" },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, out: stdout, err: stderr }));
  });
  assert.equal(done.code, 0, done.out + done.err);
  assert.equal(done.out, "");
});
