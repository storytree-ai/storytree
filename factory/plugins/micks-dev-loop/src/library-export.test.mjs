import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { reach } from "./reach.mjs";
import { removeTemp, storytree } from "./testing.mjs";
import { writeExport } from "./export-library.mjs";
import { foldStoryText } from "./fold-story-text.mjs";
import { exportLibrary } from "./library-export.mjs";

const { connect } = await reach(storytree, "@storytree/library");
const { dropTestDatabases } = await reach(storytree, "@storytree/local-postgres/testing");

test("5.2 the export's files replace the stories and decisions folders, so a story no longer in the library leaves no file behind", (t) => {
  const out = mkdtempSync(path.join(tmpdir(), "library-export-"));
  t.after(() => removeTemp(out));
  mkdirSync(path.join(out, "stories"));
  writeFileSync(path.join(out, "stories", "gone.md"), "an old story\n");
  writeExport(new Map([["stories/kettle.md", "# Story: the kettle\n"], ["decisions/adr-0999.md", "# ADR-0999\n"]]), out);
  assert.equal(readFileSync(path.join(out, "stories", "kettle.md"), "utf8"), "# Story: the kettle\n");
  assert.equal(readFileSync(path.join(out, "decisions", "adr-0999.md"), "utf8"), "# ADR-0999\n");
  assert.equal(existsSync(path.join(out, "stories", "gone.md")), false);
});

test("5.2 a story and its decisions print as files, the story's and each capability's prose in its place, and printing writes nothing to the library", async () => {
  await withLibrary(async (library) => {
    const { story, heating } = await kettle(library);
    await library.editStory(story.id, { text: STORY_TEXT });
    await library.editCapability(heating.id, { text: HEATING_TEXT });

    const { cursor } = await library.changesSince(0);
    const printed = await exportLibrary(library);
    assert.deepEqual((await library.changesSince(cursor)).changes, [], "the export writes nothing to the library");

    assert.deepEqual([...printed.keys()].sort(), ["decisions/adr-0998.md", "decisions/adr-0999.md", "stories/kettle.md"]);
    assert.equal(printed.get("stories/kettle.md"), KETTLE);
    assert.equal(
      printed.get("decisions/adr-0999.md"),
      "# The kettle is a story of its own\n\n- **Front cover of:** stories/kettle.md\n- **Full record:** ADR-0999 in storytree 0.2's decision log\n\nIt is, apart from the cup.\n",
    );
    assert.match(printed.get("decisions/adr-0998.md"), /^- \*\*Front cover of:\*\* none$/m, "a decision on no shelf says so");
  });
});

test("5.2 · a decision on several shelves prints every live one on its Front cover of line, in the stored order, wherever the retired story sits in the list", async () => {
  await withLibrary(async (library) => {
    const kettle = await library.addStory({ title: "The kettle", description: "The kettle boils water." });
    const teapot = await library.addStory({ title: "The teapot", description: "The teapot brews tea." });
    const pouring = await library.addCapability({ story: teapot.id, title: "2 · Pouring", description: "It pours." });
    const toaster = await library.addStory({ title: "The toaster", description: "The toaster browns bread." });
    const shelves = { first: [toaster.id, pouring.id, kettle.id], middle: [pouring.id, toaster.id, kettle.id], last: [pouring.id, kettle.id, toaster.id] };
    for (const [place, frontCoverOf] of Object.entries(shelves)) {
      await library.recordDecision({ title: `Retired shelf ${place}`, text: "Water stays hot.", status: "accepted", frontCoverOf });
    }
    await library.retire(toaster.id, "No toaster after all.");

    const printed = await exportLibrary(library);

    assert.deepEqual(
      Object.keys(shelves).map((place) => printed.get(`decisions/retired-shelf-${place}.md`)),
      Object.keys(shelves).map((place) => `# Retired shelf ${place}\n\n- **Front cover of:** stories/teapot.md, capability 2; stories/kettle.md\n\nWater stays hot.\n`),
    );
  });
});

test("5.10 pnpm library:export reads the library the setting names, the app's own or a Postgres address, and says which", { timeout: 180_000 }, async (t) => {
  const { start } = await reach(storytree, "@storytree/local-postgres");
  const base = mkdtempSync(path.join(tmpdir(), "library-export-setting-"));
  const own = path.join(base, "own"), named = path.join(base, "named");
  let server;
  t.after(async () => {
    await server?.stop();
    await removeTemp(base);
  });
  server = await start({ dataDir: path.join(own, "pgdata"), owner: "the storytree 0.3 desktop app" });
  const seeding = await connect({ url: server.url });
  try {
    const library = await seeding.openProject("storytree");
    try {
      await library.addStory({ title: "The kettle", description: "The kettle boils water." });
    } finally {
      await library.close();
    }
  } finally {
    await seeding.close();
  }
  const address = new URL(server.url);
  const password = decodeURIComponent(address.password);
  address.password = "";
  mkdirSync(named);
  writeFileSync(path.join(named, "settings.json"), JSON.stringify({ library: { location: "postgres", address: address.href } }));
  const tsx = pathToFileURL(createRequire(path.join(storytree, "package.json")).resolve("tsx")).href;

  for (const [home, env, said] of [
    [own, {}, `the app's library: ${path.join(own, "pgdata")}`],
    [named, { PGPASSWORD: password }, `the library at ${address.href}`],
  ]) {
    const root = path.join(base, `${path.basename(home)}-root`);
    mkdirSync(root);
    const { stdout } = await promisify(execFile)(process.execPath, ["--import", tsx, fileURLToPath(new URL("./export-library.mjs", import.meta.url))], {
      cwd: root, encoding: "utf8", timeout: 60_000, env: { ...process.env, STORYTREE_CHECKOUT: storytree, STORYTREE_HOME: home, ...env },
    });
    assert.ok(stdout.split(/\r?\n/).includes(said), stdout);
    assert.equal(readFileSync(path.join(root, "library-export", "stories", "kettle.md"), "utf8").split("\n")[0], "# Story: the kettle", stdout);
  }
});

test("5.11 the fold moves each story-text definition into the text of the story or capability behind its cover, in the order written, and retires it; one with no cover is listed and left, one behind a retired node's cover listed and retired; afterwards only a piece with no cover is left a definition", async (t) => {
  await withLibrary(async (library) => {
    const { story, heating, storyCover, book } = await kettle(library);
    const behind = (cover, text) => library.defineTerm({ term: `Story text: ${cover.fields.title}`, meaning: text, links: [cover.id] });
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    await behind(storyCover, "## Also out of this story\n\n- **A whistle** is left out.");
    await behind(book, "**Contracts** (each one a test):");
    await behind(storyCover, "**Approved** by the owner on 2026-01-01, as drawn.");
    await behind(book, "  - A second element waits for a bigger kettle.");
    await behind(book, "- **As built:** one element, switched by a relay.");
    await behind(book, "A paragraph about the element.");
    await behind(book, "- **Depends on:** nothing in this story. It heats\n  through the base.");
    t.mock.timers.reset();
    const loose = await library.defineTerm({ term: "Story text: stories/kettle.md ## Lost", meaning: "A piece behind no cover." });
    const relay = await library.defineTerm({ term: "Relay", meaning: "An electrical switch.", links: [book.id] });
    const whistling = await library.addCapability({ story: story.id, title: "3 · Whistling" });
    const whistlingBook = await library.recordDecision({ title: "3 · Whistling: founding book", text: "It whistles.", status: "accepted", frontCoverOf: whistling.id });
    const gone = await behind(whistlingBook, "- **As built:** a whistle in the spout.");
    await library.recordDecision({ title: "The kettle does not whistle", text: "No whistle after all.", status: "accepted", supersedes: [whistlingBook.id], justifications: { [whistlingBook.id]: "It replaces the whistle's founding book." } });
    await library.retire(whistling.id, "No whistle after all.");
    const teapot = await library.addStory({ title: "The teapot", description: "The teapot brews tea." });
    const teapotCover = await library.recordDecision({ title: "The teapot is a story of its own", text: "It brews.", status: "accepted", frontCoverOf: teapot.id });
    const goneStory = await behind(teapotCover, "**Approved** by the owner on 2026-02-02, as drawn.");
    await library.retire(teapot.id, "No teapot after all.");

    const folded = await foldStoryText(library);

    assert.equal((await library.get(story.id)).fields.text, STORY_TEXT, "the opening first, then the closing section");
    assert.equal((await library.get(heating.id)).fields.text, HEATING_TEXT, "the depends line first and the contracts header last, the rest in the order written");
    assert.deepEqual(folded.uncovered, [loose.id], "a piece behind no cover is listed, not dropped");
    assert.deepEqual(folded.orphaned, [gone.id, goneStory.id], "a piece behind a retired capability's cover, and one behind a retired story's, is listed");
    assert.equal(folded.retired, 9, "and retired with the rest");
    assert.deepEqual((await library.definitions()).map((definition) => definition.id).sort(), [loose.id, relay.id].sort(), "only the uncovered piece and the glossary term are left");
    assert.equal((await exportLibrary(library)).get("stories/kettle.md"), KETTLE, "the story prints as it did from its definitions");
    assert.deepEqual((await foldStoryText(library)).retired, 0, "a second run finds nothing to fold");
  });
});

async function kettle(library) {
  const story = await library.addStory({ title: "The kettle", description: "The kettle boils water." });
  const heating = await library.addCapability({ story: story.id, title: "1 · Heating", description: "It heats the water." });
  const switching = await library.addCapability({ story: story.id, title: "2 · Switching off", description: "It switches off.", dependsOn: [heating.id] });
  await library.addContract({ capability: heating.id, title: "1.1 · Water reaches 100 degrees" });
  await library.addContract({ capability: switching.id, title: "2.1 · At the boil it switches off" });
  const storyCover = await library.recordDecision({
    title: "The kettle is a story of its own",
    text: "It is, apart from the cup.\n\nFull record: ADR-0999 in storytree 0.2's decision log.",
    status: "accepted",
    frontCoverOf: story.id,
  });
  const book = await library.recordDecision({
    title: "1 · Heating: founding book (H1)",
    text: "it heats with one element.\n\nFounding book of stories/kettle.md, capability 1.",
    status: "accepted",
    frontCoverOf: heating.id,
  });
  await library.recordDecision({ title: "The whole project is PolyForm", text: "It is.\n\nFull record: ADR-0998 in storytree 0.2's decision log.", status: "accepted" });
  return { story, heating, storyCover, book };
}

const STORY_TEXT = "**Approved** by the owner on 2026-01-01, as drawn.\n\n## Also out of this story\n\n- **A whistle** is left out.";

const HEATING_TEXT = [
  "- **Depends on:** nothing in this story. It heats",
  "  through the base.",
  "  - A second element waits for a bigger kettle.",
  "- **As built:** one element, switched by a relay.",
  "",
  "A paragraph about the element.",
  "",
  "**Contracts** (each one a test):",
].join("\n");

const KETTLE = [
  "# Story: the kettle",
  "",
  "**What it is.** The kettle boils water.",
  "",
  "**Approved** by the owner on 2026-01-01, as drawn.",
  "",
  "---",
  "",
  "## 1 · Heating",
  "",
  "It heats the water.",
  "",
  "- **Depends on:** nothing in this story. It heats",
  "  through the base.",
  "- **Its shelf,** founding book first:",
  "  - **Founding book (H1):** it heats with one element.",
  "  - A second element waits for a bigger kettle.",
  "- **As built:** one element, switched by a relay.",
  "",
  "A paragraph about the element.",
  "",
  "**Contracts** (each one a test):",
  "1. Water reaches 100 degrees",
  "",
  "## 2 · Switching off",
  "",
  "It switches off.",
  "",
  "- **Depends on:** 1.",
  "",
  "**Contracts:**",
  "1. At the boil it switches off",
  "",
  "---",
  "",
  "## Also out of this story",
  "",
  "- **A whistle** is left out.",
  "",
].join("\n");

async function withLibrary(body) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through the factory's `pnpm test`, which starts a local Postgres");
  const name = `t-${randomBytes(4).toString("hex")}`;
  const storytree = await connect({ url });
  try {
    const lib = await storytree.openProject(name);
    try {
      await body(lib);
    } finally {
      await lib.close();
    }
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${name}`]);
  }
}
