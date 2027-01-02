import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";

import { connect } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { removeTemp } from "@storytree/test-waits";

import { freshSeed, seedHolding } from "./fresh-seed.js";
import type { CaptureSeed } from "./runner.js";

test("14.15 · a capture naming islands the shared code-rows seed lacks builds a fresh seed and survey from the library into a scratch folder, never over the committed seed", async t => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined || url === "") throw new Error("STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`, which starts a local Postgres.");
  const project = `t-${randomBytes(4).toString("hex")}`;
  const storytree = await connect({ url });
  const checkout = mkdtempSync(path.join(tmpdir(), "storytree-fresh-seed-checkout-"));
  const made: string[] = [];
  t.after(async () => {
    await storytree.close();
    await dropTestDatabases([`storytree_${project}`]);
    for (const folder of [checkout, ...made]) await removeTemp(folder);
  });
  mkdirSync(path.join(checkout, "packages/code-map/src"), { recursive: true });
  writeFileSync(path.join(checkout, "packages/code-map/src/rows.ts"), "export const rows = 1;\n");
  const library = await storytree.openProject(project);
  const library0 = await library.addStory({ title: "The library" });
  const codeMap = await library.addStory({ title: "Code map" });
  await library.editStory(library0.id, { title: "The library, renamed" });
  await library.editStory(library0.id, { title: "The library" });
  const committed = { seed: { projects: [project], tree: { stories: [{ id: library0.id, title: "The library" }] } } as unknown as CaptureSeed, survey: {} };
  let built = 0;
  const fresh = async () => {
    built++;
    const pair = await freshSeed({ storytree, project, checkout });
    made.push(pair.folder);
    return pair;
  };

  const held = await seedHolding(["the library"], { committed: () => committed, fresh });
  assert.equal(held.seed, committed.seed, "islands the committed seed holds are captured from it");
  assert.equal((await seedHolding([library0.id], { committed: () => committed, fresh })).seed, committed.seed, "named by story id too");
  assert.equal(built, 0, "and nothing is read from the library");

  const newer = await seedHolding(["Code map"], { committed: () => committed, fresh });
  assert.equal(built, 1, "an island the committed seed lacks builds a fresh seed");
  assert.deepEqual(newer.seed.tree.stories.map(story => story.title).toSorted(), ["Code map", "The library"], "from the library's own stories");
  assert.deepEqual(newer.seed.projects, [project]);
  const folder = made[0]!;
  assert.ok(folder.startsWith(tmpdir()) && !folder.startsWith(checkout), "written to a scratch folder, not into the checkout");
  assert.deepEqual(JSON.parse(gunzipSync(readFileSync(path.join(folder, "seed.json.gz"))).toString("utf8")).tree.stories.length, 2, "the seed is kept there as the committed one is");
  assert.deepEqual(newer.survey?.[codeMap.id]?.files.map(file => file.path), ["src/rows.ts"], "with a code survey read from this checkout");
  assert.deepEqual(JSON.parse(readFileSync(path.join(folder, "survey.json"), "utf8")), newer.survey, "kept beside it");
  assert.deepEqual(newer.seed.changes.changes.filter(change => change.recordId === library0.id).map(change => [change.action, change.record.fields.title]),
    [["created", "The library"], ["updated", "The library"]], "each record's creation and only its latest later change, as the committed seed is folded");

  await assert.rejects(seedHolding(["Nowhere"], { committed: () => committed, fresh }), /no story titled or named Nowhere.*Code map/,
    "an island the library lacks too fails, naming the stories it has");
});

test("14.15 · a fresh seed's survey reads the checkout it is built from, its branch's own files and uncommitted changes included, never origin/main", async t => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined || url === "") throw new Error("STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`, which starts a local Postgres.");
  const project = `t-${randomBytes(4).toString("hex")}`;
  const storytree = await connect({ url });
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-fresh-seed-branch-"));
  const made: string[] = [];
  t.after(async () => {
    await storytree.close();
    await dropTestDatabases([`storytree_${project}`]);
    for (const one of [folder, ...made]) await removeTemp(one);
  });
  const checkout = path.join(folder, "checkout");
  const origin = path.join(folder, "origin.git");
  const source = path.join(checkout, "packages/code-map/src");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe", windowsHide: true });
  const commit = () => {
    git(checkout, "add", ".");
    git(checkout, "-c", "user.name=Capture test", "-c", "user.email=capture@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  };
  mkdirSync(source, { recursive: true });
  writeFileSync(path.join(source, "rows.ts"), "export const rows = 1;\n");
  git(checkout, "init", "-b", "main");
  commit();
  git(folder, "init", "--bare", origin);
  git(checkout, "remote", "add", "origin", origin);
  git(checkout, "push", "origin", "main");
  git(checkout, "checkout", "-b", "branch");
  writeFileSync(path.join(source, "added.ts"), "export const added = 1;\n");
  commit();
  writeFileSync(path.join(source, "rows.ts"), "export const rows = 1;\nexport const edited = 2;\n");
  writeFileSync(path.join(source, "untracked.ts"), "export const untracked = 1;\n");
  const library = await storytree.openProject(project);
  const codeMap = await library.addStory({ title: "Code map" });

  const pair = await freshSeed({ storytree, project, checkout });
  made.push(pair.folder);

  assert.deepEqual(pair.survey?.[codeMap.id]?.files.map(file => [file.path, file.lines]),
    [["src/added.ts", 1], ["src/rows.ts", 2], ["src/untracked.ts", 1]]);
  assert.deepEqual(JSON.parse(readFileSync(path.join(pair.folder, "survey.json"), "utf8")), pair.survey);
});

test("14.30 · a fresh seed built with a scrub holds no text the scrub changes, in what it returns or in the seed.json.gz it writes, and still holds the stories", async t => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined || url === "") throw new Error("STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`, which starts a local Postgres.");
  const project = `t-${randomBytes(4).toString("hex")}`;
  const storytree = await connect({ url });
  const checkout = mkdtempSync(path.join(tmpdir(), "storytree-fresh-seed-checkout-"));
  const made: string[] = [];
  t.after(async () => {
    await storytree.close();
    await dropTestDatabases([`storytree_${project}`]);
    for (const folder of [checkout, ...made]) await removeTemp(folder);
  });
  const library = await storytree.openProject(project);
  const story = await library.addStory({ title: "Zebrafish tracker", description: "Written by Zebrafish for the Zebrafish team." });
  await library.editStory(story.id, { description: "Later, Zebrafish again." });
  const scrub = (text: string) => text.replaceAll("Zebrafish", "<name>");

  const plain = await freshSeed({ storytree, project, checkout });
  made.push(plain.folder);
  assert.ok(JSON.stringify(plain.seed).includes("Zebrafish"), "without a scrub the planted word is in the seed");

  const pair = await freshSeed({ storytree, project, checkout, scrub });
  made.push(pair.folder);
  const written = gunzipSync(readFileSync(path.join(pair.folder, "seed.json.gz"))).toString("utf8");
  for (const [where, text] of [["the returned seed", JSON.stringify(pair.seed)], ["the written seed", written]] as const) {
    assert.ok(!text.includes("Zebrafish"), `${where} still holds the planted word`);
    assert.ok(text.includes("<name> tracker"), `${where} holds the story with the scrub's replacement in its title`);
  }
  assert.deepEqual(pair.seed.tree.stories.map(one => [one.id, one.title, one.description]), [[story.id, "<name> tracker", "Later, <name> again."]]);
  assert.deepEqual(JSON.parse(written), JSON.parse(JSON.stringify(pair.seed)), "the file holds exactly what is returned");
});
