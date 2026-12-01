// Capability 3 · Run-time composition
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { connect, useStoryKinds, type FieldsOf, type RecordType, type StoryRecordKind } from "@storytree/library";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "@storytree/library/testing/pg";
import { removeTemp } from "@storytree/test-waits";

import type { Composition } from "./index.js";

const LOADER = JSON.stringify(new URL("./index.ts", import.meta.url).href);

function zodFolder(): string {
  let dir = path.dirname(createRequire(fileURLToPath(import.meta.resolve("@storytree/library"))).resolve("zod"));
  while ((JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { name?: string }).name !== "zod") dir = path.dirname(dir);
  return dir;
}

function storyKindsHost(t: TestContext): string {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-story-kinds-"));
  t.after(() => removeTemp(root));
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "host", type: "module", dependencies: { "@s/ledger": "*" }, imports: { "#parts/storyKinds": "./src/parts/story-kinds.js" } }));
  mkdirSync(path.join(root, "node_modules", "@s", "ledger"), { recursive: true });
  symlinkSync(zodFolder(), path.join(root, "node_modules", "zod"), "junction");
  const story = path.join(root, "node_modules", "@s", "ledger");
  writeFileSync(path.join(story, "package.json"), JSON.stringify({ name: "@s/ledger", type: "module", exports: { "./kinds": "./kinds.js" }, storytree: { storyKinds: [{ from: "./kinds", export: "ledgerKinds" }] } }));
  writeFileSync(path.join(story, "kinds.js"), `import { z } from "zod";\nexport const ledgerKinds = [{ kind: "ledger", version: 1, schema: z.object({ entry: z.string().min(1), settled: z.boolean() }).strict() }];\n`);
  mkdirSync(path.join(root, "src", "parts"), { recursive: true });
  writeFileSync(path.join(root, "src", "parts", "story-kinds.js"), `import { composeParts } from ${LOADER};\nexport default await composeParts(import.meta.url, "storyKinds");\n`);
  writeFileSync(path.join(root, "src", "entry.js"), `import storyKinds from "#parts/storyKinds";\nexport default storyKinds;\n`);
  return root;
}

test("3.2 · a host's #parts/storyKinds gives the record kinds its story dependency's manifest names under storyKinds, and handed to the library with useStoryKinds, a project the host opens writes, reads and lists them under their own names", async (t) => {
  const root = storyKindsHost(t);
  const { default: composed } = await import(pathToFileURL(path.join(root, "src", "entry.js")).href) as { default: Composition<StoryRecordKind> };
  assert.deepEqual([composed.parts.map((kind) => [kind.kind, kind.version]), composed.owners], [[["ledger", 1]], ["ledger"]]);

  useStoryKinds(composed.parts);
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(name);
    const ledger = "ledger" as RecordType;
    const written = await library.createStoryRecord(ledger, { entry: "paid the printer", settled: true } as FieldsOf<RecordType>);
    assert.match(written.id, /^ledger_[0-9a-f]{12}$/);
    const read = await library.get(written.id);
    assert.deepEqual([read?.type, read?.fields, read?.dormant], ["ledger", { entry: "paid the printer", settled: true }, undefined]);
    assert.deepEqual((await library.list(ledger)).map((each) => each.id), [written.id]);
    await assert.rejects(library.createStoryRecord(ledger, { entry: "", settled: true } as FieldsOf<RecordType>), { name: "SchemaError" });
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});
