import assert from "node:assert/strict";
import { test } from "node:test";

import { commandInput } from "./command-input.js";
import { consumersOf, judgedByLines, mounted, verb, VerbRefusal, type VerbFamily, type VerbPlace, type VerbRange } from "./verb.js";

test("16.1 · a verb is declared once with a face on each door or why a door lacks one, and its refusal is a misuse only when it says so, carrying the steps that do the job instead", async () => {
  const look = verb({
    command: { family: "garden", name: "look", summary: "look at the garden" },
    tool: { absent: "an agent reads the plan instead" },
    inputs: { bed: { kind: "text", word: 0, describe: "which bed" } },
    callerless: true,
    async act({ bed }, context: VerbPlace) {
      if (bed === "pond") throw new VerbRefusal("a pond is no bed", { next: [{ tool: "show_garden", command: "garden show", why: "find a bed" }] });
      return { text: `${bed} at ${context.folder}` };
    },
  });
  const garden: VerbFamily<VerbPlace> = { name: "garden", summary: "the garden", order: 1, verbs: [look] };
  const [declared] = garden.verbs;
  assert.equal(mounted(declared!.command), true);
  assert.equal(mounted(declared!.tool), false);
  assert.equal(!mounted(declared!.tool) && declared!.tool.absent, "an agent reads the plan instead");

  assert.equal((await declared!.act({ bed: "north" }, { folder: "/work" }, { door: "command", say: (step) => step.command! })).text, "north at /work");
  await assert.rejects(declared!.act({ bed: "pond" }, { folder: "/work" }, { door: "tool", say: (step) => step.tool! }), (error: unknown) =>
    error instanceof VerbRefusal && error.name === "VerbRefusal" && !error.misuse && error.next.length === 1 && error.next[0]!.tool === "show_garden");
  const misuse = new VerbRefusal("this needs <bed>", { misuse: true });
  assert.equal(misuse.misuse, true);
  assert.deepEqual(misuse.next, []);
});

test("16.2 · a verb declares who calls it, and any base-set reason or time range of its own beside its consumers: left out the consumers are an agent and a person and there is no range, and a base-set agent-only verb is not judged by the lines", () => {
  const baseSet = "process_49535f785dc6 · Routing feedback notes, step 2";
  const declared = verb({
    consumers: ["agent"],
    baseSet,
    command: { family: "feedback", name: "show", summary: "show feedback" },
    tool: { absent: "the command reads it" },
    inputs: {},
    async act() { return { text: "Feedback." }; },
  });
  assert.equal(declared.baseSet, baseSet);
  const range: VerbRange = { days: 90, why: "it closes out a quarter" };
  const seldom = verb({
    consumers: ["agent"],
    range,
    command: { family: "feedback", name: "close", summary: "close feedback" },
    tool: { absent: "the command closes it" },
    inputs: {},
    async act() { return { text: "Closed." }; },
  });
  assert.deepEqual(seldom.range, { days: 90, why: "it closes out a quarter" });
  assert.equal(declared.range, undefined);
  assert.deepEqual(consumersOf({ consumers: ["user"] }), ["user"]);
  assert.deepEqual(consumersOf({ consumers: ["watcher"] }), ["watcher"]);
  assert.equal(judgedByLines(["agent"]), true, "an agent session's every call writes a door line");
  assert.equal(judgedByLines(["agent"], baseSet), false, "a base-set verb stays whatever its use, even when only agents call it");
  assert.equal(judgedByLines(["watcher"]), false, "the watcher runs with no agent session, so its calls write none");
  assert.equal(judgedByLines(["agent", "user"]), false);
  assert.deepEqual(consumersOf({}), ["agent", "user"]);
  assert.deepEqual(consumersOf({ agentOnly: "it closes out the agent session that runs it" }), ["agent"]);
});

test("16.3 · a story's package reads a verb's command words and flags to its input, refusing a required text input left out as misuse", () => {
  const water = verb({
    command: { family: "garden", name: "water", summary: "water a bed" },
    tool: { absent: "the command reads it" },
    inputs: { bed: { kind: "text", word: 0, describe: "which bed" } },
    async act() { return { text: "watered" }; },
  });
  const given = (words: readonly string[]) => ({ word: (index: number) => words[index], flag: () => undefined, flags: () => [], has: () => false, names: () => [] });
  assert.deepEqual(commandInput(water, given(["north"])), { bed: "north" });
  assert.throws(() => commandInput(water, given([])), (error: unknown) => error instanceof VerbRefusal && error.misuse && error.message === "this needs <bed>: which bed");
});
