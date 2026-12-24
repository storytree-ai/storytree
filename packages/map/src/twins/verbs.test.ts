import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { commandInput } from "@storytree/library/command-input";
import { VerbRefusal, type DoorWords, type VerbContext, type VerbValue } from "@storytree/library/verbs";
import { removeTemp } from "@storytree/test-waits";

import { readNodeFunctions } from "./functions.js";
import { TWIN_FAMILIES } from "./verbs.js";

const WORDS: DoorWords = { door: "command", say: (step) => step.command ?? step.tool! };
const posixOnly = process.platform === "win32" ? "platform:win32: the stand-in claude is an executable script, which Windows does not run" : false;

const under = (at: string, files: Readonly<Record<string, string>>): Record<string, string> => Object.fromEntries(Object.entries(files).map(([name, text]) => [name.replace("packages/shop", at), text]));

const sorter = (name: string): string => `export function ${name}(items, factor) {
  const out = [];
  for (const item of items) {
    out.push(order(item) * factor + item.length - 1);
  }
  return out.length > 0 ? out : null;
}
`;

const FILES = {
  "packages/shop/src/a.ts": sorter("sortRowsA"),
  "packages/shop/src/b.ts": sorter("sortRowsB"),
  "packages/shop/src/c.ts": `export function sendMail(text, limit) {
  let count = 0;
  while (count < limit && text.length > count) {
    if (text.charCodeAt(count) === 10) { break; }
    count += 2;
  }
  return text.slice(0, count).trim() + "..." + count;
}
`,
  "packages/shop/src/d.ts": `export async function archiveAll(path, options) {
  try {
    const data = await readFile(path, "utf8");
    const parsed = JSON.parse(data);
    return Object.keys(parsed).filter((key) => options.has(key)).length;
  } catch (error) {
    throw new Error("cannot read " + path + ": " + error.message);
  }
}
`,
};

const SORTS = "Sorts rows by their order";
const MAIL = "Sends mail from text";

interface Library {
  functionDescriptions(hashes: readonly string[]): Promise<Map<string, { hash: string; description: string; model: string }>>;
  recordFunctionDescriptions(descriptions: readonly { hash: string; description: string; model: string }[]): Promise<void>;
  embedTexts(texts: readonly string[]): Promise<Float32Array[]>;
}

function standInLibrary(): Library {
  const kept = new Map<string, { hash: string; description: string; model: string }>();
  return {
    async functionDescriptions(hashes) {
      return new Map(hashes.flatMap((hash) => (kept.has(hash) ? [[hash, kept.get(hash)!] as const] : [])));
    },
    async recordFunctionDescriptions(descriptions) {
      for (const description of descriptions) if (!kept.has(description.hash)) kept.set(description.hash, { ...description });
    },
    async embedTexts(texts) {
      return texts.map((text) => (text === SORTS ? Float32Array.of(1, 0, 0) : text === MAIL ? Float32Array.of(0, 1, 0) : Float32Array.of(0, 0, 1)));
    },
  };
}

const bare = TWIN_FAMILIES.find((family) => family.name === "twins")!.bare!;
const nodeKey = Object.entries(bare.inputs).find(([, input]) => input.kind === "text" && input.word === 0)![0];

async function inFixture(body: (folder: string, library: Library) => Promise<void>, files: Readonly<Record<string, string>> = FILES): Promise<void> {
  const folder = await mkdtemp(path.join(tmpdir(), "twins-verb-"));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await writeFile(path.join(folder, name), text);
  }
  try {
    await body(folder, standInLibrary());
  } finally {
    await removeTemp(folder);
  }
}

function given(words: readonly string[], flags: Readonly<Record<string, string | readonly string[]>>) {
  const all = (name: string): readonly string[] => { const value = flags[name]; return value === undefined ? [] : typeof value === "string" ? [value] : value; };
  return { word: (index: number) => words[index], flag: (name: string) => all(name).at(-1), flags: all, has: (name: string) => name in flags, names: () => Object.keys(flags) };
}

const run = async (folder: string, library: Library, node: string, input: Record<string, VerbValue> = {}): Promise<string[]> => {
  const context = { folder, project: "p", session: "s", library, server: undefined } as unknown as VerbContext;
  const answer = await bare.act({ [nodeKey]: node, "no-describe": false, json: false, ...input }, context, WORDS);
  return answer.text.split("\n").filter((line) => line.trim() !== "");
};

test("11.5 · twins is a bare verb, family twins at order 18, taking a node, --no-describe and --json", () => {
  assert.deepEqual(TWIN_FAMILIES.map(({ name, order }) => [name, order]), [["twins", 18]]);
  assert.equal(bare.inputs["no-describe"]?.kind, "switch");
  assert.equal(bare.inputs.json?.kind, "switch");
});

test("11.5 · an unknown node is refused as a misuse before the library is read", async () => {
  const unopened = new Proxy({}, { get: (_target, name) => { throw new Error(`the library was read: ${String(name)}`); } });
  await inFixture(async (folder) => {
    const context = { folder, project: "p", session: "s", library: unopened, server: unopened } as unknown as VerbContext;
    const error = await bare.act({ [nodeKey]: "nope", "no-describe": true, json: false }, context, WORDS).then(() => undefined, (thrown: unknown) => thrown);
    assert.ok(error instanceof VerbRefusal, String(error));
    assert.equal(error.misuse, true);
    assert.ok(error.message.includes("nope"), error.message);
  });
});

test("11.5 · --no-describe prints the list from what the table holds, naming the functions without a description, and runs no describer", async () => {
  const previous = process.env.STORYTREE_DESCRIBER_COMMAND;
  process.env.STORYTREE_DESCRIBER_COMMAND = "/nonexistent/claude";
  try {
    await inFixture(async (folder, library) => {
      const none = await run(folder, library, "shop", { "no-describe": true });
      assert.equal(none[0], "shop: 4 functions, 0 described, 4 without a description, 1 pairs");
      assert.equal(none.length, 2);
      assert.equal(none[1]!.trim().split(/\s+/)[0], "-", "a structural twin has no similarity");
      assert.ok(none[1]!.includes("src/a.ts:1 sortRowsA") && none[1]!.includes("src/b.ts:1 sortRowsB") && none[1]!.includes("structure"), none[1]);

      const hashes = new Map((await readNodeFunctions(path.join(folder, "packages/shop"), "shop")).map((entry) => [entry.name, entry.hash]));
      await library.recordFunctionDescriptions([
        { hash: hashes.get("sortRowsA")!, description: SORTS, model: "seed" },
        { hash: hashes.get("sortRowsB")!, description: SORTS, model: "seed" },
        { hash: hashes.get("sendMail")!, description: MAIL, model: "seed" },
      ]);

      const seeded = await run(folder, library, "shop", { "no-describe": true });
      assert.equal(seeded[0], "shop: 4 functions, 3 described, 1 without a description, 1 pairs");
      assert.equal(seeded.length, 2);
      assert.notEqual(seeded[1]!.trim().split(/\s+/)[0], "-", "a description twin has its similarity first");
      assert.ok(seeded[1]!.includes("description") && seeded[1]!.includes("src/a.ts:1 sortRowsA") && seeded[1]!.includes("src/b.ts:1 sortRowsB"), seeded[1]);
    });
  } finally {
    if (previous === undefined) delete process.env.STORYTREE_DESCRIBER_COMMAND;
    else process.env.STORYTREE_DESCRIBER_COMMAND = previous;
  }
});

test("11.5 · without --no-describe it describes the undescribed functions first, then prints the list from the table, and a second run asks the describer for none", { skip: posixOnly }, async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "twins-describer-"));
  const command = path.join(scratch, "claude");
  const calls = path.join(scratch, "calls.log");
  await writeFile(command, `#!${process.execPath}
const fs = require("node:fs");
const stdin = fs.readFileSync(0, "utf8");
fs.appendFileSync(process.env.RECORD_TO, "called\\n");
const sections = stdin.split(/^### /m).slice(1);
const describe = (code) => code.includes("sortRows") ? ${JSON.stringify(SORTS)} : code.includes("sendMail") ? ${JSON.stringify(MAIL)} : "Archives every key";
process.stdout.write(sections.map((section) => { const [id, ...code] = section.split("\\n"); return JSON.stringify({ id, d: describe(code.join("\\n")) }); }).join("\\n") + "\\n");
`);
  await chmod(command, 0o755);
  const saved = { command: process.env.STORYTREE_DESCRIBER_COMMAND, record: process.env.RECORD_TO, token: process.env.CLAUDE_CODE_OAUTH_TOKEN };
  Object.assign(process.env, { STORYTREE_DESCRIBER_COMMAND: command, RECORD_TO: calls, CLAUDE_CODE_OAUTH_TOKEN: "lane-token" });
  try {
    await inFixture(async (folder, library) => {
      const first = await run(folder, library, "shop");
      assert.equal(first[0], "shop: 4 functions, 4 described, 0 without a description, 1 pairs");
      assert.ok(first[1]!.includes("description") && first[1]!.includes("sortRowsA") && first[1]!.includes("sortRowsB"), first[1]);
      assert.equal((await readFile(calls, "utf8")).trim().split("\n").length, 1);

      assert.deepEqual(await run(folder, library, "shop"), first);
      assert.equal((await readFile(calls, "utf8")).trim().split("\n").length, 1, "the second run found every description in the table");
    });
  } finally {
    for (const [key, value] of [["STORYTREE_DESCRIBER_COMMAND", saved.command], ["RECORD_TO", saved.record], ["CLAUDE_CODE_OAUTH_TOKEN", saved.token]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await removeTemp(scratch);
  }
});

const STEP_FILES = {
  "packages/shop/src/a.ts": "export function twinA(p) {\n  run(alpha.beta.gamma.delta(zeta, eta.theta), iota);\n}\n",
  "packages/shop/src/b.ts": "export function twinB(p) {\n  run(alpha.beta.gamma.delta(zeta, eta.theta), kappa);\n}\n",
  "packages/shop/src/fills.ts": Array.from({ length: 6 }, (_, index) => `export function fill${index}(p) {\n  sink${index}(p.one${index}, p.two${index}, "x${index}");\n}\n`).join("\n"),
};

async function stepsRun(input: Record<string, VerbValue>): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "twins-steps-verb-"));
  const previous = process.env.STORYTREE_DESCRIBER_COMMAND;
  process.env.STORYTREE_DESCRIBER_COMMAND = "/nonexistent/claude";
  try {
    for (const [name, text] of Object.entries(STEP_FILES)) {
      await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
      await writeFile(path.join(folder, name), text);
    }
    const unopened = new Proxy({}, { get: (_target, name) => { throw new Error(`the library was read: ${String(name)}`); } });
    const context = { folder, project: "p", session: "s", library: unopened, server: unopened } as unknown as VerbContext;
    return (await bare.act({ [nodeKey]: "shop", "no-describe": false, json: false, steps: true, ...input }, context, WORDS)).text;
  } finally {
    if (previous === undefined) delete process.env.STORYTREE_DESCRIBER_COMMAND;
    else process.env.STORYTREE_DESCRIBER_COMMAND = previous;
    await removeTemp(folder);
  }
}

test("11.8 · --steps is a switch of the twins verb, with --min-weight and --min-overlap beside it", () => {
  assert.equal(bare.inputs.steps?.kind, "switch");
  assert.ok(bare.inputs["min-weight"] !== undefined && bare.inputs["min-overlap"] !== undefined);
});

test("11.8 · `twins <node> --steps` with neither --min-weight nor --min-overlap given is read, not refused, leaving both unset for the steps pass's defaults 20 and 0.7", () => {
  let input: Record<string, unknown> = {};
  assert.doesNotThrow(() => { input = commandInput(bare, given(["agent-pool"], { steps: "" })); });
  assert.deepEqual(input, { node: "agent-pool", "no-describe": false, steps: true, "min-weight": undefined, "min-overlap": undefined, json: false });
});

test("11.8 · --steps lists each pair's two places, its score and its shared step, asking no describer and reading no library description", async () => {
  const text = await stepsRun({ "min-weight": "10" });
  const lines = text.split("\n").filter((line) => line.includes("twinA"));
  assert.equal(lines.length, 1, text);
  assert.ok(lines[0]!.includes("src/a.ts:1 twinA") && lines[0]!.includes("src/b.ts:1 twinB"), lines[0]);
  assert.ok(lines[0]!.includes("alpha.beta.gamma.delta"), "the shared step");
  assert.equal(text.split("\n").filter((line) => line.includes("fill")).length, 0, text);
});

test("11.8 · --steps --json answers the node and each pair's places, weight, overlap, shared names and both steps", async () => {
  const answer = JSON.parse(await stepsRun({ "min-weight": "10", json: true })) as { node: string; pairs: { a: string; b: string; weight: number; overlap: number; shared: string[]; stepA: unknown; stepB: unknown }[] };
  assert.equal(answer.node, "shop");
  assert.equal(answer.pairs.length, 1);
  const [pair] = answer.pairs;
  assert.deepEqual([pair!.a, pair!.b].sort(), ["src/a.ts:1 twinA", "src/b.ts:1 twinB"]);
  assert.ok(Math.abs(pair!.weight - 16) < 1e-9 && Math.abs(pair!.overlap - 16 / 22) < 1e-9, `${pair!.weight} ${pair!.overlap}`);
  assert.deepEqual([...pair!.shared].sort(), ["alpha", "beta", "delta", "eta", "gamma", "run", "theta", "zeta"]);
  assert.ok(JSON.stringify(pair!.stepA).includes("alpha.beta.gamma.delta") && JSON.stringify(pair!.stepB).includes("alpha.beta.gamma.delta"));
});

test("11.8 · --min-weight and --min-overlap replace the settings 20 and 0.7", async () => {
  const pairsOf = async (input: Record<string, VerbValue>): Promise<number> => (JSON.parse(await stepsRun({ json: true, ...input })) as { pairs: unknown[] }).pairs.length;
  assert.equal(await pairsOf({}), 0, "the pair's weight of 16 is under the default 20");
  assert.equal(await pairsOf({ "min-weight": "10" }), 1);
  assert.equal(await pairsOf({ "min-weight": "17" }), 0);
  assert.equal(await pairsOf({ "min-weight": "10", "min-overlap": "0.72" }), 1);
  assert.equal(await pairsOf({ "min-weight": "10", "min-overlap": "0.73" }), 0);
});

const LONG_STEP = (who: string): string => `export function ${who === "upsilon" ? "twinC" : "twinD"}(items, limit) {
${who === "upsilon" ? "" : `  const total = [];
  for (const item of items) {
    if (item.size > limit) {
      total.push(item.size * limit + 7);
    }
  }
`}  exec(
    ${who},
    omega.psi.chi.phi(rho, sigma.tau),
    "a-long-literal-padding-the-shared-statement-well-past-one-hundred-and-twenty-characters-once-its-whitespace-is-collapsed"
  );
${who === "upsilon" ? "" : "  return total.length > 0 ? total : null;\n"}}
`;

const PAD = "[p, p, p, p, p, p, p, p, p, p, p, p]";

const MERGE_FILES = {
  "packages/shop/src/a.ts": `export function twinA(p) {\n  run(${PAD}, alpha.beta.gamma.delta(zeta, eta.theta), iota);\n}\n`,
  "packages/shop/src/b.ts": `export function twinB(p) {\n  run(${PAD}, alpha.beta.gamma.delta(zeta, eta.theta), kappa);\n}\n`,
  "packages/shop/src/e.ts": FILES["packages/shop/src/c.ts"].replace("sendMail", "mailer"),
  "packages/shop/src/f.ts": FILES["packages/shop/src/d.ts"].replace("archiveAll", "archiver"),
  "packages/shop/src/c.ts": LONG_STEP("upsilon"),
  "packages/shop/src/d.ts": LONG_STEP("nu"),
  "packages/shop/src/fills.ts": Array.from({ length: 10 }, (_, index) => `export function fill${index}(p) {\n  sink${index}(p.one${index}, p.two${index}, "x${index}");\n}\n`).join("\n"),
};

async function inMerged(body: (folder: string, library: Library) => Promise<void>, at = "packages/shop"): Promise<void> {
  await inFixture(async (folder, library) => {
    const hashes = new Map((await readNodeFunctions(path.join(folder, at), path.basename(at))).map((entry) => [entry.name, entry.hash]));
    await library.recordFunctionDescriptions([
      { hash: hashes.get("twinA")!, description: SORTS, model: "seed" },
      { hash: hashes.get("twinB")!, description: SORTS, model: "seed" },
      { hash: hashes.get("mailer")!, description: MAIL, model: "seed" },
      { hash: hashes.get("archiver")!, description: MAIL, model: "seed" },
    ]);
    await body(folder, library);
  }, under(at, MERGE_FILES));
}

const pairLines = async (folder: string, library: Library, first: string, second: string): Promise<string[]> =>
  (await run(folder, library, "shop", { "no-describe": true })).slice(1).filter((line) => line.includes(` ${first}`) && line.includes(` ${second}`));

test("11.10 · twins prints a pair both passes find once, with its similarity, label both, finders, both places and the shared step", async () => {
  await inMerged(async (folder, library) => {
    const lines = await pairLines(folder, library, "twinA", "twinB");
    assert.equal(lines.length, 1, lines.join("\n"));
    const cells = lines[0]!.split(/ {2}/);
    assert.equal(cells.length, 6, lines[0]);
    assert.equal(cells[0]!.trim(), "1.000");
    assert.equal(cells[1], "both");
    assert.ok(cells[2]!.split("+").includes("description"), cells[2]);
    assert.equal(cells[3], "src/a.ts:1 twinA");
    assert.equal(cells[4], "src/b.ts:1 twinB");
    assert.equal(cells[5]!.replace(/;$/, ""), `run(${PAD}, alpha.beta.gamma.delta(zeta, eta.theta), iota)`, "the first function's step");
  });
});

test("11.10 · twins prints a pair only the steps pass finds with label steps, - for similarity and finders, and its shared step whitespace-collapsed and cut at 120", async () => {
  await inMerged(async (folder, library) => {
    const lines = await pairLines(folder, library, "twinC", "twinD");
    assert.equal(lines.length, 1, lines.join("\n"));
    const cells = lines[0]!.split(/ {2}/);
    assert.equal(cells.length, 6, lines[0]);
    assert.equal(cells[0]!.trim(), "-");
    assert.equal(cells[1], "steps");
    assert.equal(cells[2], "-");
    assert.equal(cells[3], "src/c.ts:1 twinC");
    assert.equal(cells[4], "src/d.ts:1 twinD");
    assert.equal(cells[5]!.length, 120, cells[5]);
    assert.ok(cells[5]!.startsWith("exec( upsilon, omega.psi.chi.phi(rho, sigma.tau), \"a-long-literal"), `a's own step, collapsed: ${cells[5]}`);
  });
});

test("11.10 · a pair only the description pass finds prints with its pass label, no shared step and nothing after the places", async () => {
  await inMerged(async (folder, library) => {
    const lines = await pairLines(folder, library, "mailer", "archiver");
    assert.equal(lines.length, 1, lines.join("\n"));
    const cells = lines[0]!.split(/ {2}/);
    assert.equal(cells.length, 5, lines[0]);
    assert.equal(cells[0]!.trim(), "1.000");
    assert.equal(cells[1], "description");
    assert.equal(cells[2], "description");
    assert.equal(cells[3], "src/e.ts:1 mailer");
    assert.equal(cells[4], "src/f.ts:1 archiver");
  });
});

interface MergedJson { a: string; b: string; pass: string; similarity?: number | null; found: string[]; weight?: number; overlap?: number; shared?: string[]; stepA?: { code: string }; stepB?: { code: string } }

test("11.10 · --json answers each pair's places, pass, similarity and finders, and the steps pass's weight, overlap, shared names and both steps when it found the pair", async () => {
  await inMerged(async (folder, library) => {
    const answer = JSON.parse((await run(folder, library, "shop", { "no-describe": true, json: true })).join("\n")) as { pairs: MergedJson[] };
    const named = (first: string, second: string): MergedJson[] => answer.pairs.filter(({ a, b }) => a.endsWith(` ${first}`) && b.endsWith(` ${second}`));

    assert.equal(named("twinA", "twinB").length, 1);
    const both = named("twinA", "twinB")[0]!;
    assert.equal(both.a, "src/a.ts:1 twinA");
    assert.equal(both.b, "src/b.ts:1 twinB");
    assert.equal(both.pass, "both");
    assert.ok(Math.abs(both.similarity! - 1) < 1e-6, String(both.similarity));
    assert.ok(both.found.includes("description"));
    const functions = 17;
    const weight = 8 * Math.log2(functions / 2);
    assert.ok(Math.abs(both.weight! - weight) < 1e-9, String(both.weight));
    assert.ok(Math.abs(both.overlap! - weight / (weight + 2 * Math.log2(functions))) < 1e-9, String(both.overlap));
    assert.deepEqual([...both.shared!].sort(), ["alpha", "beta", "delta", "eta", "gamma", "run", "theta", "zeta"]);
    assert.ok(both.stepA!.code.includes("iota") && both.stepB!.code.includes("kappa"), "stepA is the first function's step");

    assert.equal(named("twinC", "twinD").length, 1);
    const stepsOnly = named("twinC", "twinD")[0]!;
    assert.equal(stepsOnly.pass, "steps");
    assert.ok(stepsOnly.similarity === undefined || stepsOnly.similarity === null, String(stepsOnly.similarity));
    assert.deepEqual(stepsOnly.found, []);
    assert.ok(stepsOnly.weight! >= 20 && stepsOnly.overlap! >= 0.7, `${stepsOnly.weight} ${stepsOnly.overlap}`);
    assert.ok(stepsOnly.shared!.includes("omega") && stepsOnly.shared!.includes("tau"));
    assert.ok(stepsOnly.stepA!.code.includes("upsilon") && stepsOnly.stepB!.code.includes("nu,"));

    const descriptionOnly = named("mailer", "archiver")[0]!;
    assert.equal(descriptionOnly.pass, "description");
    assert.equal(descriptionOnly.weight, undefined);
    assert.equal(descriptionOnly.stepA, undefined);
  });
});

const PLUGIN = "factory/plugins/megaphone";

test("11.5 · twins <node> lists the twins of a plugin's node, read from factory/plugins/<node>/ where packages/<node> is no folder", async () => {
  await inFixture(async (folder, library) => {
    const lines = await run(folder, library, "megaphone", { "no-describe": true });
    assert.equal(lines[0], "megaphone: 4 functions, 0 described, 4 without a description, 1 pairs");
    assert.equal(lines.length, 2, lines.join("\n"));
    assert.ok(lines[1]!.includes("src/a.ts:1 sortRowsA") && lines[1]!.includes("src/b.ts:1 sortRowsB"), lines[1]);
  }, under(PLUGIN, FILES));
});

test("11.5 · where packages/<node> and factory/plugins/<node> are both folders, twins <node> reads packages/<node>", async () => {
  await inFixture(async (folder, library) => {
    assert.equal((await run(folder, library, "shop", { "no-describe": true }))[0], "shop: 4 functions, 0 described, 4 without a description, 1 pairs");
    assert.equal((await run(folder, library, "megaphone", { "no-describe": true }))[0], "megaphone: 1 functions, 0 described, 1 without a description, 0 pairs");
  }, { ...FILES, "factory/plugins/shop/src/other.ts": sorter("sortRowsElsewhere"), "factory/plugins/megaphone/src/a.ts": sorter("sortRowsA") });
});

test("11.5 · a node that is a folder under neither packages/ nor factory/plugins/ is refused as a misuse naming both, and the node input's description names both", async () => {
  const described = (bare.inputs as Record<string, { describe?: string }>)[nodeKey]!.describe ?? "";
  await inFixture(async (folder, library) => {
    const error = await bare.act({ [nodeKey]: "foghorn", "no-describe": true, json: false }, { folder, project: "p", session: "s", library, server: undefined } as unknown as VerbContext, WORDS).then(() => undefined, (thrown: unknown) => thrown);
    assert.ok(error instanceof VerbRefusal, String(error));
    assert.equal(error.misuse, true);
    assert.ok(error.message.includes("foghorn") && error.message.includes("packages/") && error.message.includes("factory/plugins/"), error.message);
  }, under(PLUGIN, FILES));
  assert.ok(described.includes("packages/") && described.includes("factory/plugins/"), described);
});

test("11.8 · --steps lists the step pairs of a plugin's node, read from factory/plugins/<node>/", async () => {
  await inFixture(async (folder, library) => {
    const answer = JSON.parse((await run(folder, library, "megaphone", { steps: true, "min-weight": "10", json: true })).join("\n")) as { node: string; pairs: { a: string; b: string }[] };
    assert.equal(answer.node, "megaphone");
    assert.deepEqual(answer.pairs.map(({ a, b }) => [a, b].sort()), [["src/a.ts:1 twinA", "src/b.ts:1 twinB"]]);
  }, under(PLUGIN, STEP_FILES));
});

test("11.10 · twins prints the merged list of a plugin's node: a pair both passes find once, labelled both, with both places and the shared step", async () => {
  await inMerged(async (folder, library) => {
    const answer = JSON.parse((await run(folder, library, "megaphone", { "no-describe": true, json: true })).join("\n")) as { pairs: MergedJson[] };
    const pairs = answer.pairs.filter(({ a, b }) => a.endsWith(" twinA") && b.endsWith(" twinB"));
    assert.equal(pairs.length, 1, JSON.stringify(answer.pairs));
    assert.deepEqual([pairs[0]!.a, pairs[0]!.b, pairs[0]!.pass], ["src/a.ts:1 twinA", "src/b.ts:1 twinB", "both"]);
    assert.ok(pairs[0]!.stepA!.code.includes("iota") && pairs[0]!.stepB!.code.includes("kappa"), JSON.stringify(pairs[0]));
  }, PLUGIN);
});
