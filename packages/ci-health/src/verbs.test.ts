import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { contractHealth } from "@storytree/contract-health";
import { connect } from "@storytree/library";
import type { Library } from "@storytree/library";
import { commandInput } from "@storytree/library/command-input";
import type { DoorWords } from "@storytree/library/verbs";

import { ciTimesPool } from "./ci-times/store.js";
import { HEALTH_FAMILIES } from "./verbs.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("3.14 CI health declares the `health` verbs the command line mounts: `health ci` in a project with no GitHub origin says why and writes nothing", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const name = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(name);
  t.after(async () => {
    try {
      await storytree.dropProject(name);
    } finally {
      await storytree.close();
    }
  });
  const folder = mkdtempSync(path.join(tmpdir(), "ci-health-verbs-"));
  t.after(() => removeTemp(folder));
  execFileSync("git", ["-C", folder, "init", "-q"]);

  const [health] = HEALTH_FAMILIES;
  assert.deepEqual(health!.verbs.map((one) => "family" in one.command ? one.command.name : undefined), ["worklist", "ci", "contracts", "times", "local", "plugin", "tell", "investigate"]);
  const ci = health!.verbs.find((one) => "name" in one.command && one.command.name === "ci")!;
  const answer = await ci.act({}, { library, project: name, session: "test", folder }, WORDS);
  assert.match(answer.text, /no GitHub origin/);
  assert.equal((await contractHealth(library).projectTree()).unverified, true, "nothing was written");
});

test("2.15 · `health contracts <increment> --commit <sha>` refuses in one line naming the linked contract its head cannot credit, then accepts and says every linked contract has a creditable test once that test is committed", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const name = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(name);
  t.after(async () => {
    try {
      await storytree.dropProject(name);
    } finally {
      await storytree.close();
    }
  });
  const story = await library.addStory({ title: "Check out" });
  const capability = await library.addCapability({ title: "1 · Checkout pages", story: story.id });
  const title = "1.1 · The hand-over guarantee is tested";
  const contract = await library.addContract({ title, capability: capability.id });
  const arc = await library.createArc({ title: "Prove the work", intent: "Credit every guarantee", endState: "Every linked contract has proof" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Prove the work", objective: "Credit every guarantee", body: "Read the tests at the head.", links: [contract.id] });
  const folder = mkdtempSync(path.join(tmpdir(), "ci-health-contracts-"));
  t.after(() => removeTemp(folder));
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  git("commit", "--allow-empty", "-q", "-m", "no tests");
  const contracts = HEALTH_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === "contracts");
  assert.ok(contracts, "the health family declares `contracts`");
  const act = (commit: string) => contracts.act({ increment: increment.id, commit }, { library, project: name, session: "test", folder }, WORDS);
  await assert.rejects(act(git("rev-parse", "HEAD")), (error: Error) => {
    assert.equal(error.message.split("\n").length, 1, error.message);
    assert.ok(error.message.includes(title), error.message);
    return true;
  });

  mkdirSync(path.join(folder, "packages/check-out/src"), { recursive: true });
  writeFileSync(path.join(folder, "packages/check-out/src/checkout.test.js"), `import { test } from "node:test";\ntest("1.1 the hand-over guarantee is tested", () => {});\n`);
  git("add", ".");
  git("commit", "-q", "-m", "the numbered test");
  const accepted = await act(git("rev-parse", "HEAD"));
  assert.match(accepted.text, /every linked contract has a creditable test/i, accepted.text);
});

test("3.26 · `health ci` prints, after its summary line, each contract-numbered test of the newest run it credited to no story, with its reason and the one story its number would have matched", { skip: process.platform === "win32" && "platform:posix: a stand-in gh on PATH must be an .exe on Windows" }, async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const name = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(name);
  t.after(async () => {
    try {
      await storytree.dropProject(name);
    } finally {
      await storytree.close();
    }
  });
  const story = await library.addStory({ title: "Check out" });
  const capability = await library.addCapability({ title: "1 · Checkout pages", story: story.id, proposed: false });
  await library.addContract({ title: "1.2 · Missing details show the error", capability: capability.id });

  const folder = mkdtempSync(path.join(tmpdir(), "ci-health-verbs-"));
  t.after(() => removeTemp(folder));
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(path.join(folder, "packages/check-out/src"), { recursive: true });
  writeFileSync(path.join(folder, "packages/check-out/src/checkout.test.js"), `import { test } from "node:test";\ntest("1.2 missing details show the error", () => {});\n`);
  mkdirSync(path.join(folder, "tests"));
  writeFileSync(path.join(folder, "tests/test_api.py"), "def test_1_2_answers():\n    pass\n");
  git("add", ".");
  git("commit", "-q", "-m", "checkout");
  git("remote", "add", "origin", "https://github.com/acme/shop.git");

  const routes = {
    "repos/acme/shop": JSON.stringify({ default_branch: "trunk" }),
    "repos/acme/shop/actions/runs/7/jobs": JSON.stringify({ jobs: [{ id: 70, conclusion: "success" }] }),
    "repos/acme/shop/actions/jobs/70/logs": [
      "2026-11-23T10:00:00.0000000Z TAP version 13",
      "2026-11-23T10:00:00.1000000Z ok 1 - 1.2 missing details show the error",
      "2026-11-23T10:00:01.3000000Z PASSED tests/test_api.py::test_1_2_answers",
    ].join("\n"),
  };
  const runs = [{ id: 7, conclusion: "success", head_sha: git("rev-parse", "HEAD"), html_url: "https://github.com/acme/shop/actions/runs/7" }];
  const bin = path.join(folder, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "gh"), [
    `#!${process.execPath}`,
    `const route = process.argv[3];`,
    `const [where, query = ""] = route.split("?");`,
    `const routes = ${JSON.stringify(routes)};`,
    `if (where === "repos/acme/shop/actions/runs") process.stdout.write(JSON.stringify({ workflow_runs: new URLSearchParams(query).get("event") === "push" ? ${JSON.stringify(runs)} : [] }));`,
    `else if (where in routes) process.stdout.write(routes[where]);`,
    `else { process.stderr.write("no such route: " + route); process.exit(1); }`,
  ].join("\n"), { mode: 0o755 });

  const ci = HEALTH_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === "ci")!;
  const was = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${was ?? ""}`;
  let answer;
  try {
    answer = await ci.act({}, { library, project: name, session: "test", folder }, WORDS);
  } finally {
    process.env.PATH = was;
  }
  const lines = answer.text.split("\n");
  assert.match(lines[0]!, /^Read 2 test results from https:\/\/github\.com\/acme\/shop\/actions\/runs\/7 .*: 1 contracts verified passing, 0 failing, 0 not checked by a skip; 1 results named no contract of one story\.$/, "the summary line comes first, counting the one result no contract claimed");
  const named = lines.filter((line) => line.includes("tests/test_api.py::test_1_2_answers"));
  assert.equal(named.length, 1, answer.text);
  assert.ok(named[0]!.includes("no story's folder holds its file"), named[0]);
  assert.ok(named[0]!.includes(story.id), named[0]);
  assert.equal(answer.text.includes("missing details show the error"), false, "the credited test is not listed");
});

test("6.5 `health times` records the project's CI times and prints the reading; a project with no GitHub origin says why and records nothing", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const name = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(name);
  t.after(async () => {
    try {
      await storytree.dropProject(name);
    } finally {
      await storytree.close();
    }
  });
  const folder = mkdtempSync(path.join(tmpdir(), "ci-health-verbs-"));
  t.after(() => removeTemp(folder));
  execFileSync("git", ["-C", folder, "init", "-q"]);

  const times = HEALTH_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === "times");
  assert.ok(times, "the health family declares `times`");
  const answer = await times.act({}, { library, project: name, session: "test", folder, server: storytree }, WORDS);
  assert.match(answer.text, /no GitHub origin/);
  const db = await ciTimesPool(storytree);
  assert.deepEqual((await db.query("SELECT project FROM ci_readings WHERE project = $1", [name])).rows, [], "nothing was recorded");
});

test("3.21 `health tell` tells the owner each verdict turn of the last twelve hours, or the hours given, that its writer could not, naming each with what it released and the investigations of its flaky tests", async () => {
  const asked: string[] = [];
  const turns = [
    { contract: "contract_aaaaaaaaaaaa", title: "Red: 4.45 · Updates", at: "2026-11-11T06:02:13.000Z", released: ["increment_bbbbbbbbbbbb"], investigated: ["increment_dddddddddddd"] },
    { contract: "contract_cccccccccccc", title: "Green again: 3.49 · Opening fresh", at: "2026-11-11T06:57:35.000Z", released: [] },
  ];
  const library = { tellUntold: async (from: string) => (asked.push(from), [turns, turns.slice(1), []][asked.length - 1]!) } as unknown as Library;
  const tell = HEALTH_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === "tell")!;
  const context = { library, project: "p", session: "test", folder: tmpdir() };

  const started = Date.now();
  const told = await tell.act({}, context, WORDS);
  const hours = (Date.now() - Date.parse(asked[0]!)) / 3_600_000;
  assert.ok(hours >= 12 && hours <= 12 + (Date.now() - started) / 3_600_000 + 0.01, `twelve hours back by default, not ${hours}`);
  assert.match(told.text, /^Told 2 verdict turns /);
  for (const said of ["Red: 4.45 · Updates (verdict at 2026-11-11T06:02:13.000Z); released increment_bbbbbbbbbbbb; its flaky tests investigated by increment_dddddddddddd", "Green again: 3.49 · Opening fresh (verdict at 2026-11-11T06:57:35.000Z)"]) assert.ok(told.text.includes(said), `it says ${said}`);

  const one = await tell.act({ hours: 3 }, context, WORDS);
  assert.ok(Math.abs(Date.now() - Date.parse(asked[1]!) - 3 * 3_600_000) < 60_000, "the hours given");
  assert.match(one.text, /^Told 1 verdict turn /);
  assert.match((await tell.act({}, context, WORDS)).text, /^Nothing untold/);
});

test("3.24 `health investigate` parks, or adds a flake to, the one investigation of a flaky test found outside own health, under the story owning the unit its run named and linking the contract its number names", async () => {
  const asked: Record<string, unknown>[] = [];
  const contract = (id: string, title: string) => ({ id, title });
  const tree = {
    stories: [
      { id: "story_aaaaaaaaaaaa", title: "Agent pool", capabilities: [{ id: "capability_a", title: "4 · Watching", contracts: [contract("contract_aaaaaaaaaaaa", "4.36 · Flakes"), contract("contract_bbbbbbbbbbbb", "4.3 · Cap")] }] },
      { id: "story_cccccccccccc", title: "Session management", capabilities: [{ id: "capability_c", title: "4 · Claims", contracts: [contract("contract_cccccccccccc", "4.36 · Other")] }] },
      { id: "story_eeeeeeeeeeee", title: "Cart", mapped: { folders: ["./services/cart/"] }, capabilities: [], edges: [{ contracts: [contract("contract_eeeeeeeeeeee", "1.2 · Totals")] }] },
    ],
  };
  const library = {
    projectTree: async () => tree,
    investigateFlake: async (flake: Record<string, unknown>) => (asked.push(flake), asked.length === 5 ? undefined : "increment_dddddddddddd"),
  } as unknown as Library;
  const investigate = HEALTH_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === "investigate")!;
  const context = { library, project: "p", session: "test", folder: tmpdir() };
  const flake = { seen: "PR #9 at abc1234", evidence: "PR #9 at abc1234: retried as random", found: "The watcher retried PR #9 for it" };

  const said = await investigate.act({ test: "watch › 4.36 · a flake goes to the owner", unit: "packages/agent-pool", ...flake }, context, WORDS);
  assert.deepEqual(asked[0], { test: "watch › 4.36 · a flake goes to the owner", ...flake, by: "storytree health investigate", story: "story_aaaaaaaaaaaa", contract: "contract_aaaaaaaaaaaa" },
    "the story owning its unit, and that story's contract its number names, not another story's of the same number");
  assert.equal(said.text, `"watch › 4.36 · a flake goes to the owner" is investigated by increment_dddddddddddd.`);

  await investigate.act({ test: "a test with no number", unit: "apps/desktop", by: "the watcher", ...flake }, context, WORDS);
  assert.deepEqual(asked[1], { test: "a test with no number", ...flake, by: "the watcher", of: "apps/desktop" }, "a unit no story owns stands for the story");

  await investigate.act({ test: "cart 1.2 adds up", unit: "services/cart", ...flake }, context, WORDS);
  assert.deepEqual(asked[2], { test: "cart 1.2 adds up", ...flake, by: "storytree health investigate", story: "story_eeeeeeeeeeee", contract: "contract_eeeeeeeeeeee" },
    "an imported story owns the folder it was mapped from, and an edge's contract counts as the story's");
  await investigate.act({ test: "form › 1.2 adds up", ...flake }, context, WORDS);
  assert.deepEqual(asked[3], { test: "form › 1.2 adds up", ...flake, by: "storytree health investigate", of: "unplaced" }, "with no unit, the title alone finds it");

  assert.match((await investigate.act({ test: "4.3 · capped", unit: "packages/agent-pool", ...flake }, context, WORDS)).text, /not to be investigated/);
});

test("3.24 · `health investigate --unit factory/plugins/<name>` finds that plugin's story and its numbered contract, and a plugin and a package never answer for each other's folder", async () => {
  const asked: Record<string, unknown>[] = [];
  const story = (id: string, title: string, contract: string, plugin?: string) =>
    ({ id, title, ...(plugin === undefined ? {} : { plugin }), capabilities: [{ id: `capability_${id}`, title: "1 · Part", contracts: [{ id: contract, title: "1.1 · It answers" }] }] });
  const tree = { stories: [story("story_aaaaaaaaaaaa", "Talk by voice", "contract_aaaaaaaaaaaa", "voice"), story("story_cccccccccccc", "Cart", "contract_cccccccccccc")] };
  const library = {
    projectTree: async () => tree,
    investigateFlake: async (flake: Record<string, unknown>) => (asked.push(flake), "increment_dddddddddddd"),
  } as unknown as Library;
  const investigate = HEALTH_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === "investigate")!;
  const flake = { test: "1.1 · it answers", seen: "PR #9 at abc1234", evidence: "retried as random", found: "The watcher retried PR #9 for it" };
  for (const unit of ["factory/plugins/voice", "packages/voice", "factory/plugins/cart"]) await investigate.act({ ...flake, unit }, { library, project: "p", session: "test", folder: tmpdir() }, WORDS);

  const placed = asked.map(({ story, contract, of }) => ({ story, contract, of }));
  assert.deepEqual(placed, [
    { story: "story_aaaaaaaaaaaa", contract: "contract_aaaaaaaaaaaa", of: undefined },
    { story: undefined, contract: undefined, of: "packages/voice" },
    { story: undefined, contract: undefined, of: "factory/plugins/cart" },
  ]);
});

test("3.24 · `health investigate` given no --unit on the command line takes the flake and leaves it unplaced", async () => {
  const asked: Record<string, unknown>[] = [];
  const library = {
    projectTree: async () => ({ stories: [] }),
    investigateFlake: async (flake: Record<string, unknown>) => (asked.push(flake), "increment_dddddddddddd"),
  } as unknown as Library;
  const investigate = HEALTH_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === "investigate")!;
  const flags = new Map(Object.entries({ test: "a flaky one", seen: "PR #9 at abc1234", evidence: "retried as random", found: "The watcher retried PR #9 for it" }));
  const input = commandInput(investigate, { word: () => undefined, flag: (name) => flags.get(name), flags: () => [], has: (name) => flags.has(name), names: () => [...flags.keys()] });

  await investigate.act(input, { library, project: "p", session: "test", folder: tmpdir() }, WORDS);

  assert.deepEqual(asked.map(({ test, of }) => ({ test, of })), [{ test: "a flaky one", of: "unplaced" }]);
});

async function contractsInvestigationsLink(titles: readonly string[]): Promise<{ test: unknown; contract: unknown }[]> {
  const asked: Record<string, unknown>[] = [];
  const contracts = ["1.2 · Totals", "4.1 · Reading", "4.3 · Cap", "4.5 · Claims", "4.36 · Flakes"].map((title) => ({ id: `contract_${title.split(" ")[0]}`, title }));
  const library = {
    projectTree: async () => ({ stories: [{ id: "story_aaaaaaaaaaaa", title: "Agent pool", capabilities: [{ id: "capability_a", title: "4 · Watching", contracts }] }] }),
    investigateFlake: async (flake: Record<string, unknown>) => (asked.push(flake), "increment_dddddddddddd"),
  } as unknown as Library;
  const investigate = HEALTH_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === "investigate")!;
  const flake = { unit: "packages/agent-pool", seen: "PR #9 at abc1234", evidence: "retried as random", found: "The watcher retried PR #9 for it" };
  for (const title of titles) await investigate.act({ ...flake, test: title }, { library, project: "p", session: "test", folder: tmpdir() }, WORDS);
  return asked.map(({ test, contract }) => ({ test, contract }));
}

test("3.24 · `health investigate` links the first contract a flaky test's title opens with, whatever follows the number, after a package name or a suite too", async () => {
  const expected = [
    { test: "4.1, 4.3 the reader", contract: "contract_4.1" },
    { test: "4.3, 4.1: the reader", contract: "contract_4.3" },
    { test: "4.1–4.3 the reader", contract: "contract_4.1" },
    { test: "4.1-4.3 the reader", contract: "contract_4.1" },
    { test: "4.1–4.3, 4.5: the reader", contract: "contract_4.1" },
    { test: "4.1, 4.3, 4.5: the reader", contract: "contract_4.1" },
    { test: "4.1/4.3 the reader", contract: "contract_4.1" },
    { test: "agent-pool 4.1, 4.3: the reader", contract: "contract_4.1" },
    { test: "watch › 4.1, 4.3 · the reader", contract: "contract_4.1" },
    { test: "4.1, 4.3 the reader › 4.5 · claims", contract: "contract_4.1" },
    { test: "the watcher's 4.3 cap › 4.1, 4.5 · the reader", contract: "contract_4.1" },
  ];
  assert.deepEqual(await contractsInvestigationsLink(expected.map(({ test }) => test)), expected);
});

test("3.24 · `health investigate` links no contract when the story has none for the number a title opens with, not a later number it has one for", async () => {
  const expected = [
    { test: "4.9, 4.36 · a flake", contract: undefined },
    { test: "4.9–4.36: a flake", contract: undefined },
    { test: "watch › 4.9 · like 4.36 does", contract: undefined },
    { test: "4.9, the reader › 4.36 · a flake", contract: undefined },
  ];
  assert.deepEqual(await contractsInvestigationsLink(expected.map(({ test }) => test)), expected);
});

test("3.24 · `health investigate` links the number standing alone later in a title no part of which opens with a number", async () => {
  const expected = [
    { test: "the cart 1.2 adds up", contract: "contract_1.2" },
    { test: "watch › a flake of 4.36", contract: "contract_4.36" },
  ];
  assert.deepEqual(await contractsInvestigationsLink(expected.map(({ test }) => test)), expected);
});
