import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";
import { z } from "zod";

import { useStoryKinds, type StoryRecordKind } from "../../index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName, withTestClient } from "../../testing/pg.js";
import { connect } from "../index.js";
import { SCHEMA_VERSIONS } from "./record-schemas.js";

const CODE = SCHEMA_VERSIONS.decision!;
const source = (name: string): string => path.resolve("/checkout/packages", name, "src/kind.ts");
const kindOf = (kind: string, declaredIn?: string): StoryRecordKind => ({
  kind,
  version: 7,
  schema: z.object({ title: z.string() }).strict(),
  ...(declaredIn === undefined ? {} : { declaredIn: pathToFileURL(declaredIn).href }),
});
const merged = { merged: true as const };
const unmerged = { merged: false as const, why: "a branch's own change" };
const seams = (notMerged: (file: string) => boolean) => ({ sharedLibrary: true, schemaMerged: (file: string) => (notMerged(file) ? unmerged : merged) });
const record = (id: string, type: string, version: number) => ({ id, type, version, fields: type === "decision" ? { title: "A decision", text: id } : { title: id } });

type Seams = Parameters<typeof connect>[1];

async function onSharedLibrary(t: TestContext) {
  const name = uniqueProjectName();
  const database = `storytree_${name}`;
  const opened: Awaited<ReturnType<typeof connect>>[] = [];
  t.after(async () => {
    try {
      await Promise.all(opened.map((storytree) => storytree.close()));
    } finally {
      await dropTestDatabases([database]);
    }
  });
  const open = async (given: Seams, through: typeof connect = connect) => {
    const storytree = await through({ url: testServerUrl() }, given);
    opened.push(storytree);
    return storytree.openProject(name);
  };
  await open({});
  const published = () => withTestClient(async (client) => JSON.parse((await client.query<{ value: string }>("SELECT value FROM library_meta WHERE key = 'record-versions'")).rows[0]?.value ?? "{}") as Record<string, number>, database);
  const publish = (versions: Record<string, number>) => withTestClient((client) => client.query("INSERT INTO library_meta (key, value) VALUES ('record-versions', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [JSON.stringify(versions)]), database);
  return { open, published, publish };
}

const refusedAbove = (id: string, version: number, standing: number) => (error: unknown) => {
  const message = String((error as Error).message);
  for (const part of [new RegExp(id), new RegExp(`\\b${version}\\b`), new RegExp(`\\b${standing}\\b`), /origin\/main/, /throwaway library/]) assert.match(message, part);
  return true;
};

test("1.64 · merged code on a shared library publishes a handed kind's version beside the core ones at the first write of any kind and never lowers it; a kind whose file is unmerged, or that names none, is not published and stops no other", async (t) => {
  t.after(useStoryKinds([kindOf("lantern", source("lantern")), kindOf("kettle", source("kettle")), kindOf("pebble")]));
  const { open, published, publish } = await onSharedLibrary(t);
  const kettleUnmerged = seams((file) => file === source("kettle"));

  const first = await open(kettleUnmerged);
  assert.deepEqual(await published(), {}, "nothing before a write");
  await first.transactions.save(record("seed", "decision", CODE));
  assert.deepEqual(await published(), { ...SCHEMA_VERSIONS, lantern: 7 });

  await publish({ ...SCHEMA_VERSIONS, lantern: 42 });
  await (await open(kettleUnmerged)).transactions.save(record("again", "decision", CODE));
  assert.equal((await published()).lantern, 42, "a published version is never lowered");
});

test("1.64 · in a build from source a write above a handed kind's published version is refused when its declaring file is unmerged or it names none, while merged kinds, core and handed, write and publish as before", async (t) => {
  t.after(useStoryKinds([kindOf("lantern", source("lantern")), kindOf("kettle", source("kettle")), kindOf("pebble")]));
  const { open, published, publish } = await onSharedLibrary(t);
  await publish({ ...SCHEMA_VERSIONS, decision: CODE - 1, lantern: 4, kettle: 4, pebble: 4 });

  const branch = await open(seams((file) => file === source("kettle")));
  await assert.rejects(branch.transactions.save(record("kettle-raised", "kettle", 7)), refusedAbove("kettle-raised", 7, 4));
  await assert.rejects(branch.transactions.save(record("pebble-raised", "pebble", 7)), refusedAbove("pebble-raised", 7, 4));
  assert.deepEqual([await branch.transactions.get("kettle-raised"), await branch.transactions.get("pebble-raised")], [null, null]);
  await branch.transactions.save(record("kettle-as-published", "kettle", 4));
  await branch.transactions.save(record("lantern-raised", "lantern", 7));
  await branch.transactions.save(record("core-raised", "decision", CODE));
  assert.deepEqual(await published(), { ...SCHEMA_VERSIONS, lantern: 7, kettle: 4, pebble: 4 });

  await publish({ ...SCHEMA_VERSIONS, decision: CODE - 1, lantern: 4 });
  const coreBranch = await open(seams((file) => file !== source("lantern")));
  await assert.rejects(coreBranch.transactions.save(record("core-refused", "decision", CODE)), refusedAbove("core-refused", CODE, CODE - 1));
  await coreBranch.transactions.save(record("lantern-still", "lantern", 7));
  assert.deepEqual(await published(), { ...SCHEMA_VERSIONS, decision: CODE - 1, lantern: 7 }, "a merged handed kind publishes though the core's files are not merged");
});

function bundled(t: TestContext, format: "cjs" | "esm") {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-bundled-versions-"));
  t.after(() => removeTemp(folder));
  const require = createRequire(import.meta.url);
  const { buildSync } = createRequire(require.resolve("tsx"))("esbuild");
  const bundle = path.join(folder, format === "cjs" ? "library.cjs" : "library.mjs");
  buildSync({
    stdin: { contents: 'export { connect } from "./storytree.js"; export { useStoryKinds } from "../../index.js"; export const here = () => import.meta.url;', resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts" },
    outfile: bundle, bundle: true, platform: "node", format, logLevel: "silent",
    ...(format === "esm" ? { banner: { js: 'import { createRequire as __storytreeRequire } from "node:module"; const require = __storytreeRequire(import.meta.url);' } } : {}),
    external: ["pg-native", "pg-cloudflare", "cloudflare:sockets", "@huggingface/transformers", "bufferutil", "utf-8-validate"],
  });
  return { folder, bundle };
}

type Bundle = { connect: typeof connect; useStoryKinds: typeof useStoryKinds; here: () => string };

test("1.64 · a bundled build, holding no source files of its own, publishes every handed kind's version beside the core ones and refuses none", async (t) => {
  const built = createRequire(import.meta.url)(bundled(t, "cjs").bundle) as Bundle;
  t.after(built.useStoryKinds([kindOf("lantern")]));
  const { open, published, publish } = await onSharedLibrary(t);
  await publish({ ...SCHEMA_VERSIONS, decision: CODE - 1, lantern: 4 });

  const project = await open(seams(() => true), built.connect);
  await project.transactions.save(record("core", "decision", CODE));
  await project.transactions.save(record("lantern", "lantern", 7));
  assert.deepEqual(await published(), { ...SCHEMA_VERSIONS, lantern: 7 });
});

test("1.64 · an ESM bundled build sitting untracked inside a git checkout writes and publishes every kind above the published version: core, handed declaring the bundle or another of its chunks, and handed naming no file", async (t) => {
  const { folder, bundle } = bundled(t, "esm");
  const chunk = path.join(folder, "chunk.mjs");
  writeFileSync(chunk, "export const here = () => import.meta.url;\n");
  execFileSync("git", ["init", "--quiet", folder]);
  const built = (await import(pathToFileURL(bundle).href)) as Bundle;
  const beside = (await import(pathToFileURL(chunk).href)) as Pick<Bundle, "here">;
  const declaring = (kind: string, here: () => string): StoryRecordKind => ({ ...kindOf(kind), get declaredIn() { return here(); } });
  t.after(built.useStoryKinds([declaring("lantern", built.here), declaring("kettle", beside.here), kindOf("pebble")]));
  const { open, published, publish } = await onSharedLibrary(t);
  await publish({ ...SCHEMA_VERSIONS, decision: CODE - 1, lantern: 4, kettle: 4, pebble: 4 });

  const project = await open({ sharedLibrary: true }, built.connect);
  await project.transactions.save(record("core", "decision", CODE));
  await project.transactions.save(record("lantern", "lantern", 7));
  await project.transactions.save(record("kettle", "kettle", 7));
  await project.transactions.save(record("pebble", "pebble", 7));
  assert.deepEqual(await published(), { ...SCHEMA_VERSIONS, lantern: 7, kettle: 7, pebble: 7 });
});
