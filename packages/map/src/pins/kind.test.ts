// Capability 9 · Agents' pins
import assert from "node:assert/strict";
import { test } from "node:test";

import { connect, useStoryKinds, type Library } from "@storytree/library";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "@storytree/library/testing/pg";

import { PIN_ICONS, PIN_LABEL_LIMIT, pinKinds } from "./kind.js";

useStoryKinds(pinKinds);

async function withProject(body: (library: Library) => Promise<void>): Promise<void> {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    await body(await storytree.openProject(name));
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
}

function untyped(value: unknown): never {
  return value as never;
}

test("9.7 · Code map's pin record kind keeps an agent's pin as a pin record, its anchor on a capability, part, exported name or store, a preset icon, a label of 40 characters or fewer, its evidence, a commit and when; fields that do not fit are refused with nothing written", async () => {
  assert.deepEqual(pinKinds.map(({ kind, version }) => [kind, version]), [["pin", 1]]);
  assert.deepEqual(PIN_ICONS, ["cache", "queue", "store", "api", "auth", "config", "job", "events", "search", "logging", "flag"]);
  assert.equal(PIN_LABEL_LIMIT, 40);
  await withProject(async (lib) => {
    const part = { anchor: { capability: "capability_000000000001", part: "packages/web/src/cache", name: "memo" }, icon: "cache", label: "In-memory cache", evidence: "packages/web/src/cache/index.ts:12 keeps answers in a Map", commit: "0123abc", at: "2026-11-15T09:00:00.000Z" } as const;
    const onPart = await lib.createStoryRecord("pin", part, { actor: "session:lane" });
    assert.match(onPart.id, /^pin_[0-9a-f]{12}$/);
    assert.equal(onPart.type, "pin");
    assert.deepEqual((await lib.get(onPart.id))?.fields, part);
    assert.equal((await lib.history({ id: onPart.id })).at(-1)!.actor, "session:lane");

    const store = { anchor: { store: "postgres://db/app", table: "users" }, icon: "store", label: "Accounts", evidence: "compose.yaml names it", commit: "0123abcd0123abcd0123abcd0123abcd0123abcd", at: "2026-11-15T09:05:00.000Z" } as const;
    const onStore = await lib.createStoryRecord("pin", store);
    assert.deepEqual((await lib.get(onStore.id))?.fields, store);
    const longest = await lib.createStoryRecord("pin", { ...part, label: "x".repeat(40) });
    assert.equal(((await lib.get(longest.id))?.fields as { label: string }).label.length, 40, "forty characters fit");

    const before = (await lib.list("pin")).map(({ id }) => id).sort();
    assert.equal(before.length, 3);
    const { at: _at, ...withoutWhen } = part;
    for (const misfit of [
      { ...part, icon: "rocket" },
      { ...part, label: "A label far longer than forty characters in all" },
      { ...part, label: "x".repeat(41) },
      { ...part, label: "" },
      { ...part, commit: "main" },
      { ...part, commit: "0123ab" },
      { ...part, anchor: { capability: "capability_000000000001", store: "postgres://db/app" } },
      { ...part, anchor: { part: "packages/web/src/cache" } },
      { ...part, evidence: "" },
      { ...part, extra: "field" },
      withoutWhen,
    ]) await assert.rejects(lib.createStoryRecord("pin", untyped(misfit)), (error: Error) => error.name === "SchemaError", JSON.stringify(misfit));
    assert.deepEqual((await lib.list("pin")).map(({ id }) => id).sort(), before, "a refused pin writes nothing");
  });
});
