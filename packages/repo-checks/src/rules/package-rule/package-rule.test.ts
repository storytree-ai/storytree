import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { packageProblems, type Declarations, type Edge } from "./package-rule.js";

const KEPT = {
  "packages/app/package.json": pkg("app"),
  "packages/app/src/lifecycle/start.ts": 'import { connect } from "@storytree/library";\n',
  "apps/desktop/package.json": pkg("desktop"),
  "apps/desktop/src/renderer/renderer.ts": 'import { forestScene } from "@storytree/forest";\n',
  "packages/cli/package.json": pkg("cli"),
  "packages/cli/src/families/library.ts": 'import { connect } from "@storytree/library";\n',
  "packages/forest/package.json": pkg("forest"),
  "packages/forest/src/index.ts": 'import { arc } from "@storytree/library/readings";\nimport { coast } from "@storytree/forest-world";\n',
  "packages/library/package.json": pkg("library", { ".": "./src/index.ts", "./readings": "./src/readings.ts" }),
  "packages/library/src/index.ts": "",
  "packages/forest-world/package.json": pkg("forest-world"),
  "packages/forest-world/src/coast.ts": "",
};
const DECLARED: Declarations = {
  stories: ["app", "cli", "forest", "forest-world", "library"],
  frames: [{ story: "app", dirs: ["packages/app", "apps/desktop"] }, { story: "cli", dirs: ["packages/cli"], frontDoor: true }],
  notYetMoved: [],
  edges: { edges: [] },
};

test("10.8 · the planted trees start from one that keeps the rules", (t: TestContext) => {
  assert.deepEqual(packageProblems(plant(t, {}), DECLARED), []);
});

test("10.8 · a story with no package is refused, and so is a package that belongs to no story", (t: TestContext) => {
  const problems = packageProblems(plant(t, { "packages/helpers/package.json": pkg("helpers") }), {
    ...DECLARED,
    stories: [...(DECLARED.stories ?? []), "knowledge-core"],
  });
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.match(problems.join("\n"), /knowledge-core.*no package/);
  assert.match(problems.join("\n"), /packages\/helpers.*neither/);
});

test("10.8 · a project that declares no stories has one per package under packages/, and a package anywhere else belongs to none", (t: TestContext) => {
  const shop = { "packages/cart/package.json": JSON.stringify({ name: "cart" }), "packages/browsing/package.json": JSON.stringify({ name: "@shop/browsing" }) };
  const kept = mkdtempSync(path.join(tmpdir(), "boundaries-"));
  t.after(() => removeTemp(kept));
  for (const [file, text] of Object.entries({ ...shop, "apps/web/package.json": JSON.stringify({ name: "web" }) })) {
    mkdirSync(path.dirname(path.join(kept, file)), { recursive: true });
    writeFileSync(path.join(kept, file), text);
  }
  const problems = packageProblems(kept);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0]!, /apps\/web.*belongs to a story/);
});

test("10.13 · A story owns exactly one package: a story declared with several is refused, and the package it would add belongs to no story", (t: TestContext) => {
  const root = plant(t, { "packages/local-postgres/package.json": pkg("local-postgres"), "packages/local-postgres/src/index.ts": "" });
  const several = { ...DECLARED, stories: ["app", "cli", "forest", "forest-world", { story: "library", packages: ["library", "local-postgres"] }] } as unknown as Declarations;
  const problems = packageProblems(root, several);
  assert.ok(problems.some((problem) => /"story":"library".*exactly one package/.test(problem)), problems.join("\n"));
  assert.ok(problems.some((problem) => /packages\/local-postgres is neither a story's package/.test(problem)), problems.join("\n"));
});

test("10.8 · a package.json saved with a byte-order mark, as Windows editors write it, is read like any other", (t: TestContext) => {
  const at = mkdtempSync(path.join(tmpdir(), "boundaries-"));
  t.after(() => removeTemp(at));
  for (const [file, text] of Object.entries({ "packages/cart/package.json": `\uFEFF${JSON.stringify({ name: "cart", devDependencies: { checkout: "*" } })}`, "packages/checkout/package.json": JSON.stringify({ name: "checkout", dependencies: { cart: "*" } }) })) {
    mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
    writeFileSync(path.join(at, file), text);
  }
  const problems = packageProblems(at);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0]!, /cart → checkout → cart/);
});

test("10.9 · a story's code in the frame or the front door is refused", (t: TestContext) => {
  const problems = packageProblems(
    plant(t, {
      "apps/desktop/src/forest/story-panel.ts": "",
      "packages/app/src/surfaces/libraryShelves.ts": "",
      "packages/cli/src/forest/scene.ts": "",
    }),
    DECLARED,
  );
  assert.equal(problems.length, 3, problems.join("\n"));
  assert.match(problems.join("\n"), /apps\/desktop\/src\/forest\/story-panel\.ts.*forest/);
  assert.match(problems.join("\n"), /packages\/app\/src\/surfaces\/libraryShelves\.ts.*library/);
  assert.match(problems.join("\n"), /packages\/cli\/src\/forest\/scene\.ts.*forest/);
});

test("10.9 · a frame test of mounting a story may carry the story's name, when it reaches the story through its package", (t: TestContext) => {
  const problems = packageProblems(
    plant(t, {
      "apps/desktop/src/forest/forest.test.ts": 'import { forestScene } from "@storytree/forest";\nimport { mount } from "@storytree/app";\n',
      "apps/desktop/src/library/library.test.ts": 'import { mount } from "@storytree/app";\n',
    }),
    DECLARED,
  );
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0]!, /apps\/desktop\/src\/library\/library\.test\.ts.*library/);
});

test("10.9 · a refused file that leans on the app's frame is told the move would make the story depend on the app, a loop, and never to move into the story's package", (t: TestContext) => {
  const leaning = {
    "apps/desktop/src/forest/panel.ts": 'import { mount } from "@storytree/app";\n',
    "packages/app/src/forest/glue.ts": 'import { start } from "../lifecycle/start.js";\n',
    "packages/cli/src/forest/mounted.ts": 'import { mount } from "@storytree/app";\n',
  };
  const problems = packageProblems(plant(t, leaning), DECLARED);
  assert.equal(problems.length, 3, problems.join("\n"));
  for (const file of Object.keys(leaning)) {
    const problem = problems.find((found) => found.startsWith(`${file} `));
    assert.ok(problem, `${file}:\n${problems.join("\n")}`);
    assert.match(problem, /depend on the app\b/);
    assert.match(problem, /\bloop\b/);
    assert.match(problem, /ADR-1641/);
    assert.doesNotMatch(problem, /ADR-0847/);
    assert.doesNotMatch(problem, /move it into packages\/forest/);
  }
});

test("10.9 · a refused file that leans on a front door is told the move would make the story depend on the front door, which is refused, and never to move into the story's package", (t: TestContext) => {
  const leaning = {
    "apps/desktop/src/forest/command.ts": 'import { run } from "@storytree/cli";\n',
    "packages/cli/src/forest/glue.ts": 'import { connect } from "../families/library.js";\n',
  };
  const problems = packageProblems(plant(t, leaning), DECLARED);
  assert.equal(problems.length, 2, problems.join("\n"));
  for (const file of Object.keys(leaning)) {
    const problem = problems.find((found) => found.startsWith(`${file} `));
    assert.ok(problem, `${file}:\n${problems.join("\n")}`);
    assert.match(problem, /depend on (the|a) front door/);
    assert.match(problem, /refused/);
    assert.match(problem, /ADR-0847/);
    assert.doesNotMatch(problem, /ADR-1641/);
    assert.doesNotMatch(problem, /move it into packages\/forest/);
  }
});

test("10.9 · story code the frame still holds passes only while it is declared, and its declaration only while it is there", (t: TestContext) => {
  const declared: Declarations = { ...DECLARED, notYetMoved: [{ path: "apps/desktop/src/forest", question: "oq-move-it" }] };
  assert.deepEqual(packageProblems(plant(t, { "apps/desktop/src/forest/story-panel.ts": "" }), declared), []);
  const stale = packageProblems(plant(t, {}), declared);
  assert.equal(stale.length, 1, stale.join("\n"));
  assert.match(stale[0]!, /apps\/desktop\/src\/forest.*oq-move-it/);
});

test("10.10 · a package reaching into another story's files is refused, by relative path or by a subpath it does not export", (t: TestContext) => {
  const problems = packageProblems(
    plant(t, {
      "packages/forest/src/drawn.ts": 'import { schema } from "../../library/src/schema.js";\n',
      "packages/cli/src/families/forest.ts": 'const { inner } = await import("@storytree/library/src/inner.ts");\n',
    }),
    DECLARED,
  );
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.match(problems.join("\n"), /packages\/forest\/src\/drawn\.ts.*\.\.\/\.\.\/library\/src\/schema\.js/);
  assert.match(problems.join("\n"), /packages\/cli\/src\/families\/forest\.ts.*@storytree\/library\/src\/inner\.ts/);
});

test("10.11 · packages that depend on each other, even for development only, are refused: pnpm links them into a loop", (t: TestContext) => {
  const problems = packageProblems(
    plant(t, {
      "packages/forest/package.json": pkg("forest", undefined, { dependencies: { "@storytree/forest-world": "workspace:*" } }),
      "packages/forest-world/package.json": pkg("forest-world", undefined, { devDependencies: { "@storytree/forest": "workspace:*" } }),
      "packages/library/package.json": pkg("library", { ".": "./src/index.ts", "./readings": "./src/readings.ts" }, { dependencies: { "@storytree/forest": "workspace:*" } }),
    }),
    DECLARED,
  );
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0]!, /@storytree\/forest → @storytree\/forest-world → @storytree\/forest/);
});

for (const size of [4, 5, 6]) {
  for (const cyclicTail of [false, true]) {
    test(`10.11 · a ${size}-package forward DAG is checked without enumerating its paths${cyclicTail ? ", even when they lead to a cycle" : ""}`, (t: TestContext) => {
      const names = Array.from({ length: size }, (_, i) => `dag-${i}`);
      const files = Object.fromEntries(names.map((name, i) => [
        `packages/${name}/package.json`,
        pkg(name, undefined, { dependencies: Object.fromEntries(names.slice(i + 1).map((next) => [`@storytree/${next}`, "workspace:*"])) }),
      ]));
      if (cyclicTail) files[`packages/${names.at(-1)}/package.json`] = pkg(names.at(-1)!, undefined, { peerDependencies: { [`@storytree/${names.at(-1)}`]: "workspace:*" } });
      const root = plant(t, files);
      const get = Map.prototype.get;
      let reads = 0;
      const probe = t.mock.method(Map.prototype, "get", function (this: Map<unknown, unknown>, key: unknown): unknown {
        const value = get.call(this, key);
        if (typeof key === "string" && key.startsWith("@storytree/dag-") && Array.isArray(value)) reads++;
        return value;
      });
      let problems: string[];
      try { problems = packageProblems(root, { frames: DECLARED.frames ?? [] }); }
      finally { probe.mock.restore(); }
      assert.equal(problems.length, cyclicTail ? 1 : 0, problems.join("\n"));
      if (cyclicTail) assert.ok(problems[0]!.includes(`@storytree/${names.at(-1)} → @storytree/${names.at(-1)}`));
      const edges = size * (size - 1) / 2 + Number(cyclicTail);
      assert.ok(reads <= 2 * size + edges, `${reads} dependency-list reads for ${size} packages and ${edges} edges`);
    });
  }
}

test("10.11 · a diamond is acyclic and overlapping cycles, downstream cycles and self-loops are each reported once", (t: TestContext) => {
  const graph = (edges: Record<string, string[]>): Record<string, string> => Object.fromEntries(Object.entries(edges).map(([name, tos]) => [
    `packages/${name}/package.json`,
    pkg(name, undefined, { optionalDependencies: Object.fromEntries(tos.map((to) => [`@storytree/${to}`, "workspace:*"])) }),
  ]));
  assert.deepEqual(packageProblems(plant(t, graph({ a: ["b", "c"], b: ["d"], c: ["d"], d: [] })), { frames: DECLARED.frames ?? [] }), []);
  const problems = packageProblems(plant(t, graph({
    a: ["b", "c"], b: ["a", "c"], c: ["a", "b", "d", "f"], d: ["e"], e: ["d"], f: [], loop: ["loop"],
  })), { frames: DECLARED.frames ?? [] });
  assert.deepEqual(problems.map((problem) => problem.match(/in a cycle: (.*); a workspace/)?.[1]).sort(), [
    "a → b → a", "a → b → c → a", "a → c → a", "a → c → b → a", "b → c → b", "d → e → d", "loop → loop",
  ].map((cycle) => cycle.split(" → ").map((name) => `@storytree/${name}`).join(" → ")).sort());
});

test("10.12 · a story depending on a frame that is no front door passes unsanctioned; one depending on a front door is refused, naming the edge, unless the owner sanctioned it", (t: TestContext) => {
  const root = plant(t, {
    ...uses("forest", "forest-world", "app", "desktop"),
    ...uses("library", "cli"),
    ...uses("cli", "app", "forest"),
  });
  const problems = packageProblems(root, DECLARED);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0]!, /@storytree\/library → @storytree\/cli.*question.*ADR-0847/);

  const unsaid: Edge[] = [{ from: "@storytree/library", to: "@storytree/cli", said: null, on: null }];
  const stillRefused = packageProblems(root, { ...DECLARED, edges: { edges: unsaid } });
  assert.equal(stillRefused.length, 1, stillRefused.join("\n"));
  assert.match(stillRefused[0]!, /@storytree\/library → @storytree\/cli.*question/);

  const sanctioned: Edge[] = [{ from: "@storytree/library", to: "@storytree/cli", said: "the library may lean on the command line here", on: "2026-10-02" }];
  assert.deepEqual(packageProblems(root, { ...DECLARED, edges: { edges: sanctioned } }), []);
});

test("10.12 · an edge-list entry no package.json uses any more is reported", (t: TestContext) => {
  const edges: Edge[] = [{ from: "@storytree/forest", to: "@storytree/library", said: null, on: null }];
  const problems = packageProblems(plant(t, {}), { ...DECLARED, edges: { edges } });
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0]!, /@storytree\/forest → @storytree\/library.*no package\.json/);
});

const SPLIT: Declarations = {
  ...DECLARED,
  frames: [{ story: "app", dirs: ["packages/app"] }, { story: "app", dirs: ["apps/desktop"] }, { story: "cli", dirs: ["packages/cli"], frontDoor: true }],
};

test("10.16 · a story the desktop package uses is refused when it depends on the app package, naming the loop and ADR-1641, whatever the edge list says", (t: TestContext) => {
  const root = plant(t, { ...uses("desktop", "app", "forest"), ...uses("forest", "app") });
  const edges: Edge[] = [{ from: "@storytree/forest", to: "@storytree/app", said: "the forest may lean on the app", on: "2026-10-02" }];
  for (const declared of [DECLARED, SPLIT, { ...DECLARED, edges: { edges } }, { ...SPLIT, edges: { edges } }]) {
    const problems = packageProblems(root, declared);
    assert.equal(problems.length, 1, problems.join("\n"));
    assert.match(problems[0]!, /@storytree\/desktop → @storytree\/forest → @storytree\/app(?![\w-])/);
    assert.match(problems[0]!, /ADR-1641/);
    assert.doesNotMatch(problems[0]!, /@storytree\/app → @storytree\/desktop/);
  }
});

test("10.16 · a loop through the desktop package, one story, another story and the app package is refused, naming every package in order", (t: TestContext) => {
  const root = plant(t, { ...uses("desktop", "app", "forest"), ...uses("forest", "library"), ...uses("library", "app") });
  const edges: Edge[] = [{ from: "@storytree/library", to: "@storytree/app", said: "the library may lean on the app", on: "2026-10-02" }];
  for (const declared of [DECLARED, SPLIT, { ...SPLIT, edges: { edges } }]) {
    const problems = packageProblems(root, declared);
    assert.equal(problems.length, 1, problems.join("\n"));
    assert.match(problems[0]!, /@storytree\/desktop → @storytree\/forest → @storytree\/library → @storytree\/app(?![\w-])/);
    assert.match(problems[0]!, /ADR-1641/);
  }
});

test("10.16 · a story the app package uses is refused when it depends on the desktop package, naming the loop", (t: TestContext) => {
  const root = plant(t, { ...uses("app", "forest"), ...uses("forest", "desktop") });
  for (const declared of [DECLARED, SPLIT]) {
    const problems = packageProblems(root, declared);
    assert.equal(problems.length, 1, problems.join("\n"));
    assert.match(problems[0]!, /@storytree\/app → @storytree\/forest → @storytree\/desktop(?![\w-])/);
    assert.match(problems[0]!, /ADR-1641/);
    assert.doesNotMatch(problems[0]!, /@storytree\/desktop → @storytree\/app(?![\w-])/);
  }
});

test("10.16 · a loop the package cycle check already names is reported once, and one it does not name is still refused beside it", (t: TestContext) => {
  const direct = packageProblems(plant(t, { ...uses("desktop", "app"), ...uses("app", "forest"), ...uses("forest", "app") }), SPLIT);
  assert.equal(direct.length, 1, direct.join("\n"));
  assert.match(direct[0]!, /in a cycle: @storytree\/app → @storytree\/forest → @storytree\/app;/);

  const around = packageProblems(plant(t, { ...uses("desktop", "app"), ...uses("app", "forest"), ...uses("forest", "desktop") }), SPLIT);
  assert.equal(around.length, 1, around.join("\n"));
  assert.match(around[0]!, /in a cycle: @storytree\/app → @storytree\/forest → @storytree\/desktop → @storytree\/app;/);

  const both = packageProblems(plant(t, { ...uses("desktop", "app", "forest"), ...uses("forest", "app"), ...uses("app", "library"), ...uses("library", "app") }), SPLIT);
  assert.equal(both.length, 2, both.join("\n"));
  assert.ok(both.some((problem) => problem.includes("in a cycle: @storytree/app → @storytree/library → @storytree/app;")), both.join("\n"));
  assert.ok(both.some((problem) => /@storytree\/desktop → @storytree\/forest → @storytree\/app(?![\w-]).*ADR-1641/.test(problem)), both.join("\n"));
});

test("10.16 · no loop is refused when desktop depends on app, when a story nothing in the app uses depends on the app, or when a story the app uses depends on another story's frame", (t: TestContext) => {
  const root = plant(t, {
    "apps/site/package.json": pkg("site"),
    ...uses("desktop", "app", "forest-world"),
    ...uses("app", "forest-world"),
    ...uses("forest-world", "site"),
    ...uses("forest", "app", "library"),
    ...uses("library", "app"),
    ...uses("cli", "app", "forest"),
  });
  for (const declared of [DECLARED, SPLIT]) {
    assert.deepEqual(packageProblems(root, { ...declared, frames: [...(declared.frames ?? []), { story: "site", dirs: ["apps/site"] }] }), []);
  }
});

test("10.16 · a loop through a declared frame other than the app is refused, and so is one through two frames' stories, its chain broken with a semicolon where no package.json edge joins two packages of a story", (t: TestContext) => {
  const declared: Declarations = { ...DECLARED, frames: [...(DECLARED.frames ?? []), { story: "site", dirs: ["apps/site", "apps/admin"] }] };
  const site = (to: string): Record<string, string> => ({
    "apps/site/package.json": pkg("site", undefined, { dependencies: { [`@storytree/${to}`]: "workspace:*" } }),
    "apps/admin/package.json": pkg("admin"),
  });

  const one = packageProblems(plant(t, { ...site("forest"), ...uses("forest", "admin") }), declared);
  assert.equal(one.length, 1, one.join("\n"));
  assert.ok(one[0]!.startsWith("@storytree/site → @storytree/forest → @storytree/admin is a loop through the site story,"), one[0]);

  const two = packageProblems(plant(t, {
    ...uses("desktop", "app", "site"),
    "apps/site/package.json": pkg("site"),
    "apps/admin/package.json": pkg("admin", undefined, { dependencies: { "@storytree/app": "workspace:*" } }),
  }), declared);
  assert.equal(two.length, 1, two.join("\n"));
  assert.ok(two[0]!.startsWith("@storytree/desktop → @storytree/site; @storytree/admin → @storytree/app is a loop through the app story,"), two[0]);
});

const VOICE = {
  "factory/plugins/voice/package.json": pkg("voice", { ".": "./src/index.ts", "./verbs": "./src/verbs.ts" }),
  "factory/plugins/voice/src/index.ts": 'export const speak = () => "";\n',
  "factory/plugins/voice/src/verbs.ts": 'import { arc } from "@storytree/library/readings";\nimport "@storytree/library";\nexport const verbs = [arc];\n',
};

test("10.14 · a code file of a package under packages/ or apps/, tests included, importing a factory plugin by relative path or by name (import, export from, a literal import() or require) is refused naming the file and what it names; a factory plugin importing a base package's exports is not", (t: TestContext) => {
  assert.deepEqual(packageProblems(plant(t, VOICE), DECLARED), []);

  const reaching: Record<string, readonly [string, string]> = {
    "packages/forest/src/by-path.ts": ['import { speak } from "../../../factory/plugins/voice/src/index.js";\n', "../../../factory/plugins/voice/src/index.js"],
    "packages/cli/src/families/re-export.ts": ['export { speak } from "@storytree/voice";\n', "@storytree/voice"],
    "apps/desktop/src/main/dynamic.ts": ['export const load = () => import("@storytree/voice/verbs");\n', "@storytree/voice/verbs"],
    "packages/library/testing/required.cjs": ['const voice = require("@storytree/voice");\n', "@storytree/voice"],
    "packages/forest/src/bare.test.ts": ['import "@storytree/voice";\n', "@storytree/voice"],
    "apps/desktop/check-voice.mjs": ['const voice = require("../../factory/plugins/voice/src/index.js");\n', "../../factory/plugins/voice/src/index.js"],
  };
  const problems = packageProblems(
    plant(t, {
      ...VOICE,
      ...Object.fromEntries(Object.entries(reaching).map(([file, [text]]) => [file, text])),
      "packages/forest/src/innocent.ts": 'import "@storytree/voice-over";\nimport "./factory/plugins.js";\n',
    }),
    DECLARED,
  );
  assert.equal(problems.length, 6, problems.join("\n"));
  for (const [file, [, named]] of Object.entries(reaching)) {
    assert.ok(problems.some((problem) => problem.startsWith(`${file} `) && problem.includes(named)), `${file} naming ${named}:\n${problems.join("\n")}`);
  }
});

test("10.15 · a package.json at the root or under packages/ or apps/ that depends on a factory plugin, or holds a path into factory/, is refused naming the file and what it names", (t: TestContext) => {
  const exported = { ".": "./src/index.ts", "./readings": "./src/readings.ts" };
  const clean = plant(t, {
    ...VOICE,
    "factory/plugins/voice/package.json": pkg("voice", { ".": "./src/index.ts", "./verbs": "./src/verbs.ts" }, { dependencies: { "@storytree/library": "workspace:*" } }),
    "packages/forest-world/package.json": pkg("forest-world", { ".": "./src/index.ts", "./factory": "./src/factory/factory.ts" }, { dependencies: { "@storytree/voice-over": "1.0.0" } }),
  });
  assert.deepEqual(packageProblems(clean, DECLARED), []);

  const depends = { "@storytree/voice": "workspace:*" };
  const problems = packageProblems(
    plant(t, {
      ...VOICE,
      "package.json": JSON.stringify({ name: "storytree", devDependencies: depends }),
      "packages/forest/package.json": pkg("forest", undefined, { dependencies: depends }),
      "packages/library/package.json": pkg("library", exported, { peerDependencies: depends }),
      "packages/cli/package.json": pkg("cli", undefined, { optionalDependencies: depends }),
      "apps/desktop/package.json": pkg("desktop", undefined, { build: { files: ["dist/**", "../../factory/plugins/voice/**"] } }),
      "packages/app/package.json": pkg("app", undefined, { build: { extraResources: [{ from: "../../factory/plugins/voice/src", to: "voice" }] } }),
    }),
    DECLARED,
  );
  const named = [
    ["package.json", "@storytree/voice"],
    ["packages/forest/package.json", "@storytree/voice"],
    ["packages/library/package.json", "@storytree/voice"],
    ["packages/cli/package.json", "@storytree/voice"],
    ["apps/desktop/package.json", "../../factory/plugins/voice/**"],
    ["packages/app/package.json", "../../factory/plugins/voice/src"],
  ] as const;
  assert.equal(problems.length, named.length, problems.join("\n"));
  for (const [file, what] of named) {
    const names = new RegExp(`(?:^|\\s)${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/])`);
    assert.ok(problems.some((problem) => names.test(problem) && problem.includes(what)), `${file} naming ${what}:\n${problems.join("\n")}`);
  }

  const atRoot = packageProblems(plant(t, { ...VOICE, "package.json": JSON.stringify({ name: "storytree", build: { files: ["factory/plugins/voice/**"] } }) }), DECLARED);
  assert.equal(atRoot.length, 1, atRoot.join("\n"));
  assert.ok(atRoot[0]!.includes("package.json") && atRoot[0]!.includes("factory/plugins/voice/**"), atRoot[0]);
});

function uses(from: string, ...to: string[]): Record<string, string> {
  const file = `${from === "desktop" ? "apps" : "packages"}/${from}/package.json`;
  const manifest = JSON.parse((KEPT as Record<string, string>)[file]!) as object;
  return { [file]: JSON.stringify({ ...manifest, dependencies: Object.fromEntries(to.map((name) => [`@storytree/${name}`, "workspace:*"])) }) };
}

function pkg(name: string, exports: Record<string, string> | undefined = { ".": "./src/index.ts" }, fields: Record<string, unknown> = {}): string {
  return JSON.stringify({ name: `@storytree/${name}`, exports, ...fields });
}

function plant(t: TestContext, files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "boundaries-"));
  t.after(() => removeTemp(dir));
  for (const [file, text] of Object.entries({ ...KEPT, ...files })) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}
