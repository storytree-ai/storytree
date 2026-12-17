import assert from "node:assert/strict";
import { test } from "node:test";

import { describeFunctions, type Describer } from "./describe.js";
import type { NodeFunction } from "./functions.js";

type Table = Parameters<typeof describeFunctions>[0];

async function withLibrary(body: (library: Table) => Promise<void>): Promise<void> {
  const kept = new Map<string, { hash: string; description: string; model: string }>();
  await body({
    async functionDescriptions(hashes) {
      return new Map(hashes.flatMap((hash) => (kept.has(hash) ? [[hash, kept.get(hash)!] as const] : [])));
    },
    async recordFunctionDescriptions(descriptions) {
      for (const description of descriptions) if (!kept.has(description.hash)) kept.set(description.hash, { ...description });
    },
  });
}

function fn(name: string, code = `body of ${name}`): NodeFunction {
  return { node: "shop", file: `src/${name}.ts`, line: 1, endLine: 9, name, tokens: 50, hash: `hash-${name}-${code.length}-${code.slice(-6)}`, code, shape: [], calls: [] };
}

function recording(fail: (batch: number) => boolean = () => false): Describer & { batches: { id: string; code: string }[][] } {
  const batches: { id: string; code: string }[][] = [];
  const describer = (async (batch: readonly { id: string; code: string }[]) => {
    batches.push(batch.map(({ id, code }) => ({ id, code })));
    if (fail(batches.length)) throw new Error(`the model refused batch ${batches.length}`);
    return new Map(batch.map(({ id, code }) => [id, `does ${code}`]));
  }) as unknown as Describer & { batches: { id: string; code: string }[][] };
  describer.batches = batches;
  return describer;
}

test("11.2 · the pass asks for each distinct hash the table lacks once, in batches of the given size under unique short ids, and writes every answer with the model name", async () => {
  await withLibrary(async (library) => {
    const functions = [fn("a"), fn("b"), fn("c"), fn("d"), fn("e"), { ...fn("a"), file: "src/copy.ts" }];
    const describer = recording();

    const result = await describeFunctions(library, functions, describer, { batchSize: 2, model: "stand-in-model" });

    assert.deepEqual(result, { asked: 5, described: 5, failures: [] });
    assert.deepEqual(describer.batches.map((batch) => batch.map(({ code }) => code)), [["body of a", "body of b"], ["body of c", "body of d"], ["body of e"]]);
    for (const batch of describer.batches) {
      const ids = batch.map(({ id }) => id);
      assert.equal(new Set(ids).size, ids.length, "ids are unique within a batch");
      assert.ok(ids.every((id) => id.length <= 8), `ids are short: ${ids.join(", ")}`);
    }
    const written = await library.functionDescriptions(functions.map(({ hash }) => hash));
    assert.deepEqual(
      [...written.values()].map(({ description, model }) => [description, model]).sort(),
      ["a", "b", "c", "d", "e"].map((name) => [`does body of ${name}`, "stand-in-model"]),
    );
  });
});

test("11.2 · a second pass over unchanged code asks for none, and a changed function is described again alone", async () => {
  await withLibrary(async (library) => {
    const first = recording();
    await describeFunctions(library, [fn("a"), fn("b")], first);
    assert.equal(first.batches.length, 1);
    assert.equal((await library.functionDescriptions([fn("a").hash])).get(fn("a").hash)!.model, "claude-haiku-4-5", "the default model name is recorded");

    const second = recording();
    assert.deepEqual(await describeFunctions(library, [fn("a"), fn("b")], second), { asked: 0, described: 0, failures: [] });
    assert.deepEqual(second.batches, []);

    const third = recording();
    const changed = fn("b", "body of b, now different");
    assert.deepEqual(await describeFunctions(library, [fn("a"), changed], third), { asked: 1, described: 1, failures: [] });
    assert.deepEqual(third.batches.map((batch) => batch.map(({ code }) => code)), [["body of b, now different"]]);
    assert.equal((await library.functionDescriptions([changed.hash])).get(changed.hash)!.description, "does body of b, now different");
  });
});

test("11.2 · a hash another library already described is not asked for, and code longer than the cut is sent cut", async () => {
  await withLibrary(async (library) => {
    await library.recordFunctionDescriptions([{ hash: fn("a").hash, description: "kept", model: "earlier" }]);
    const long = fn("long", "x".repeat(5000));
    const describer = recording();

    const result = await describeFunctions(library, [fn("a"), long], describer);
    assert.deepEqual(result, { asked: 1, described: 1, failures: [] });
    assert.equal(describer.batches[0]!.length, 1);
    assert.equal(describer.batches[0]![0]!.code, "x".repeat(3000), "the default cut is 3000 characters");

    const shorter = recording();
    const other = fn("other", "y".repeat(100));
    await describeFunctions(library, [other], shorter, { maxChars: 10 });
    assert.equal(shorter.batches[0]![0]!.code, "y".repeat(10));
    assert.equal((await library.functionDescriptions([fn("a").hash])).get(fn("a").hash)!.description, "kept");
  });
});

test("11.2 · a batch whose describer throws adds its message to the failures and the pass goes on; a function with no answer stays undescribed", async () => {
  await withLibrary(async (library) => {
    const describer = recording((batch) => batch === 2);
    const functions = [fn("a"), fn("b"), fn("c"), fn("d"), fn("e")];

    const result = await describeFunctions(library, functions, describer, { batchSize: 2 });

    assert.equal(result.asked, 5);
    assert.equal(result.described, 3);
    assert.equal(result.failures.length, 1);
    assert.ok(result.failures[0]!.includes("the model refused batch 2"), result.failures[0]);
    const written = await library.functionDescriptions(functions.map(({ hash }) => hash));
    assert.deepEqual([...written.keys()].sort(), [fn("a").hash, fn("b").hash, fn("e").hash].sort());

    const partial: Describer = async (batch) => new Map(batch.slice(0, 1).map(({ id }) => [id, "only the first"]));
    const next = await describeFunctions(library, [fn("c"), fn("d")], partial);
    assert.deepEqual(next, { asked: 2, described: 1, failures: [] });
    assert.deepEqual([...(await library.functionDescriptions([fn("c").hash, fn("d").hash])).keys()], [fn("c").hash]);
  });
});
