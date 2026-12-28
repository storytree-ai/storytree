import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { removeTemp } from "@storytree/test-waits";

import { NODE_ARC, nodeLibrary, pinnedNode, readJson, watchNode } from "./node-watch.mjs";

const run = promisify(execFile);

const release = (version, security = false) => ({ version: `v${version}`, date: "2026-11-01", lts: "Krypton", security });
const SCHEDULE = { v24: { start: "2025-05-06", end: "2028-04-30" }, v26: { start: "2026-04-21", end: "2029-04-30" } };

function library() {
  const records = { increment: [], fyi: [], question: [] };
  return {
    records,
    has: async (kind, field, value) => records[kind].some((record) => record[field] === value),
    queue: async (increment) => { records.increment.push(increment); },
    tell: async (fyi) => { records.fyi.push(fyi); },
    raise: async (question) => { records.question.push(question); },
  };
}

const look = (lib, { pin = "24.22.1", releases, schedule = SCHEDULE, today = "2026-11-05", say }) =>
  watchNode({ readPin: async () => pin, readReleases: async () => releases, readSchedule: async () => schedule, today: () => today, say, ...lib });

test("12.1 · a security release newer than the pin on its line queues one bump to that line's newest release for the pool, and none again on a re-run", async () => {
  const lib = library();
  const releases = [release("26.13.0", true), release("24.22.4"), release("24.22.3", true), release("24.22.2"), release("24.22.1", true)];
  const said = [];
  await look(lib, { releases, say: (line) => said.push(line) });
  assert.deepEqual(said, ["node: v24.22.3 on the pinned line carries a security fix: queued the bump to v24.22.4"], "the watcher's log says what it queued and why");
  assert.equal(lib.records.increment.length, 1);
  const [bump] = lib.records.increment;
  assert.equal(bump.arc, NODE_ARC);
  assert.equal(bump.title, "Node.js 24.22.4 replaces the pinned 24.22.1: a security release landed on its line");
  assert.match(bump.body, /v24\.22\.3 is a security release/);
  assert.match(bump.body, /\.node-version/);
  assert.match(bump.body, /NODE_VERSION/, "the shipped runtime moves with the pin");
  assert.doesNotMatch(bump.body, /26\.13\.0/, "another major line is never the bump");
  assert.equal(lib.records.fyi.length, 0, "a queued bump is told by the bump itself");

  await look(lib, { releases });
  assert.equal(lib.records.increment.length, 1, "a re-run queues nothing it already queued");
});

test("12.2 · newer releases on the pinned line with no security fix queue nothing and are told once as an FYI about the newest, with no reason", async () => {
  const lib = library();
  const releases = [release("26.13.0", true), release("24.22.3"), release("24.22.2"), release("24.22.1", true), release("24.22.0")];
  await look(lib, { releases });
  assert.equal(lib.records.increment.length, 0);
  assert.equal(lib.records.fyi.length, 1);
  assert.equal(lib.records.fyi[0].about, "node@v24.22.3");
  assert.equal(lib.records.fyi[0].reason, undefined);
  assert.match(lib.records.fyi[0].what, /no security fix/);
  await look(lib, { releases });
  assert.equal(lib.records.fyi.length, 1, "told once");

  const current = library();
  await look(current, { releases: [release("24.22.1", true), release("24.22.0", true)] });
  assert.deepEqual(current.records, { increment: [], fyi: [], question: [] }, "nothing newer than the pin: nothing to do");
});

test("12.3 · from 180 days before the pinned line's end of life one owner question asks which line to move to", async () => {
  const releases = [release("24.22.1", true)];
  const early = library();
  await look(early, { releases, today: "2027-10-01" });
  assert.equal(early.records.question.length, 0, "more than 180 days out: not yet");

  const lib = library();
  await look(lib, { releases, today: "2027-11-02" });
  assert.equal(lib.records.question.length, 1);
  const [question] = lib.records.question;
  assert.equal(question.arc, NODE_ARC);
  assert.equal(question.title, "Node.js 24 reaches its end of life on 2028-04-30: which line does storytree move to?");
  assert.match(question.stakes, /After 2028-04-30 that line gets no security fixes/, "the stakes say what ends");
  assert.match(question.statement, /Node\.js 24 ends on 2028-04-30\. Which line/);
  assert.match(question.context, /current pin is 24\.22\.1/);
  assert.match(question.options, /^A\. Move to Node\.js 26 \(supported until 2029-04-30\) now.* B\. Stay on 24 /, "the newer line the schedule names, or staying");
  assert.match(question.recommendation, /^A, non-binding:/);
  await look(lib, { releases, today: "2027-12-01" });
  assert.equal(lib.records.question.length, 1, "asked once");
});

test("12.1 · the pin is read from main's .node-version, and a main without one watches nothing", async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "node-watch-"));
  t.after(() => removeTemp(repo));
  const git = (args) => run("git", args, { cwd: repo });
  await git(["init", "--quiet", "-b", "main"]);
  await git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-m", "before the pin"]);
  assert.equal(await pinnedNode({ repo, ref: "main", fetch: false }), undefined);
  await writeFile(join(repo, ".node-version"), "24.22.1\n");
  await git(["add", "-A"]);
  await git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "pin"]);
  assert.equal(await pinnedNode({ repo, ref: "main", fetch: false }), "24.22.1");

  const clone = `${repo}-clone`;
  t.after(() => removeTemp(clone));
  await run("git", ["clone", "--quiet", "--", repo, clone]);
  await writeFile(join(repo, ".node-version"), "24.22.4\n");
  await git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-am", "bump"]);
  assert.equal(await pinnedNode({ repo: clone }), "24.22.4");

  const lib = library();
  await look(lib, { pin: "", releases: [release("24.22.3", true)] });
  assert.deepEqual(lib.records, { increment: [], fyi: [], question: [] });
});

test("12.1 · releases and the schedule are read from the web, and an answer that is not OK is an error naming it, never an empty list", async (t) => {
  const server = createServer((request, response) => {
    if (request.url === "/index.json") { response.setHeader("content-type", "application/json"); response.end(JSON.stringify([release("24.22.1", true)])); }
    else { response.statusCode = 503; response.end("down"); }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await readJson(`${base}/index.json`), [release("24.22.1", true)]);
  await assert.rejects(readJson(`${base}/schedule.json`), /schedule\.json answered 503/);
});

test("12.1 · the watcher's library steps go through storytree's command line: a record is found by its field, a bump's body goes as a file", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "node-library-"));
  t.after(() => removeTemp(dir));
  const calls = [];
  let bodyRead;
  const storytree = async (args) => {
    calls.push(args);
    if (args[0] === "arc") bodyRead = await readFile(args.at(-1).slice(1), "utf8");
    if (args[0] === "library") return args[4] === "title=on record" ? "increment_1  [increment]  on record\n" : `No ${args[2]} records match.\n`;
    return "";
  };
  const lib = nodeLibrary({ storytree, dir });
  assert.equal(await lib.has("increment", "title", "on record"), true);
  assert.equal(await lib.has("fyi", "about", "node@v24.22.2"), false);
  assert.deepEqual(calls[1], ["library", "list", "fyi", "--where", "about=node@v24.22.2"]);

  await lib.queue({ arc: NODE_ARC, title: "Bump", objective: "Run it", body: "line one\nline two" });
  assert.deepEqual(calls[2].slice(0, -1), ["arc", "increment", "new", "--arc", NODE_ARC, "--title", "Bump", "--objective", "Run it", "--body"]);
  assert.equal(bodyRead, "line one\nline two");
  assert.deepEqual(await readdir(dir), [], "the body's file is gone afterwards");

  await lib.tell({ title: "T", what: "W", about: "node@v1" });
  await lib.raise({ arc: NODE_ARC, title: "Q" });
  assert.deepEqual(calls.slice(3), [["fyi", "new", "--project", "storytree", "--by", "watcher", "--title", "T", "--what", "W", "--about", "node@v1"], ["question", "new", "--arc", NODE_ARC, "--title", "Q"]]);
});
