import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { connect, type Storytree } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { openActivityLog, thisMachine } from "@storytree/session-management";
import { removeTemp } from "@storytree/test-waits";

import * as liveKit from "./live.js";

async function liveLibrary(t: TestContext): Promise<{ storytree: Storytree; project: string; folder: string }> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined || url === "") throw new Error("STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`, which starts a local Postgres.");
  const project = `t-${randomBytes(4).toString("hex")}`;
  const storytree = await connect({ url });
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-layouts-"));
  t.after(async () => {
    await storytree.close();
    await dropTestDatabases([`storytree_${project}`]);
    await removeTemp(folder);
  });
  await storytree.openProject(project);
  return { storytree, project, folder };
}

const territory = (story: string) => `storytree.territories.${story}`;
const road = (story: string) => `storytree.roads.${story}`;

test("14.26 · a live library's answers carry the layouts file of the project they open, as its entries; a missing or unreadable file gives none", async t => {
  const { storytree, project, folder } = await liveLibrary(t);
  const file = path.join(folder, "layouts", `${project}.json`);
  const kept = { [territory("story_a")]: "last-a", [road("story_a")]: "roads-a" };
  const open = async (layoutsFile: string) => {
    const live = await liveKit.liveAnswers({ storytree, project, layoutsFile });
    t.after(() => live.close());
    return live.layouts;
  };

  assert.deepEqual(await open(file), {}, "a file that is not there opens with none");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(kept));
  assert.deepEqual(await open(file), kept, "a file the last captures wrote opens the page with its entries");
  writeFileSync(file, '{"storytree.territories.story_a": "half');
  assert.deepEqual(await open(file), {}, "a file that does not parse opens with none");
});

test("14.26 · a live library's layouts file defaults to captures/layouts/<project>.json under the storytree home, for the project the answers open", async t => {
  const { storytree, project, folder } = await liveLibrary(t);
  const earlier = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = folder;
  t.after(() => { if (earlier === undefined) delete process.env.STORYTREE_HOME; else process.env.STORYTREE_HOME = earlier; });
  const fileOf = (name: string) => path.join(folder, "captures", "layouts", `${name}.json`);
  assert.equal(liveKit.liveLayoutsFile(project), fileOf(project), "one file per project, under the home's captures folder");

  const kept = { [territory("story_a")]: "last-a" };
  mkdirSync(path.dirname(fileOf(project)), { recursive: true });
  writeFileSync(fileOf(project), JSON.stringify(kept));
  const named = await liveKit.liveAnswers({ storytree, project });
  t.after(() => named.close());
  assert.deepEqual(named.layouts, kept, "a capture naming the project opens with that project's file");

  const projects = await storytree.listProjects();
  writeFileSync(fileOf(projects[0]!), JSON.stringify({ [road("story_first")]: "roads-first" }));
  const unnamed = await liveKit.liveAnswers({ storytree });
  t.after(() => unnamed.close());
  assert.deepEqual(unnamed.layouts, { [road("story_first")]: "roads-first" }, "a capture naming none opens with the file of the library's first project, the one it opens on");
});

test("14.26 · keeping a page's storage writes only its territory and road entries over what the file holds, whole, creating its folder", async t => {
  const { storytree, project, folder } = await liveLibrary(t);
  const file = path.join(folder, "not", "yet", `${project}.json`);
  const live = await liveKit.liveAnswers({ storytree, project, layoutsFile: file });
  t.after(() => live.close());

  await live.keep({
    [territory("story_a")]: "settled-a",
    [road("story_a")]: "roads-a",
    "storytree:setup:guide-seen:v1": "yes",
    "storytree.territories": "no-dot",
    "storytree.roadsmap": "not-a-road",
    "other.storytree.roads.story_x": "elsewhere",
  });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { [territory("story_a")]: "settled-a", [road("story_a")]: "roads-a" },
    "the first keep creates the folder and the file, holding only territory and road entries");

  writeFileSync(file, JSON.stringify({ [territory("story_a")]: "old-a", [territory("story_z")]: "z", [road("story_z")]: "roads-z", [territory("story_gone")]: "gone" }));
  await live.keep({ [territory("story_a")]: "new-a", [road("story_b")]: "roads-b", "unrelated": "y" });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
    [territory("story_a")]: "new-a",
    [territory("story_z")]: "z",
    [road("story_z")]: "roads-z",
    [territory("story_gone")]: "gone",
    [road("story_b")]: "roads-b",
  }, "what the file holds when keeping, whoever wrote it, stays unless the page has the entry again, which replaces it");

  writeFileSync(file, "{ not json");
  await live.keep({ [road("story_c")]: "roads-c" });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { [road("story_c")]: "roads-c" }, "a file that does not parse is written over with the page's entries");
  assert.deepEqual(readdirSync(path.dirname(file)), [`${project}.json`], "no scratch file is left beside it");
});

test("14.26 · keeping writes the file whole through a scratch file renamed over it, so a reader beside it never sees half a file", async t => {
  const { storytree, project, folder } = await liveLibrary(t);
  const file = path.join(folder, `${project}.json`);
  const twin = path.join(folder, "reader-holds-the-old-file.json");
  writeFileSync(file, JSON.stringify({ [territory("story_a")]: "old-a" }));
  linkSync(file, twin);
  const live = await liveKit.liveAnswers({ storytree, project, layoutsFile: file });
  t.after(() => live.close());

  await live.keep({ [territory("story_a")]: "new-a" });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { [territory("story_a")]: "new-a" }, "the file holds the new entries");
  assert.deepEqual(JSON.parse(readFileSync(twin, "utf8")), { [territory("story_a")]: "old-a" },
    "the file the reader opened earlier is untouched: the new one replaced it by rename rather than being written in place");
  assert.ok(existsSync(file));
});

test("14.12 · a live library's answers read a project's code survey from the checkout this computer's activity log records for it, over the project's plan, and answer none for a project with no checkout here", async t => {
  const { storytree, project, folder } = await liveLibrary(t);
  const library = await storytree.openProject(project);
  const story = await library.addStory({ title: "Shop" });
  await library.addCapability({ title: "3 · Claims", story: story.id });
  const src = path.join(folder, "packages", "shop", "src");
  mkdirSync(src, { recursive: true });
  writeFileSync(path.join(src, "claim.ts"), "export const claim = 1;\n");
  const live = await liveKit.liveAnswers({ storytree, project, layoutsFile: path.join(folder, "layouts.json") });
  t.after(() => live.close());
  const survey = live.answers.codeSurvey;
  assert.equal(typeof survey, "function", "the live answers carry a code survey read, not the stand-in's empty one");

  assert.deepEqual(await survey!(project), {}, "a project whose activity log records no checkout here is answered with no code");

  const log = await openActivityLog(storytree);
  t.after(() => log.close());
  await log.append(project, { session: "lane", harness: "claude-code", source: "hook", machine: thisMachine() ?? "unknown", folder, kind: "command-run", command: "ls" });
  const answered = await survey!(project);
  assert.deepEqual(answered[story.id]?.files, [{ path: "src/claim.ts", lines: 1 }], "the checkout's files are read onto the project's story");
});
