import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { INCREMENT_LINES } from "@storytree/session-management/testing/increment-lines";
import { removeTemp } from "@storytree/test-waits";

import { main } from "./watch.mjs";

const OWN = "increment_d1c0285bed2d";
const OTHER = "increment_4e8a6fe2b805";
const CLOUD = "claude/compassionate-babbage-f577bu";
const HEAD = "d1c0285bed2d".repeat(3) + "d1c0";
const STORYTREE = "storytree-ai/storytree";
const WEBSITE = "storytree-ai/storytree-website";
const TAKEN = "PR #41 handed to the watcher";
const SESSION = "aaaa-session";
const at = Date.parse("2026-10-10T12:00:00Z");
const PATH = process.env.PATH;

async function handedOver(t, { route = "ssh", increment = OWN, head = CLOUD, body = null, on = STORYTREE, flags = [], owner, session = SESSION, unreadable = false, refusal, libraryFails = false }) {
  const home = await mkdtemp(join(tmpdir(), "factory-watch-line-"));
  t.after(() => removeTemp(home));
  const file = join(home, "agent-pool.json");
  await writeFile(file, JSON.stringify({ lanes: join(home, "lanes") }));
  const [login, name] = on.split("/");
  const repo = { name, full_name: on, owner: { login } };
  const reply = { number: 41, state: "open", merged_at: null, body, head: { ref: head, sha: HEAD, repo }, base: { repo } };
  const printed = [], writes = [];
  const exec = async (command, args) => {
    if (command === "gh") {
      if (unreadable || args.join(" ") !== `api repos/${on}/pulls/41`) throw new Error(`gh ${args.join(" ")}`);
      return { stdout: JSON.stringify(reply) };
    }
    if (libraryFails) throw new Error("the library is not reached");
    writes.push(args.slice(2));
    return { stdout: "" };
  };
  const doors = { home, env: { AGENT_POOL_CONFIG: file }, onBox: route === "box", session, platform: "linux", exec, now: () => at,
    out: (line) => printed.push(line), ownerOf: async () => owner, holds: async () => false, ownBranchOf: async () => CLOUD };
  if (route === "ssh") doors.remote = async (args) => {
    if (refusal) throw Object.assign(new Error("Command failed: ssh"), { stdout: `${refusal}\n` });
    writes.push(args);
    return `${TAKEN}\n`;
  };
  if (route === "library") doors.remote = async () => { throw new Error("spawn ssh ENOENT"); };
  if (route === "box") Object.assign(doors, {
    viewOf: async () => {
      if (refusal) throw new Error(refusal);
      return { headRefName: head, headRefOid: HEAD, isCrossRepository: false, headRepository: { name }, headRepositoryOwner: { login }, state: "OPEN" };
    },
    project: async () => undefined, argsOf: async () => "", startWatcher: async () => 1,
    storytree: async (args) => { writes.push(args); return ""; },
  });
  process.env.PATH = home;
  let code;
  try {
    code = await main(["handover", "41", increment, ...flags], doors);
  } finally {
    process.env.PATH = PATH;
  }
  const record = await readFile(join(home, "lanes", "watch", "41.json"), "utf8").catch(() => undefined);
  return { code, lines: printed.map((line) => line.replaceAll(home, "<home>")), writes, record };
}

function assertSaysTheLine(warned, quiet, increment) {
  const text = warned.lines.join("\n");
  assert.equal(quiet.code, 0, quiet.lines.join("\n"));
  assert.equal(warned.code, 0, text);
  assert.equal(warned.lines.length, quiet.lines.length + 1, `one line beside the hand-over's own:\n${text}`);
  assert.deepEqual(warned.lines.slice(0, -1), quiet.lines);
  const said = warned.lines.at(-1);
  assert.ok(!said.includes("\n"), said);
  assert.ok(said.includes(`Increment: ${increment}`), said);
  assert.match(said, /\bbody\b/i);
  assert.match(said, /\bpush/i);
  assert.match(said, /\bCI\b/);
}

for (const [route, where] of [["box", "on the box"], ["ssh", "over ssh"], ["library", "through the library"]]) {
  test(`16.19 · a hand-over ${where} of a pull request whose branch names no increment, and whose body's Increment line is missing or names another, adds one line naming the line to write and saying to push after, with the exit code and writes of a body that has it`, async (t) => {
    const quiet = await handedOver(t, { route, body: `Increment: ${OWN}` });
    assert.equal(quiet.code, 0, quiet.lines.join("\n"));
    assert.ok(quiet.writes.length > 0, `the hand-over writes something: ${quiet.lines.join("\n")}`);
    assert.ok(!quiet.lines.some((line) => line.includes("Increment: ")), quiet.lines.join("\n"));
    for (const body of [null, `Closes ${OWN}.`, `Increment: ${OTHER}`]) {
      const warned = await handedOver(t, { route, body });
      assertSaysTheLine(warned, quiet, OWN);
      assert.deepEqual(warned.writes, quiet.writes, "the hand-over writes the same");
      assert.equal(warned.record, quiet.record, "and records the same");
    }
  });
}

test("16.19 · over the shared increment-lines table, a hand-over says the line for the increment handed over exactly when the head branch names none and the body's first Increment line is missing or names another", async (t) => {
  const found = [], expected = [];
  for (const { branch, body, names } of INCREMENT_LINES) {
    for (const increment of new Set([OWN, OTHER, ...(names ? [names.increment] : [])])) {
      const { code, lines } = await handedOver(t, { head: branch, body, increment });
      assert.equal(code, 0, lines.join("\n"));
      assert.equal(lines[0], TAKEN);
      const warns = names === undefined || (names.by === "line" && names.increment !== increment);
      const said = lines.slice(1).map((line) => [...line.matchAll(/Increment: (increment_[0-9a-f]{12})/g)].map((match) => match[1]));
      found.push({ branch, body, increment, said });
      expected.push({ branch, body, increment, said: warns ? [[increment]] : [] });
    }
  }
  assert.deepEqual(found, expected);
});

test("16.19 · a hand-over says the line for a pull request on storytree-ai/storytree, and nothing for one on another repository, whether named or its increment's library's", async (t) => {
  const quiet = await handedOver(t, { body: `Increment: ${OWN}`, flags: ["--repo", STORYTREE] });
  assertSaysTheLine(await handedOver(t, { body: "Fixes it.", flags: ["--repo", STORYTREE] }), quiet, OWN);
  const owner = { folder: "/srv/web", home: "/h", name: "storytree-website", repo: WEBSITE };
  for (const flags of [["--repo", WEBSITE], []]) {
    const elsewhere = await handedOver(t, { body: "Fixes it.", on: WEBSITE, owner, flags });
    assert.equal(elsewhere.code, 0, elsewhere.lines.join("\n"));
    assert.deepEqual(elsewhere.lines, [TAKEN], JSON.stringify(flags));
  }
});

test("16.19 · a hand-over says no line to write when GitHub cannot be read, though it hands over all the same", async (t) => {
  const quiet = await handedOver(t, { body: `Increment: ${OWN}` });
  assertSaysTheLine(await handedOver(t, { body: "Fixes it." }), quiet, OWN);
  const unread = await handedOver(t, { body: "Fixes it.", unreadable: true });
  assert.equal(unread.code, 0, unread.lines.join("\n"));
  assert.deepEqual(unread.lines, [TAKEN]);
  const throughLibrary = await handedOver(t, { route: "library", body: "Fixes it.", unreadable: true });
  assert.equal(throughLibrary.code, 0, throughLibrary.lines.join("\n"));
  assert.deepEqual(throughLibrary.writes.shift(), ["health", "contracts", OWN, "--commit", undefined]);
  assert.deepEqual(throughLibrary.writes, [
    ["arc", "increment", "wait", OWN, "--for", "event", "--note",
      `PR #41 is open and green and handed to the pool's watcher through the library by session ${SESSION}, which closes this on its merge or starts a fix session on a red.`,
      "--check-back", "2026-10-13"],
    ["workspace", "hold", "41", "--holder", SESSION, "--branch", CLOUD, "--increment", OWN],
  ], "handed over through the library");
  assert.ok(!throughLibrary.lines.some((line) => line.includes("Increment: ")), throughLibrary.lines.join("\n"));
});

test("16.19 · a hand-over that is refused says no line to write", async (t) => {
  const quiet = await handedOver(t, { body: `Increment: ${OWN}` });
  assertSaysTheLine(await handedOver(t, { body: "Fixes it." }), quiet, OWN);
  const refused = [
    ["the box refuses it over ssh", { refusal: "not handed over: PR #41 is not this repository's" }],
    ["the box's own hand refuses it", { route: "box", refusal: "gh: not found" }],
    ["there is no session id", { session: "" }],
    ["neither the box nor the library takes it", { route: "library", libraryFails: true }],
  ];
  for (const [why, how] of refused) {
    const { code, lines, writes } = await handedOver(t, { body: "Fixes it.", ...how });
    assert.equal(code, 1, `${why}: ${lines.join("\n")}`);
    assert.deepEqual(writes, [], why);
    assert.ok(!lines.some((line) => line.includes("Increment: ")), `${why}: ${lines.join("\n")}`);
  }
});
