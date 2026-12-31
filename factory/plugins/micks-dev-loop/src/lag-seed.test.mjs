import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { reach } from "./reach.mjs";
import { storytree as checkout } from "./testing.mjs";
import { contractHealth } from "@storytree/contract-health";
import { workRecords } from "@storytree/work-records";

const { chooseIsland, NAMED_STORY } = await reach(checkout, "@storytree/map-renderer/actions");
const { connect } = await reach(checkout, "@storytree/library");
const { openActivityLog } = await reach(checkout, "@storytree/session-management");
const { forestScene } = await reach(checkout, "@storytree/forest", ["@storytree/map-renderer"]);

import { SIZES, seedLagProject } from "./lag-seed.mjs";
import { ALL_READS, measureReads } from "./read-latency.mjs";

async function contents(storytree, url, project) {
  const library = await storytree.openProject(project);
  const tree = await library.projectTree();
  const arcs = await workRecords(library).arcViews();
  const log = await openActivityLog(url);
  try {
    const { lines } = await log.since(project, 0);
    return {
      stories: tree.stories.map((story) => story.title),
      capabilities: tree.stories.map((story) => story.capabilities.length),
      contracts: tree.stories.flatMap((story) => story.capabilities).reduce((sum, capability) => sum + capability.contracts.length, 0),
      arcs: arcs.length,
      increments: arcs.reduce((sum, arc) => sum + arc.increments.length, 0),
      questions: arcs.reduce((sum, arc) => sum + arc.questions.length, 0),
      lines: lines.length,
      sessions: new Set(lines.map((line) => line.session)).size,
    };
  } finally {
    await log.close();
  }
}

test("8.5 two seedings of the standard size hold the same library and its reads make the same queries", async () => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`");
  const projects = [`t-${randomBytes(4).toString("hex")}`, `t-${randomBytes(4).toString("hex")}`];
  const storytree = await connect({ url });
  try {
    const seen = [];
    for (const project of projects) {
      await seedLagProject(storytree, url, project, "standard");
      seen.push({ contents: await contents(storytree, url, project), queries: await measureReads({ storytree, project, delayMs: 0, rounds: 1, reads: ALL_READS }) });
    }
    assert.deepEqual(seen[0].contents, {
      stories: [NAMED_STORY, "Story 2", "Story 3", "Story 4", "Story 5"], capabilities: [3, 4, 5, 1, 2], contracts: 30,
      arcs: 25, increments: 200, questions: 25, lines: 40, sessions: 4,
    });
    assert.deepEqual(seen[1].contents, seen[0].contents);
    assert.deepEqual(seen[1].queries.map(({ read, queries }) => ({ read, queries })), seen[0].queries.map(({ read, queries }) => ({ read, queries })));
    assert.ok(seen[0].queries.every(({ queries }) => queries > 0), "every read asks the library");
    const islands = (await (await storytree.openProject(projects[0])).projectTree()).stories.map((story) => ({ story: story.id, title: story.title, capabilities: story.capabilities.length }));
    assert.equal(new Set([chooseIsland("fewest", islands), chooseIsland("most", islands), chooseIsland({ story: NAMED_STORY }, islands)]).size, 3);
    const tree = await contractHealth(await storytree.openProject(projects[0])).projectTree();
    const scene = forestScene(tree, [], { part: () => "planned" });
    assert.deepEqual(scene.islands[0].land?.territories.map((territory) => territory.capability), tree.stories[0].capabilities.map((capability) => capability.id));
    const named = tree.stories[0].capabilities.slice(0, 2).map((capability) => capability.id);
    const increments = (await workRecords((await storytree.openProject(projects[0]))).arcViews()).flatMap((arc) => arc.increments);
    assert.ok(increments.every((increment) => JSON.stringify(increment.fields.capabilities) === JSON.stringify(named)), "each increment names the named story's first two parts");
  } finally {
    for (const project of projects) await storytree.dropProject(project).catch(() => {});
    await storytree.close();
  }
});

test("8.5 the large seed is ten times the standard one's breadth at the same depth", () => {
  const { standard, large } = SIZES;
  for (const part of ["arcs", "stories", "sessions", "logLines"]) assert.equal(large[part], standard[part] * 10, part);
  for (const part of ["incrementsPerArc", "capabilitiesPerStory", "contractsPerCapability"]) assert.equal(large[part], standard[part], part);
});
