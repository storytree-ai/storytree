import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { readNodeTwins } from "@storytree/map/twins";

import { readNodeFunctions } from "./functions.js";

const SORTS = "Sorts rows by their order";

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
  "packages/shop/src/c.ts": "export function twinA(p) {\n  run(alpha.beta.gamma.delta(zeta, eta.theta), iota);\n}\n",
  "packages/shop/src/d.ts": "export function twinB(p) {\n  run(alpha.beta.gamma.delta(zeta, eta.theta), kappa);\n}\n",
  "packages/shop/src/fills.ts": Array.from({ length: 12 }, (_, index) => `export function fill${index}(p) {\n  sink${index}(p.one${index}, p.two${index}, "x${index}");\n}\n`).join("\n"),
};

interface Held {
  hash: string;
  description: string;
  model: string;
}

function tableOnly(held: ReadonlyMap<string, Held>, embedded: string[] = []) {
  const refused = (method: string) => () => {
    throw new Error(`the library was asked to ${method}`);
  };
  return new Proxy(
    {
      async functionDescriptions(hashes: readonly string[]) {
        return new Map(hashes.flatMap((hash) => (held.has(hash) ? [[hash, held.get(hash)!] as const] : [])));
      },
      async embedTexts(texts: readonly string[]) {
        embedded.push(...texts);
        return texts.map(() => Float32Array.of(1, 0, 0));
      },
    },
    { get: (target, name) => (name in target ? target[name as keyof typeof target] : refused(String(name))) },
  );
}

async function inFixture(body: (folder: string) => Promise<void>): Promise<void> {
  const folder = await mkdtemp(path.join(tmpdir(), "twins-list-"));
  const previous = process.env.STORYTREE_DESCRIBER_COMMAND;
  process.env.STORYTREE_DESCRIBER_COMMAND = "/nonexistent/claude";
  try {
    for (const [name, text] of Object.entries(FILES)) {
      await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
      await writeFile(path.join(folder, name), text);
    }
    await body(folder);
  } finally {
    if (previous === undefined) delete process.env.STORYTREE_DESCRIBER_COMMAND;
    else process.env.STORYTREE_DESCRIBER_COMMAND = previous;
    await removeTemp(folder);
  }
}

const placed = (fn: { file: string; name: string }): string => `${fn.file.replaceAll("\\", "/")} ${fn.name}`;

test("11.11 · readNodeTwins returns the pairs the table holds, each with the pass that found it, and a steps pair with its shared step", async () => {
  await inFixture(async (folder) => {
    const nodeFolder = path.join(folder, "packages/shop");
    const hashes = new Map((await readNodeFunctions(nodeFolder, "shop")).map((entry) => [entry.name, entry.hash]));
    const held = new Map<string, Held>(["sortRowsA", "sortRowsB"].map((name) => [hashes.get(name)!, { hash: hashes.get(name)!, description: SORTS, model: "seed" }]));
    const pairs = await readNodeTwins(tableOnly(held), nodeFolder, "shop");
    const summary = pairs.map(({ a, b, pass, similarity, found }) => [placed(a), placed(b), pass, similarity, [...found]]);
    assert.deepEqual(summary, [
      ["src/a.ts sortRowsA", "src/b.ts sortRowsB", "description", 1, ["description", "structure"]],
      ["src/c.ts twinA", "src/d.ts twinB", "steps", undefined, []],
    ]);
    const stepped = pairs.find(({ pass }) => pass === "steps")!;
    assert.ok(stepped.step, "a steps pair carries its shared step");
    assert.ok(stepped.step.shared.includes("alpha"), stepped.step.shared.join(","));
    assert.equal(stepped.step.stepA.code.includes("alpha.beta.gamma.delta"), true);
  });
});

test("11.11 · readNodeTwins describes nothing: an undescribed function writes nothing to the table, asks no describer and embeds nothing", async () => {
  await inFixture(async (folder) => {
    const embedded: string[] = [];
    const pairs = await readNodeTwins(tableOnly(new Map(), embedded), path.join(folder, "packages/shop"), "shop");
    assert.deepEqual(embedded, []);
    assert.deepEqual(pairs.map(({ a, b, pass, found }) => [placed(a), placed(b), pass, [...found]]), [
      ["src/c.ts twinA", "src/d.ts twinB", "steps", []],
      ["src/a.ts sortRowsA", "src/b.ts sortRowsB", "description", ["structure"]],
    ]);
  });
});
