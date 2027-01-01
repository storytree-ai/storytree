import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ConnectionError } from "@storytree/library/connection-error";
import { removeTemp } from "@storytree/test-waits";

const load = () => import("./library-wait.mjs").catch((error) => assert.fail(`library-wait.mjs does not load: ${error.message}`));

const START = Date.parse("2026-12-23T10:00:00.000Z");
const MINUTE = 60_000;
const HOST = "library.storytree.dev";
const COMMAND = /node --import tsx factory\/plugins\/micks-agent-runner\/src\/library-wait\.mjs --since (\S+)/;
const UNREACHABLE = "the library cannot be reached";
const refusedPhrase = (status) => `Cloudflare Access refused this lane's token (HTTP ${status})`;

const socket = (status) => new Error(`Unexpected server response: ${status}`);
const refused = (status) => new ConnectionError("access", `${HOST} refused the connection (HTTP ${status}): Cloudflare Access did not let it through. Check that CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET are a service token the library's Access application allows.`, socket(status));
const down = () => new ConnectionError("unreachable", `${HOST} answered HTTP 502: the library's host is down or cannot be reached through its tunnel, so try again.`, socket(502));
const proxyRefused = () => new ConnectionError("unreachable", `The proxy this computer's HTTPS_PROXY names refused to connect to ${HOST} (HTTP 403): add that host to what the proxy allows (a cloud environment's Allowed domains), then try again.`, socket(403));
const timedOut = () => new ConnectionError("timeout", "Storytree waited too long for the library to answer.");
const network = () => Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), { code: "ECONNREFUSED" });
const noSecret = () => new ConnectionError("access", "A wss:// library is reached through Cloudflare Access, and its service token's client secret is not set: set CF_ACCESS_CLIENT_SECRET, or save it once with `storytree auth set cf-access-client-secret`, then try again.");
const badPassword = () => new ConnectionError("password", "The library refused the password saved for it.");

const failing = (...errors) => {
  let at = 0;
  return async () => { throw errors[Math.min(at++, errors.length - 1)](); };
};

function lane() {
  let time = START;
  const timers = [], tries = [], lines = [];
  const fireNext = () => {
    timers.sort((a, b) => a.at - b.at);
    const next = timers.shift();
    time = next.at;
    assert.ok(time - START <= 3 * 60 * MINUTE, `still waiting three hours on:\n${lines.join("\n")}`);
    next.done();
  };
  const sleep = (ms) => new Promise((done) => {
    timers.push({ at: time + ms, done });
    setImmediate(fireNext);
  });
  async function run(main, args, open) {
    const before = lines.length;
    const code = await main(args, { now: () => time, sleep, out: (line) => lines.push(String(line)), open: () => { tries.push(time - START); return open(); } });
    const text = lines.slice(before).join("\n");
    assert.equal(lines.length - before, 1, `one line for exit ${code}: ${text}`);
    assert.ok(!text.includes("\n"), `one line for exit ${code}: ${JSON.stringify(text)}`);
    return { code, text, lines: lines.slice(before) };
  }
  return { run, sleep, tries, elapsed: () => time - START };
}

const since = (ago) => ["--since", new Date(START - ago).toISOString()];

function saysCause(text, phrase, words) {
  const first = words.split("\n")[0];
  assert.ok(text.includes(phrase), `says "${phrase}": ${text}`);
  assert.ok(text.indexOf(first) > text.indexOf(phrase), `followed by the library's own first line: ${text}`);
}

test("39.4 · library-wait tries again 30 seconds after each failure and, when the library answers, says after how many minutes and exits 0 at once", async () => {
  const { main } = await load();
  const at = lane();
  let failures = 2;
  const done = await at.run(main, since(4 * MINUTE), async () => { if (failures-- > 0) throw down(); });
  assert.equal(done.code, 0, done.text);
  assert.deepEqual(done.lines, ["the library answers again, after 5 minutes: carry on where you were"]);
  assert.deepEqual(at.tries, [0, 30_000, 60_000]);
  assert.equal(at.elapsed(), MINUTE, "no wait once it answers");
});

test("39.4 · still out after nine minutes of one call, it exits 75 before the tenth, saying in one line the latest try's cause and the next command with the same --since", async () => {
  const { main } = await load();
  const at = lane();
  const args = since(5 * MINUTE);
  const done = await at.run(main, args, failing(down, () => refused(401)));
  assert.equal(done.code, 75, done.text);
  assert.ok(at.elapsed() >= 9 * MINUTE && at.elapsed() < 10 * MINUTE, `this call ran ${at.elapsed()} ms`);
  assert.ok(at.tries.length >= 18, `tried ${at.tries.length} times`);
  assert.deepEqual(at.tries, at.tries.map((_, index) => index * 30_000), "every 30 seconds");
  saysCause(done.text, refusedPhrase(401), refused(401).message);
  assert.ok(!done.text.includes(UNREACHABLE), `only the latest try's cause: ${done.text}`);
  assert.equal(COMMAND.exec(done.text)?.[1], args[1], done.text);
  assert.doesNotMatch(done.text, /hour is over/i);
});

test("39.4 · the printed commands, each run in turn, count one hour from the first call's start: six exit 75, then exit 1 saying the hour is over and why, each in one line", async () => {
  const { main } = await load();
  const at = lane();
  const codes = [];
  let args = [], done;
  do {
    done = await at.run(main, args, failing(down));
    codes.push(done.code);
    if (done.code !== 75) break;
    const next = COMMAND.exec(done.text);
    assert.ok(next, `an exit 75 prints the command to run next: ${done.text}`);
    assert.equal(Date.parse(next[1]), START, `the wait began at the first call's start: ${next[0]}`);
    args = ["--since", next[1]];
  } while (codes.length < 10);
  assert.deepEqual(codes, [75, 75, 75, 75, 75, 75, 1], done.text);
  assert.equal(at.elapsed(), 60 * MINUTE);
  assert.equal(at.tries.at(-1), 60 * MINUTE, "the last try is at the hour");
  assert.match(done.text, /hour is over/i);
  saysCause(done.text, UNREACHABLE, down().message);
  assert.doesNotMatch(done.text, COMMAND, "nothing more to run");
});

test("39.4 · with less than 30 seconds of the hour left it makes one last try at the hour, exit 0 if that answers and 1 if not, and past the hour it tries once", async () => {
  const { main } = await load();
  for (const [answers, code] of [[false, 1], [true, 0]]) {
    const at = lane();
    let calls = 0;
    const done = await at.run(main, since(60 * MINUTE - 15_000), async () => { if (!answers || ++calls === 1) throw down(); });
    assert.deepEqual(at.tries, [0, 15_000], done.text);
    assert.equal(done.code, code, done.text);
    assert.match(done.text, answers ? /^the library answers again, after 60 minutes: carry on where you were$/ : /hour is over/i);
  }
  const at = lane();
  const done = await at.run(main, since(120 * MINUTE), failing(down));
  assert.equal(done.code, 1, done.text);
  assert.deepEqual(at.tries, [0]);
  assert.equal(at.elapsed(), 0);
});

test("39.4 · a token Cloudflare Access refused is said with its HTTP status, every other outage as the library cannot be reached, each with the library's own first line only", async () => {
  const { main, whyOut } = await load();
  const cases = [
    ["a 401", () => refused(401), "refused", refusedPhrase(401)],
    ["a 403", () => refused(403), "refused", refusedPhrase(403)],
    ["another refusing status", () => refused(302), "refused", refusedPhrase(302)],
    ["the host down", down, "unreachable", UNREACHABLE],
    ["a proxy's 403", proxyRefused, "unreachable", UNREACHABLE],
    ["a timeout", timedOut, "unreachable", UNREACHABLE],
    ["a network failure", network, "unreachable", UNREACHABLE],
  ];
  for (const [name, error, why, phrase] of cases) {
    assert.equal(whyOut(error()), why, name);
    const worded = () => { const one = error(); one.message = `${one.message}\nsecond line of the library's words`; return one; };
    const done = await lane().run(main, since(120 * MINUTE), failing(worded));
    assert.equal(done.code, 1, `${name}: ${done.text}`);
    saysCause(done.text, phrase, error().message);
    assert.equal(done.text.includes(UNREACHABLE), why === "unreachable", `${name}: ${done.text}`);
    assert.equal(done.text.includes("refused this lane's token"), why === "refused", `${name}: ${done.text}`);
    assert.ok(!done.text.includes("second line"), `${name}: ${done.text}`);
  }
});

test("39.4 · a failure waiting cannot mend is said at once in one line with its own first line, exit 2, with no retry, also partway through a wait", async () => {
  const { main, whyOut } = await load();
  const broken = () => new Error("Invalid settings file \"settings.json\": not JSON\n    at second line of the stack");
  for (const error of [noSecret, badPassword, broken]) {
    assert.equal(whyOut(error()), undefined, error().message);
    const at = lane();
    const done = await at.run(main, [], failing(error));
    assert.equal(done.code, 2, done.text);
    assert.ok(done.text.includes(error().message.split("\n")[0]), done.text);
    assert.ok(!done.text.includes("second line"), done.text);
    assert.deepEqual(at.tries, [0]);
    assert.equal(at.elapsed(), 0);
  }
  const at = lane();
  const done = await at.run(main, [], failing(down, noSecret));
  assert.equal(done.code, 2, done.text);
  assert.ok(done.text.includes(noSecret().message), done.text);
  assert.deepEqual(at.tries, [0, 30_000]);
});

test("39.4 · a try with no answer within a minute is given up as unreachable, the next follows, and the call still ends before ten minutes", async () => {
  const { main } = await load();
  const at = lane();
  const done = await at.run(main, [], () => new Promise(() => {}));
  assert.equal(done.code, 75, done.text);
  assert.ok(at.tries[1] >= MINUTE && at.tries[1] <= MINUTE + 30_000, `the second try started at ${at.tries[1]} ms`);
  assert.ok(at.elapsed() < 10 * MINUTE, `this call ran ${at.elapsed()} ms`);
  assert.ok(done.text.includes(UNREACHABLE), done.text);

  const slow = lane();
  const answered = await slow.run(main, [], () => slow.sleep(55_000));
  assert.equal(answered.code, 0, answered.text);
  assert.deepEqual(slow.tries, [0], "an answer inside the minute counts");
});

test("39.4 · a --since that is no time, is missing or lies in the future, or any other argument, prints the usage and exits 2 without trying the library", async () => {
  const { main } = await load();
  for (const args of [["--since", "soon"], ["--since"], since(-MINUTE), ["--wait"], [...since(MINUTE), "extra"]]) {
    const at = lane();
    const done = await at.run(main, args, async () => {});
    assert.equal(done.code, 2, `${args.join(" ")}: ${done.text}`);
    assert.match(done.text, /usage:.*factory\/plugins\/micks-agent-runner\/src\/library-wait\.mjs/i, args.join(" "));
    assert.deepEqual(at.tries, [], args.join(" "));
  }
});

test("39.4 · run as a program it opens the library itself and exits with that code: 2 when the Access token is not set, 1 when the hour is over and nothing listens; imported by another script it does nothing", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "library-wait-"));
  t.after(() => removeTemp(home));
  await writeFile(join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: "wss://storytree@127.0.0.1:1/storytree" } }));
  const script = fileURLToPath(new URL("./library-wait.mjs", import.meta.url));
  const cwd = fileURLToPath(new URL("../../../..", import.meta.url));
  const program = (secret, args, file = script) => {
    const env = { ...process.env, STORYTREE_HOME: home, PGPASSWORD: "unused", CF_ACCESS_CLIENT_ID: "unused", CF_ACCESS_CLIENT_SECRET: secret };
    return new Promise((done) => execFile(process.execPath, ["--import", "tsx", file, ...args], { cwd, env, timeout: 45_000 },
      (error, stdout, stderr) => done({ code: error ? error.code : 0, text: `${stdout}${stderr}` })));
  };
  const unset = await program("", []);
  assert.equal(unset.code, 2, unset.text);
  assert.match(unset.text, /client secret is not set/);

  const over = await program("unused", ["--since", new Date(Date.now() - 120 * MINUTE).toISOString()]);
  assert.equal(over.code, 1, over.text);
  assert.match(over.text, /hour is over/i);
  assert.ok(over.text.includes(UNREACHABLE), over.text);

  const importer = join(home, "importer.mjs");
  await writeFile(importer, `await import(${JSON.stringify(pathToFileURL(script).href)});\nconsole.log("imported");\n`);
  const imported = await program("", [], importer);
  assert.equal(imported.code, 0, imported.text);
  assert.equal(imported.text, "imported\n");
});
