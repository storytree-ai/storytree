import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { agentRunnerEntry } from "@storytree/agent-pool/interface";
import { SESSION_ENV, WATCHED_HARNESSES, type WatchedHarness } from "@storytree/project-and-caller/caller";
import { verb, VerbRefusal, type VerbFamily, type VerbPlace } from "@storytree/library/verbs";

import { Refusal } from "./door/answer.js";
import { parseArgs } from "./door/args.js";
import type { Context } from "./door/door.js";
import { command, family, type CommandCaller, type CommandPlace } from "./door/mount.js";

const gather = verb({
  command: { family: "garden bed", name: "gather", summary: "gather what grew" },
  tool: { absent: "a test verb" },
  inputs: {
    beds: { kind: "text", word: 0, many: true, describe: "the beds to gather from" },
    basket: { kind: "text", many: true, optional: true, describe: "a basket to fill" },
    tags: { kind: "fields", describe: "a tag to put on what is gathered" },
  },
  writes: true,
  async act({ beds, basket, tags }, context: CommandCaller) {
    return { text: `${beds.join("+")} into ${basket.join("+")} ${JSON.stringify(tags)} by ${context.writer?.actor ?? "nobody"}`, raw: true, next: [{ command: "garden", why: "unprinted" }] };
  },
});

const look = verb({
  command: { family: "garden", name: "look", summary: "look at the garden" },
  tool: { absent: "a test verb" },
  inputs: {},
  async act(_input, context: CommandCaller) {
    return { text: `looked by ${context.writer?.actor ?? "nobody"}`, next: [{ command: "garden bed gather <beds>", why: "gather" }] };
  },
});

const water = verb({
  command: { family: "garden", name: "water", summary: "water the garden, unless it rained" },
  tool: { absent: "a test verb" },
  inputs: { rained: { kind: "switch", describe: "it rained" } },
  writes: true,
  async act({ rained }, context: CommandCaller) {
    return { text: rained ? "No change: it rained." : `watered by ${context.writer!.actor} and ${context.writer!.actor}` };
  },
});

const weed = verb({
  command: { family: "garden", name: "weed", summary: "weed the garden" },
  tool: { absent: "a test verb" },
  inputs: {},
  async act() {
    throw new VerbRefusal("no weeds grow here", { next: [{ command: "garden look", why: "look again" }] });
  },
});

const prune = verb({
  command: { absent: "the garden is pruned with a tool" },
  tool: { name: "prune", description: "prune the garden" },
  inputs: {},
  async act() { return { text: "pruned" }; },
});

const garden: VerbFamily<CommandCaller> = {
  name: "garden",
  aliases: ["yard"],
  summary: "the garden",
  order: 1,
  verbs: [look, water, weed, prune],
  families: [{ name: "bed", summary: "one bed", verbs: [gather] }],
  guesses: { dig: "garden bed gather <beds>" },
  retired: { mow: { why: "the lawn is gone", instead: "garden look" } },
};

function contextOf(): { context: Context; writers: number[] } {
  const writers: number[] = [];
  const caller = { library: { name: "p" }, project: "p", session: "claude-1", folder: "/work", log: {} } as unknown as Awaited<ReturnType<Context["activityContext"]>>;
  const context = {
    cwd: "/work",
    activityContext: async () => caller,
    writer: () => { writers.push(1); return { actor: "session:claude-1" }; },
  } as unknown as Context;
  return { context, writers };
}

test("1.23 · the command line mounts a declared family with the families within it, its aliases, its guesses and its retired words; a verb's many words and repeated flags, and every flag as a field, reach its work; a verb that writes is handed the writer the answer names once its work asks for it, a refusal names its next steps as commands, and a raw answer is printed as it is; a verb whose command is declared absent is not mounted", async () => {
  const mounted = family(garden);
  assert.deepEqual(mounted.verbs.map((each) => each.name), ["look", "water", "weed"]);
  assert.deepEqual(mounted.aliases, ["yard"]);
  assert.deepEqual(mounted.guesses, garden.guesses);
  assert.deepEqual(mounted.retired, garden.retired);
  assert.equal(mounted.families?.[0]?.name, "bed");
  const gathering = mounted.families?.[0]?.verbs[0];
  assert.equal(mounted.verbs[1]?.usage, "garden water [--rained] [--project <project>] [--arc <arc>] [--increment <increment>]");
  const tidied = command({ ...gather, inputs: { ...gather.inputs, tidy: { kind: "switch", describe: "keep it" } }, writes: { when: "tidy" } });
  assert.equal(tidied.usage, "garden bed gather <beds> … [--basket <basket> …] --<field> <value> … [--tidy] [--project <project>]");
  assert.equal(gathering?.usage, "garden bed gather <beds> … [--basket <basket> …] --<field> <value> … (--project <project> | --arc <arc> | --increment <increment>)");

  const writing = contextOf();
  const gathered = await gathering!.act(parseArgs(["north", "south", "--basket", "wicker", "--basket", "tin", "--colour", "red", "--project", "p"], [], "/work"), writing.context);
  assert.deepEqual(gathered, { text: `north+south into wicker+tin {"colour":"red"} by session:claude-1`, raw: true }, "raw: no next steps");
  assert.equal(writing.writers.length, 1, "asking for the writer is what names it below the answer");

  const reading = contextOf();
  const looked = await mounted.verbs[0]!.act(parseArgs([], [], "/work"), reading.context);
  assert.deepEqual(looked, { text: "looked by nobody", next: [{ command: "storytree garden bed gather <beds>", why: "gather" }] });
  assert.equal(reading.writers.length, 0, "a verb that does not write names no writer");

  const dry = contextOf();
  assert.deepEqual(await mounted.verbs[1]!.act(parseArgs(["--rained", "--project", "p"], ["rained"], "/work"), dry.context), { text: "No change: it rained." });
  assert.equal(dry.writers.length, 0, "a writing verb whose work wrote nothing names no writer");
  const wet = contextOf();
  assert.deepEqual(await mounted.verbs[1]!.act(parseArgs(["--project", "p"], ["rained"], "/work"), wet.context), { text: "watered by session:claude-1 and session:claude-1" });
  assert.equal(wet.writers.length, 1, "the writer is asked for once, however often the work reads it");

  await assert.rejects(mounted.verbs[2]!.act(parseArgs([], [], "/work"), contextOf().context), (error: unknown) =>
    error instanceof Refusal && error.code === 1 && error.message === "no weeds grow here" && JSON.stringify(error.next) === JSON.stringify([{ command: "storytree garden look", why: "look again" }]));
});

const sweep = verb({
  command: { family: "garden", name: "sweep", summary: "see what needs sweeping, and sweep it with --tidy" },
  tool: { absent: "a test verb" },
  inputs: { tidy: { kind: "switch", describe: "sweep it" } },
  writes: { when: "tidy" },
  async act({ tidy }, context: CommandCaller) {
    return { text: tidy ? `swept in ${context.library.name} by ${context.writer!.actor}` : `leaves in ${context.library.name}` };
  },
});

test("1.56 · a command that writes only under a switch reads without a write target when the switch is off, and is refused for a missing --project, --arc or --increment, with its usage, when the switch is given; named, it writes in that library", async () => {
  const sweeping = command(sweep);
  assert.ok(sweeping.usage.includes("[--project <project>] [--arc <arc>] [--increment <increment>]"), "its usage still offers where a write goes");

  const reading = contextOf();
  assert.deepEqual(await sweeping.act(parseArgs([], ["tidy"], "/work"), reading.context), { text: "leaves in p" });
  assert.equal(reading.writers.length, 0, "a plain run names no writer");

  await assert.rejects(sweeping.act(parseArgs(["--tidy"], ["tidy"], "/work"), contextOf().context), (error: unknown) =>
    error instanceof Refusal && error.code === 2 && error.message.startsWith("A write names where it goes (ADR-1348 D3): ") && error.message.endsWith(`\nusage: storytree ${sweeping.usage}`));

  const writing = contextOf();
  assert.deepEqual(await sweeping.act(parseArgs(["--tidy", "--project", "p"], ["tidy"], "/work"), writing.context), { text: "swept in p by session:claude-1" });
  assert.equal(writing.writers.length, 1, "the switched run is handed the writer");
});

const runtime = { record: () => {} };
const noLibrary = (): never => { throw new Error("the library was opened"); };
const context = {
  cwd: "/not-a-project",
  script: "/opt/storytree/storytree.mjs",
  out: () => {},
  library: noLibrary,
  server: noLibrary,
  writer: noLibrary,
  claims: noLibrary,
  activityContext: noLibrary,
  claimContext: noLibrary,
  journey: async () => runtime,
} as unknown as Context;

const status = verb({
  command: { family: "journey", name: "status", summary: "say whether journey events are on" },
  tool: { absent: "the person's own setting" },
  inputs: {},
  callerless: true,
  async act(_input, place: VerbPlace & Partial<CommandPlace>) {
    const journey = await place.journey!();
    return { text: `${place.folder} ${place.script} ${(journey as unknown) === runtime ? "runtime" : "another"} ${place.session ?? "nobody"}${place.harness === undefined ? "" : ` on ${place.harness}`}` };
  },
});

async function inShell<T>(shell: Readonly<Record<string, string>>, work: () => Promise<T>): Promise<T> {
  const names = [...(WATCHED_HARNESSES as readonly WatchedHarness[]).flatMap((harness) => harness.shellSession === undefined ? [] : [harness.shellSession]), SESSION_ENV];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) {
    if (shell[name] === undefined) delete process.env[name];
    else process.env[name] = shell[name];
  }
  try {
    return await work();
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
}

test("1.24 · the command line mounts a callerless verb without opening the library, handing it the folder, script and journey runtime, and the shell's session when the shell names one alone; a word or flag a verb does not take is refused with code 2 and its usage", async () => {
  const mounted = command(status);
  const answered = (shell: Readonly<Record<string, string>>) => inShell(shell, async () => (await mounted.act(parseArgs([], [], context.cwd), context)).text);
  assert.equal(await answered({}), "/not-a-project /opt/storytree/storytree.mjs runtime nobody");
  assert.equal(await answered({ CODEX_THREAD_ID: "codex-1" }), "/not-a-project /opt/storytree/storytree.mjs runtime codex-1 on codex");
  assert.equal(await answered({ STORYTREE_SESSION_ID: "named-1" }), "/not-a-project /opt/storytree/storytree.mjs runtime named-1");
  assert.equal(await answered({ CODEX_THREAD_ID: "codex-1", CLAUDE_CODE_SESSION_ID: "claude-1" }), "/not-a-project /opt/storytree/storytree.mjs runtime nobody", "two harnesses naming a session hand neither");

  for (const stray of [["extra"], ["--key", "x"]]) {
    await assert.rejects(mounted.act(parseArgs(stray, [], context.cwd), context), (error: unknown) => error instanceof Refusal && error.code === 2 && error.message.endsWith("\nusage: storytree journey status") && !error.message.includes("extra"));
  }

  const { callerless: _callerless, ...called } = status;
  await assert.rejects(command(called).act(parseArgs([], [], context.cwd), context), /the library was opened/);
});

test("1.54 · The command door hands a verb the agent runner's watcher, read through its declared ./watch interface", async () => {
  const handed: unknown[] = [];
  const watched = verb({
    command: { family: "journey", name: "watched", summary: "take the watcher the door hands" },
    tool: { absent: "a test verb" },
    inputs: {},
    callerless: true,
    async act(_input, place: VerbPlace & Partial<CommandPlace>) {
      handed.push(await place.watcher!());
      return { text: "taken" };
    },
  });
  await command(watched).act(parseArgs([], [], context.cwd), context);

  const runner = (await import(pathToFileURL(agentRunnerEntry("./watch")).href)) as Record<string, unknown>;
  const [got] = handed as Record<string, unknown>[];
  assert.equal(handed.length, 1);
  for (const name of ["readFailures", "reachOf", "queueOutcome", "onMain"]) {
    assert.equal(typeof runner[name], "function", `the agent runner's watch interface declares ${name}`);
    assert.equal(got![name], runner[name], `the watcher handed carries the agent runner's ${name}`);
  }
  for (const job of ["verify", "automerge"]) {
    assert.equal((got!.FOLLOWERS as ReadonlySet<string> | undefined)?.has(job), true, `the watcher handed carries FOLLOWERS holding ${job}, a job that only reports on the others`);
  }
  assert.equal(got!.FOLLOWERS, runner.FOLLOWERS, "the FOLLOWERS handed are the agent runner's own");
});
