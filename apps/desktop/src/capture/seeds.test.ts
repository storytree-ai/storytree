import assert from "node:assert/strict";
import { test } from "node:test";

import { captureSeed, seedFile } from "./index.js";

test("14.2 · a capture names a seed story's file by the package the seed's own title gives, so a later rename of the live package cannot desync it", () => {
  const frozen = { tree: { stories: [{ id: "story_link", title: "The agent link" }] } };
  const renamed = { tree: { stories: [{ id: "story_link", title: "The agent bridge" }] } };
  for (const [seed, pkg] of [[frozen, "agent-link"], [renamed, "agent-bridge"]] as const) {
    const title = seed.tree.stories[0]!.title;
    assert.equal(seedFile(seed, "story_link", "src/claims/merges.ts"), `packages/${pkg}/src/claims/merges.ts`);
    assert.equal(seedFile(seed, title, "src/claims/merges.ts"), `packages/${pkg}/src/claims/merges.ts`);
  }
  assert.throws(() => seedFile(frozen, "The forest", "src/a.ts"), /no story The forest.*The agent link/);
  const { seed } = captureSeed("code-rows");
  assert.equal(seedFile(seed, "The command line", "src/args.ts"), "packages/cli/src/args.ts");
  assert.ok(captureSeed("forest").seed.tree.stories.some(story => story.title === "The forest"));
});

test("14.28 · captureSeed with islands the seed holds (by title in any case, or id) returns the seed, and with any it lacks throws naming each missing one and the freshSeed / seedHolding route", () => {
  const { seed } = captureSeed("code-rows");
  const id = seed.tree.stories[0]!.id;
  assert.equal(captureSeed("code-rows", { islands: ["Code map", "session MANAGEMENT", id] }).seed.tree.stories.length, seed.tree.stories.length);
  assert.throws(
    () => captureSeed("code-rows", { islands: ["Code map", "Imaginary island", "story_000000000000"] }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Imaginary island/);
      assert.match(error.message, /story_000000000000/);
      assert.doesNotMatch(error.message, /Code map/);
      assert.match(error.message, /freshSeed/);
      assert.match(error.message, /seedHolding/);
      return true;
    },
  );
});

test("14.29 · the committed code-rows seed holds the Code map and Session management stories and a capability carrying a parent", () => {
  const stories = captureSeed("code-rows").seed.tree.stories;
  const titles = stories.map(story => story.title);
  assert.ok(titles.includes("Code map"), `seed stories: ${titles.join(", ")}`);
  assert.ok(titles.includes("Session management"), `seed stories: ${titles.join(", ")}`);
  assert.ok(stories.some(story => story.capabilities.some(capability => (capability as { parent?: unknown }).parent)), "no capability carries a parent");
});

test("14.29 · the committed code-rows survey holds code for the Code map and Session management stories", () => {
  const { seed, survey } = captureSeed("code-rows");
  const surveyed = (survey ?? {}) as Record<string, { files?: readonly unknown[] }>;
  const unsurveyed = ["Code map", "Session management"].filter(title => {
    const story = seed.tree.stories.find(one => one.title === title);
    return (surveyed[story?.id ?? ""]?.files?.length ?? 0) === 0;
  });
  assert.deepEqual(unsurveyed, []);
});

test("14.29 · the kept code-rows layouts hold roads for every seed story with surveyed code, and territories for each of those with more than one capability", () => {
  const { seed, survey, layouts } = captureSeed("code-rows");
  const surveyed = (survey ?? {}) as Record<string, { files?: readonly unknown[] }>;
  const keys = Object.keys(layouts);
  const withCode = seed.tree.stories.filter(story => (surveyed[story.id]?.files?.length ?? 0) > 0);
  assert.deepEqual(withCode.filter(story => !keys.includes(`storytree.roads.${story.id}`)).map(story => story.title), []);
  assert.deepEqual(withCode.filter(story => story.capabilities.length > 1 && !keys.some(key => key.startsWith(`storytree.territories.${story.id}`))).map(story => story.title), []);
});
