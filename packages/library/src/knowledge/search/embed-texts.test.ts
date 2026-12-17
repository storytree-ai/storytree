import assert from "node:assert/strict";
import { test } from "node:test";

import { connect } from "../../project/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import type { Embedder } from "../index.js";

function counting(): Embedder & { embedded: string[] } {
  const embedded: string[] = [];
  return {
    model: "counting",
    embedded,
    async embed(texts) {
      embedded.push(...texts);
      return texts.map((text) => Float32Array.of(text.length, text.charCodeAt(0), 1));
    },
  };
}

test("14.23 · embedTexts returns one vector per text in order, and a text embedded once is not embedded again, by this library or another on the same project", async () => {
  const name = uniqueProjectName();
  const mine = counting();
  const theirs = counting();
  const first = await connect({ url: testServerUrl() }, { embedder: async () => mine });
  const second = await connect({ url: testServerUrl() }, { embedder: async () => theirs });
  try {
    const here = (await first.openProject(name)).knowledge;
    const there = (await second.openProject(name)).knowledge;

    const vectors = await here.embedTexts(["alpha", "be"]);
    assert.deepEqual(vectors.map((vector) => [...vector]), [[5, 97, 1], [2, 98, 1]]);
    assert.deepEqual([...mine.embedded].sort(), ["alpha", "be"]);

    const again = await here.embedTexts(["be", "gamma", "alpha"]);
    assert.deepEqual(again.map((vector) => [...vector]), [[2, 98, 1], [5, 103, 1], [5, 97, 1]]);
    assert.deepEqual([...mine.embedded].sort(), ["alpha", "be", "gamma"], "only the text not kept was embedded");

    const other = await there.embedTexts(["alpha", "gamma", "delta"]);
    assert.deepEqual(other.map((vector) => [...vector]), [[5, 97, 1], [5, 103, 1], [5, 100, 1]]);
    assert.deepEqual([...theirs.embedded].sort(), ["delta"], "the other library embedded only the text the project did not hold");
  } finally {
    await first.close();
    await second.close();
    await dropTestDatabases([`storytree_${name}`]);
  }
});
