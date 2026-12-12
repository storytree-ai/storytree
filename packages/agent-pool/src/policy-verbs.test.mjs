import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { useStoryKinds } from "@storytree/library";
import { VerbRefusal } from "@storytree/library/verbs";
import { withLibrary } from "@storytree/library/testing/pg";
import { removeTemp } from "@storytree/test-waits";

import { policyRecord, poolPolicyKinds } from "./policy.mjs";
import { POOL_FAMILIES } from "./policy-verbs.mjs";

const SOURCE = {
  machine: "mint", checkout: "/box/checkout", lanes: "/box/lanes", sessions: 3,
  cloud: { enabled: true, cap: 2, trigger: "night" }, engines: { switchAt: 95 },
};
const words = { door: "command", say: (step) => step.command };

async function machineFile(t) {
  const dir = await mkdtemp(join(tmpdir(), "pool-verbs-"));
  t.after(() => removeTemp(dir));
  const file = join(dir, "agent-pool.json");
  await writeFile(file, `${JSON.stringify(SOURCE, null, 2)}\n`);
  const before = { config: process.env.AGENT_POOL_CONFIG, host: process.env.WATCH_BOX_HOST };
  process.env.AGENT_POOL_CONFIG = file;
  delete process.env.WATCH_BOX_HOST;
  t.after(() => {
    for (const [key, value] of [["AGENT_POOL_CONFIG", before.config], ["WATCH_BOX_HOST", before.host]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return file;
}

const verbOf = (name) => POOL_FAMILIES[0].verbs.find((declared) => declared.command.name === name);
const contextOf = (library, extra = {}) => ({ folder: "/work", project: "storytree", session: "s1", library, ...extra });
const run = (name, input, context) => verbOf(name).act(input, context, words);
const mick = { actor: "owner:mick" };

test("3.52 · pool set credits the writer's actor and keeps his words, falls back to the session without a writer, and is refused with no field, no said or no record", async (t) => {
  t.after(useStoryKinds(poolPolicyKinds));
  await machineFile(t);
  await withLibrary(async (library) => {
    await assert.rejects(run("set", { "<fields>": { "cloud.cap": "4" }, said: "too early" }, contextOf(library, { writer: mick })), (error) =>
      error instanceof VerbRefusal && /no pool-policy record for mint/.test(error.message));

    await run("seed", { said: "first record" }, contextOf(library, { writer: mick }));
    const answer = await run("set", { "<fields>": { "cloud.cap": "4" }, said: "more cloud lanes" }, contextOf(library, { writer: mick }));
    assert.equal(answer.text, "Changed cloud.cap in the pool policy for mint.");
    const kept = (await policyRecord(library, "mint")).fields;
    assert.equal(kept.cloud.cap, 4);
    assert.equal(kept.change.by, "owner:mick");
    assert.equal(kept.change.said, "more cloud lanes");
    assert.deepEqual(kept.change.fields, ["cloud.cap"]);

    await run("set", { "<fields>": { "engines.switchAt": "90" }, said: "no writer here" }, contextOf(library));
    assert.equal((await policyRecord(library, "mint")).fields.change.by, "session:s1");

    const none = await run("set", { "<fields>": {}, said: "nothing" }, contextOf(library, { writer: mick })).catch((error) => error);
    assert.ok(none instanceof VerbRefusal && none.misuse && /at least one policy field/.test(none.message));
    await assert.rejects(run("set", { "<fields>": { "cloud.cap": "9" }, said: "  " }, contextOf(library, { writer: mick })), (error) =>
      error instanceof VerbRefusal && /said/.test(error.message));
    assert.equal((await policyRecord(library, "mint")).fields.cloud.cap, 4, "every refused set left the record as it was");
  });
});

test("3.52 · pool show prints the record and the change entries of its history, each with who changed it and his words, oldest first", async (t) => {
  t.after(useStoryKinds(poolPolicyKinds));
  await machineFile(t);
  await withLibrary(async (library) => {
    await run("seed", { said: "words one" }, contextOf(library, { writer: mick }));
    for (const [n, cap] of [["two", "3"], ["three", "4"], ["four", "5"], ["five", "6"]]) {
      await run("set", { "<fields>": { "cloud.cap": cap }, said: `words ${n}` }, contextOf(library, { writer: { actor: `owner:${n}` } }));
    }
    const newestFirst = new Proxy(library, { get: (target, key) => (key === "history" ? async (filter) => (await target.history(filter)).reverse() : Reflect.get(target, key)) });
    const { text } = await run("show", {}, contextOf(newestFirst));
    assert.match(text, /pool policy for mint/);
    assert.match(text, /"cap": 6/);
    assert.match(text, /"trigger": "night"/);
    assert.match(text, /owner:mick: words one/, "the seed's entry");
    const order = [...text.matchAll(/words (\w+)/g)].map((match) => match[1]);
    assert.deepEqual(order, ["one", "two", "three", "four", "five"], "every entry once, oldest first, whatever order the library hands its history in");
    assert.match(text, /owner:five: words five \(cloud\.cap\)/);
  });
});

test("3.53 · pool seed makes the record once from the machine file and pool compile answers changed, then unchanged, leaving the file's other keys", async (t) => {
  t.after(useStoryKinds(poolPolicyKinds));
  const file = await machineFile(t);
  await withLibrary(async (library) => {
    const seeded = await run("seed", { said: "from the file" }, contextOf(library, { writer: mick }));
    assert.equal(seeded.text, `Made the pool policy record for mint from ${file}.`);
    assert.equal((await policyRecord(library, "mint")).fields.change.by, "owner:mick");
    await assert.rejects(run("seed", { said: "again" }, contextOf(library, { writer: mick })), (error) => error instanceof VerbRefusal && /already exists/.test(error.message));

    assert.equal((await run("compile", {}, contextOf(library))).text, `${file} already holds the pool policy for mint.`);
    await run("set", { "<fields>": { "cloud.cap": "5" }, said: "raise it" }, contextOf(library, { writer: mick }));
    assert.equal((await run("compile", {}, contextOf(library))).text, `Wrote the pool policy for mint into ${file}.`);
    const compiled = JSON.parse(await readFile(file, "utf8"));
    assert.equal(compiled.cloud.cap, 5);
    assert.equal(compiled.checkout, "/box/checkout");
    assert.equal(compiled.sessions, 3);
    assert.equal((await run("compile", {}, contextOf(library))).text, `${file} already holds the pool policy for mint.`);
  });
});

test("3.52 · every pool verb run for a project other than storytree is refused naming storytree's library, and writes nothing", async (t) => {
  t.after(useStoryKinds(poolPolicyKinds));
  await machineFile(t);
  await withLibrary(async (library) => {
    const other = contextOf(library, { project: "other", writer: mick });
    for (const [name, input] of [["seed", { said: "wrong library" }], ["set", { "<fields>": { "cloud.cap": "4" }, said: "wrong library" }], ["show", {}], ["compile", {}]]) {
      await assert.rejects(run(name, input, other), (error) => error instanceof VerbRefusal && /storytree/.test(error.message), name);
    }
    assert.equal(await policyRecord(library, "mint"), undefined, "no verb run for another project made a record");
    await run("seed", { said: "storytree's own" }, contextOf(library, { writer: mick }));
    await assert.rejects(run("set", { "<fields>": { "cloud.cap": "9" }, said: "wrong library" }, other), VerbRefusal);
    assert.equal((await policyRecord(library, "mint")).fields.cloud.cap, 2, "a set for another project changed nothing");
  });
});

test("3.59 · the verbs module loads synchronously through require under tsx and its pool cloud family still carries the log verb", () => {
  const verbsPath = createRequire(import.meta.url).resolve("@storytree/agent-pool/verbs");
  const script = `const verbs = require(${JSON.stringify(verbsPath)}); const cloud = verbs.POOL_FAMILIES[0].families.find((family) => family.name === "cloud"); process.stdout.write(JSON.stringify(cloud.verbs.map((declared) => declared.command.family + " " + declared.command.name)));`;
  const ran = spawnSync(process.execPath, ["--import", "tsx", "-e", script], { cwd: join(import.meta.dirname, ".."), encoding: "utf8" });
  assert.equal(ran.status, 0, String(ran.stderr).split("\n").filter((line) => line.length < 300 && /ERROR|Error/.test(line)).join("\n"));
  assert.deepEqual(JSON.parse(ran.stdout), ["pool cloud log"]);
});
