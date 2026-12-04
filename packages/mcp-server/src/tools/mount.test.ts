// Capability 6 · Tool server (the MCP server)
import assert from "node:assert/strict";
import { test } from "node:test";

import type { z } from "zod";

import { verb, VerbRefusal, type Verb } from "@storytree/library/verbs";

import { mountTools } from "./mount.js";
import type { Answer, Call, Define } from "./server.js";

test("6.54 a mounted verb's next steps are named as tools, below its sentence and in its data; a step with no tool is named as its command; an answer with none adds nothing", async () => {
  const offers: Verb = {
    command: { family: "thing", name: "show", summary: "show a thing" },
    tool: { name: "show_thing", description: "Show a thing." },
    inputs: { id: { kind: "text", describe: "the thing" }, bare: { kind: "switch", describe: "no next steps" } },
    async act({ id, bare }) {
      return bare
        ? { text: `Thing ${id}.` }
        : { text: `Thing ${id}.`, data: { id }, next: [{ tool: "open", command: "library read <id>", why: "read it whole" }, { command: "session list --all", why: "the hidden sessions too" }] };
    },
  };
  const served = new Map<string, (args: Record<string, unknown>, call: Call) => Promise<Answer>>();
  const define = ((name, _description, _input, act) => served.set(name, act as never)) as Define;
  mountTools(define, [offers]);
  const call = { caller: { session: "s1" }, folder: process.cwd() } as unknown as Call;

  const answer = await served.get("show_thing")!({ id: "t1" }, call);
  assert.equal(answer.text, "Thing t1.\n\nnext:\n  - open                           (read it whole)\n  - storytree session list --all   (the hidden sessions too)");
  assert.deepEqual(answer.data, { id: "t1", next: [{ step: "open", why: "read it whole" }, { step: "storytree session list --all", why: "the hidden sessions too" }] });

  const bare = await served.get("show_thing")!({ id: "t1", bare: true }, call);
  assert.equal(bare.text, "Thing t1.");
  assert.equal(bare.data, undefined);
});

test("6.76 a mounted verb's optional text input may be left out of its tool call, and the verb reads it as nothing; a required one may not", async () => {
  const prunes: Verb = {
    command: { family: "tree", name: "prune", summary: "prune a tree" },
    tool: { name: "prune_tree", description: "Prune a tree." },
    inputs: { id: { kind: "text", describe: "the tree" }, to: { kind: "text", optional: true, describe: "the height to prune it to" } },
    async act({ id, to }) {
      return { text: `Pruned ${id} to ${to ?? "nothing named"}.` };
    },
  };
  const served = new Map<string, { input: z.ZodObject; act: (args: Record<string, unknown>, call: Call) => Promise<Answer> }>();
  const define = ((name, _description, input, act) => served.set(name, { input, act: act as never })) as Define;
  mountTools(define, [prunes]);
  const call = { caller: { session: "s1" }, folder: process.cwd() } as unknown as Call;
  const tool = served.get("prune_tree")!;

  const left = tool.input.safeParse({ id: "t1" });
  assert.equal(left.success, true);
  assert.equal((await tool.act(left.data!, call)).text, "Pruned t1 to nothing named.");
  assert.equal((await tool.act(tool.input.parse({ id: "t1", to: "2m" }), call)).text, "Pruned t1 to 2m.");
  assert.equal(tool.input.safeParse({ to: "2m" }).success, false);
});

test("6.77 a mounted verb's many text input is a list of non-empty strings in its tool call, left out only when optional, and its fields input an optional object of strings", async () => {
  const plants = verb({
    command: { family: "bed", name: "plant", summary: "plant a bed" },
    tool: { name: "plant_bed", description: "Plant a bed." },
    inputs: {
      trees: { kind: "text", many: true, describe: "the trees" },
      bulbs: { kind: "text", many: true, optional: true, describe: "the bulbs" },
      labels: { kind: "fields", describe: "a label for each tree" },
    },
    async act({ trees, bulbs, labels }) {
      return { text: `Planted ${trees.join(", ")}; bulbs ${bulbs.join(", ") || "none"}; labels ${JSON.stringify(labels)}.` };
    },
  });
  const served = new Map<string, { input: z.ZodObject; act: (args: Record<string, unknown>, call: Call) => Promise<Answer> }>();
  const define = ((name, _description, input, act) => served.set(name, { input, act: act as never })) as Define;
  mountTools(define, [plants]);
  const call = { caller: { session: "s1" }, folder: process.cwd() } as unknown as Call;
  const tool = served.get("plant_bed")!;

  const bare = tool.input.safeParse({ trees: ["oak"] });
  assert.equal(bare.success, true);
  assert.equal((await tool.act(bare.data!, call)).text, "Planted oak; bulbs none; labels {}.");
  const full = tool.input.parse({ trees: ["oak", "ash"], bulbs: ["tulip"], labels: { oak: "by the gate" } });
  assert.equal((await tool.act(full, call)).text, `Planted oak, ash; bulbs tulip; labels {"oak":"by the gate"}.`);
  assert.equal(tool.input.safeParse({}).success, false);
  assert.equal(tool.input.safeParse({ trees: "oak" }).success, false);
  assert.equal(tool.input.safeParse({ trees: ["oak", ""] }).success, false);
  assert.equal(tool.input.safeParse({ trees: ["oak"], labels: { oak: true } }).success, false);
});

test("6.78 a mounted verb's count input is a whole number above 0 in its tool call, left out only when optional, and its fields input marked json an optional object of any values", async () => {
  const measures = verb({
    command: { family: "bed", name: "measure", summary: "measure a bed" },
    tool: { name: "measure_bed", description: "Measure a bed." },
    inputs: {
      rows: { kind: "count", describe: "how many rows" },
      limit: { kind: "count", optional: true, describe: "how many to measure" },
      notes: { kind: "fields", json: true, describe: "a note on each bed" },
    },
    async act({ rows, limit, notes }) {
      return { text: `Measured ${rows} rows, ${limit ?? "every"} bed, notes ${JSON.stringify(notes)}.` };
    },
  });
  const served = new Map<string, { input: z.ZodObject; act: (args: Record<string, unknown>, call: Call) => Promise<Answer> }>();
  const define = ((name, _description, input, act) => served.set(name, { input, act: act as never })) as Define;
  mountTools(define, [measures]);
  const call = { caller: { session: "s1" }, folder: process.cwd() } as unknown as Call;
  const tool = served.get("measure_bed")!;

  const full = tool.input.parse({ rows: 3, limit: 2, notes: { oak: ["by the gate"], elm: { height: 4 } } });
  assert.equal((await tool.act(full, call)).text, `Measured 3 rows, 2 bed, notes {"oak":["by the gate"],"elm":{"height":4}}.`);
  assert.equal((await tool.act(tool.input.parse({ rows: 3 }), call)).text, "Measured 3 rows, every bed, notes {}.");
  for (const rows of [0, 2.5, "3", undefined]) assert.equal(tool.input.safeParse({ rows }).success, false, `rows ${String(rows)} is refused`);
});

test("6.110 · a verb served as a tool is handed the library server the tool server opened for the call, as the command line hands its own", async () => {
  const opened = { name: "the call's library server" };
  const reads: Verb = {
    command: { family: "store", name: "read", summary: "read a store kept beside the library" },
    tool: { name: "read_store", description: "Read a store." },
    inputs: {},
    async act(_inputs, context) {
      if (context.server === undefined) throw new VerbRefusal("This door has no library server open.");
      return { text: context.server === (opened as unknown) ? "the server of the call" : "another server" };
    },
  };
  const served = new Map<string, (args: Record<string, unknown>, call: Call) => Promise<Answer>>();
  const define = ((name, _description, _input, act) => served.set(name, act as never)) as Define;
  mountTools(define, [reads]);

  const answer = await served.get("read_store")!({}, { caller: { session: "s1" }, folder: process.cwd(), storytree: opened } as unknown as Call);
  assert.equal(answer.text, "the server of the call");
  assert.equal(answer.refused, undefined);
});
