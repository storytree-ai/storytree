import assert from "node:assert/strict";
import { test } from "node:test";

import * as scope from "./test-scope.mjs";
import { classify, classifyGraph, planRun, readImportGraph, readWorkspace } from "./test-scope.mjs";
import { fixture, repoRoot, workspace } from "../testing/test-scope-fixtures.mjs";

test("2.1 a change inside a package runs that package and every package that depends on it, and no other", (t) => {
  const ws = readWorkspace(fixture(t));
  const decision = classify(["packages/agent-link/src/x.ts"], ws);
  assert.equal(decision.mode, "affected");
  assert.deepEqual(decision.dirs, ["packages/agent-link", "packages/cli"]);

  const deeper = classify(["packages/forest/src/y.ts", "packages/cli/src/z.ts"], ws);
  assert.deepEqual(deeper.dirs, ["apps/desktop", "packages/cli", "packages/forest"], "dependents are followed all the way up");
});

test("a package whose code reaches into another by a relative path depends on it, declared or not", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/world": { name: "@x/world", files: { "src/coast.ts": "" } },
      "packages/forest": {
        name: "@x/forest",
        files: { "src/places.test.ts": 'import { coast } from "../../world/src/coast.js";\n' },
      },
      "packages/other": { name: "@x/other", files: { "src/o.ts": 'const up = "../src/o.ts";\n' } },
    },
  });
  const decision = classify(["packages/world/src/coast.ts"], readWorkspace(root));
  assert.deepEqual(decision.dirs, ["packages/forest", "packages/world"]);
});

test("2.1 an evidence script no test runs reaches no package; one a test names, or one it imports, still does", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/website": { name: "@x/website", files: { "src/site.ts": "" } },
      "packages/world": {
        name: "@x/world",
        files: {
          "src/w.test.ts": '/** A comment\'s ** names nothing. */\nrun(globSync("evidence/*/build.mjs"));\n',
          "evidence/tour/unrun-tour.mjs": 'const site = "../../../website/src/site.ts";\n',
        },
      },
      "packages/forest": {
        name: "@x/forest",
        files: {
          "src/f.test.ts": 'run("packages/forest/evidence/look/build.mjs");\n',
          "evidence/look/build.mjs": 'import "./page.js";\n',
          "evidence/look/page.tsx": 'import "../../../website/src/site.ts";\n',
        },
      },
      "packages/shop": {
        name: "@x/shop",
        files: {
          "src/s.test.ts": 'const folder = "./evidence/named-folder";\n',
          "src/evidence/named-folder/probe.mjs": 'const site = "../../../../website/src/site.ts";\n',
        },
      },
    },
  });
  const decision = classify(["packages/website/src/site.ts"], readWorkspace(root));
  assert.deepEqual(decision.dirs, ["packages/forest", "packages/shop", "packages/website"]);
});

test("2.1 a path named only in a comment is no read: rewording the comment moves no package in or out of scope", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/website": { name: "@x/website", files: { "src/site.ts": "" } },
      "packages/arc": {
        name: "@x/arc",
        files: {
          "src/in/a.test.ts": '// Measured in Chromium (evidence/drawer).\n/* or "../../../website/src/site.ts" */\nconst url = "https://x.test/a"; // "../../../website/src/site.ts"\nconst glob = "src/**/*.ts";\n',
          "evidence/drawer/capture.mjs": 'import "../../../website/src/site.ts";\n',
        },
      },
      "packages/shop": { name: "@x/shop", files: { "src/s.test.ts": 'run("evidence/look/build.mjs"); // nothing more\n', "evidence/look/build.mjs": 'import "../../../website/src/site.ts";\n' } },
    },
  });
  const ws = readWorkspace(root);
  assert.deepEqual(ws.find((p) => p.dir === "packages/arc").reaches, []);
  assert.deepEqual(classify(["packages/website/src/site.ts"], ws).dirs, ["packages/shop", "packages/website"]);
});

test("2.1 a comment is told from what only looks like one: a // in a string or template is code, a comment after a regular expression or a template's ${} is not", (t) => {
  const site = (name) => `"../../../website/src/${name}.ts"`;
  const reads = ["a", "b", "c"];
  const root = workspace(t, {
    packages: {
      "packages/website": { name: "@x/website", files: Object.fromEntries(reads.map((name) => [`src/${name}.ts`, ""])) },
      "packages/arc": {
        name: "@x/arc",
        files: {
          "src/in/a.test.ts": [
            `const t = \`a\${b /* ${site("a")} */}c\`;`,
            `const r = /a/; // ${site("a")}`,
            String.raw`const w = /a\/\/b/; // ` + site("a"),
            `const k = /[/]x/; // ${site("a")}`,
            `const s = /[/]/// ${site("a")}`,
            "if (t) {}",
            `// ${site("a")}`,
          ].join("\n"),
        },
      },
      "packages/kit": {
        name: "@x/kit",
        files: {
          "src/in/a.test.ts": `const u = \`http://x\`, at = ${site("a")};\n`,
          "src/in/b.test.ts": String.raw`const e = ` + "`a\\`//b`" + `, at = ${site("b")};\n`,
          "src/in/c.test.ts": `const v = "http://x", at = ${site("c")};\n`,
        },
      },
    },
  });
  const ws = readWorkspace(root);
  assert.deepEqual(ws.find((p) => p.dir === "packages/arc").reaches, []);
  assert.deepEqual(ws.find((p) => p.dir === "packages/kit").through.files, reads.map((name) => `packages/website/src/${name}.ts`));
});

test("2.1 a glob naming no script, such as a git pathspec over every evidence folder, keeps no evidence script", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/site": { name: "@x/site", files: { "src/site.ts": "" } },
      "packages/world": {
        name: "@x/world",
        files: {
          "src/sweep.mjs": 'git("ls-files", "--", ".", ":(exclude,glob)**/evidence/**");\nconst all = "evidence/*";\n',
          "evidence/tour/unrun-tour.mjs": 'const site = "../../../site/src/site.ts";\n',
          "evidence/top.mjs": 'const site = "../../site/src/site.ts";\n',
        },
      },
    },
  });
  const decision = classify(["packages/site/src/site.ts"], readWorkspace(root));
  assert.deepEqual(decision.dirs, ["packages/site"]);
});

test("2.1 a path into another package's file depends only on that file and what it imports; a folder or a file not in the checkout, on the whole package", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/website": { name: "@x/website", files: { "src/site.ts": "" } },
      "packages/library": { name: "@x/library", files: { "src/l.ts": "" } },
      "apps/frame": {
        name: "@x/frame",
        deps: ["@x/website"],
        files: {
          "src/main.ts": 'import "@x/website";\n',
          "src/capture/index.ts": 'export * from "./output.js";\n',
          "src/capture/output.ts": 'import { read } from "@x/library/read";\n',
        },
      },
      "packages/forest": { name: "@x/forest", files: { "evidence/look/build.mjs": 'import "../../../../apps/frame/src/capture/index.ts";\n', "src/f.test.ts": 'run("evidence/look/build.mjs");\n' } },
      "packages/arc": { name: "@x/arc", files: { "src/a.test.ts": 'const dist = "../../../apps/frame/dist/renderer";\n' } },
      "packages/shop": { name: "@x/shop", files: { "src/s.test.ts": 'const folder = "../../../apps/frame/src";\n' } },
    },
  });
  const ws = readWorkspace(root);
  assert.deepEqual(classify(["packages/website/src/site.ts"], ws).dirs, ["apps/frame", "packages/arc", "packages/shop", "packages/website"]);
  assert.deepEqual(classify(["apps/frame/src/main.ts"], ws).dirs, ["apps/frame", "packages/arc", "packages/shop"]);
  assert.deepEqual(classify(["apps/frame/src/capture/output.ts"], ws).dirs, ["apps/frame", "packages/arc", "packages/forest", "packages/shop"]);
  assert.deepEqual(classify(["packages/library/src/l.ts"], ws).dirs, ["packages/forest", "packages/library", "packages/shop"], "a package the reached file imports by name is followed");
});

test("2.1 a test reading another package's file through the repo root, one string per segment or one repo-root string, depends on that file and no other; one naming a file not in the checkout reaches nothing (escape_b8be7e9ef2a8)", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/teaching-cards": { name: "@x/teaching-cards", files: { "src/cards.ts": "export const cards = [];\n", "src/deck.ts": "export const deck = [];\n" } },
      "apps/desktop": { name: "@x/desktop", files: { "src/main/app-icon.ts": "export const icon = 1;\n", "src/main/window.ts": "export const window = 1;\n" } },
      "packages/teacher": {
        name: "@x/teacher",
        files: { "src/cards.test.ts": 'const text = readFileSync(path.join(root, "packages", "teaching-cards", "src", "cards.ts"), "utf8");\n' },
      },
      "packages/icons": {
        name: "@x/icons",
        files: { "src/icon.test.ts": 'const icon = readFileSync(path.join(root, "apps/desktop/src/main/app-icon.ts"), "utf8");\n' },
      },
      "packages/ghost": {
        name: "@x/ghost",
        files: { "src/ghost.test.ts": 'const gone = readFileSync(path.join(root, "packages/teaching-cards/src/retired.ts"), "utf8");\n' },
      },
    },
  });
  const ws = readWorkspace(root);
  assert.deepEqual(classify(["packages/teaching-cards/src/cards.ts"], ws).dirs, ["packages/teacher", "packages/teaching-cards"]);
  assert.deepEqual(classify(["apps/desktop/src/main/app-icon.ts"], ws).dirs, ["apps/desktop", "packages/icons"]);
  assert.deepEqual(classify(["packages/teaching-cards/src/deck.ts"], ws).dirs, ["packages/teaching-cards"], "a file the reader names nowhere does not select it, nor does a missing file reach its package");
  assert.deepEqual(classify(["apps/desktop/src/main/window.ts"], ws).dirs, ["apps/desktop"]);
});

test("2.1 a path into desktop's renderer, or its build output, depends on desktop's files it imports by path, not on the stories it mounts; a folder, on what under it something runs", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/site": { name: "@x/site", files: { "src/site.ts": "" } },
      "apps/desktop": {
        name: "@x/desktop",
        deps: ["@x/site"],
        files: {
          "src/door/page.ts": 'import "@x/site";\nimport "../renderer/views.js";\n',
          "src/renderer/views.ts": "await import(url);\n",
          "src/capture/build.ts": 'const entry = path.join(root, "apps/desktop/src/door/page.ts");\n',
        },
      },
      "packages/forest": { name: "@x/forest", files: { "src/in/f.test.ts": 'const entry = "../../../../apps/desktop/src/door/page.ts";\n' } },
      "packages/arc": { name: "@x/arc", files: { "src/in/a.test.ts": 'const dist = "../../../../apps/desktop/dist/renderer";\n' } },
      "packages/kit": { name: "@x/kit", files: { "src/in/k.test.ts": 'import "../../../../apps/desktop/src/capture/build.ts";\n' } },
      "packages/views": { name: "@x/views", files: { "src/in/v.test.ts": 'import "../../../../apps/desktop/src/renderer/views.ts";\n' } },
      "packages/seeds": {
        name: "@x/seeds",
        files: { "src/s.test.ts": 'const data = "../../world/src/evidence";\n' },
      },
      "packages/world": { name: "@x/world", files: { "src/evidence/probe-site.mjs": 'const site = "../../../site/src/site.ts";\n' } },
    },
  });
  const ws = readWorkspace(root);
  assert.deepEqual(classify(["packages/site/src/site.ts"], ws).dirs, ["apps/desktop", "packages/site", "packages/views"], "views.ts reached directly is read in full: its computed import reaches all of desktop");
  assert.deepEqual(classify(["apps/desktop/src/renderer/views.ts"], ws).dirs, ["apps/desktop", "packages/arc", "packages/forest", "packages/kit", "packages/views"]);
});

test("2.1 a package whose test runs a capture that launches the page runs, as a leaf, on a change anywhere the renderer bundles; one whose test only builds the page does not (ADR-1302)", (t) => {
  const kit = "../../../../apps/desktop/src/capture/index.ts";
  const root = workspace(t, {
    packages: {
      "packages/world": { name: "@x/world", files: { "src/planet.ts": "" } },
      "packages/forest": { name: "@x/forest", deps: ["@x/world"], files: { "src/forest.ts": 'import "@x/world";\n' } },
      "packages/site": { name: "@x/site", files: { "src/site.ts": "", "src/site.test.ts": "" } },
      "apps/desktop": {
        name: "@x/desktop",
        deps: ["@x/forest"],
        files: {
          "src/door/page.ts": 'import "@x/forest";\n',
          "src/main/main.ts": "",
          "src/capture/index.ts": 'export { runCapture, withCapture } from "./runner.js";\nexport { launch } from "./launch.js";\nexport { buildCapture } from "./build.js";\n',
          "src/capture/runner.ts": 'import { launch } from "./launch.js";\nexport async function runCapture() {}\nexport async function withCapture() {}\n',
          "src/capture/launch.ts": "export async function launch() {}\n",
          "src/capture/build.ts": 'const entry = path.join(root, "apps/desktop/src/door/page.ts");\nexport async function buildCapture() {}\n',
        },
      },
      "packages/core": {
        name: "@x/core",
        files: {
          "testing/look/capture.mjs": `import { buildCapture, runCapture } from '${kit}';\n`,
          "src/smoke.test.ts": 'const folder = path.join(pkg, "testing/look");\nawait run(path.join(folder, "capture.mjs"), "--smoke");\n',
        },
      },
      "packages/reopen": {
        name: "@x/reopen",
        files: {
          "testing/sheet/build.mjs": "export function buildPage() {}\n",
          "testing/sheet/reopen.mjs": `import { buildPage } from './build.mjs';\nimport { withCapture as capture } from '${kit}';\n`,
          "src/reopen.test.ts": "await run('packages/reopen/testing/sheet/reopen.mjs', '--smoke');\n",
        },
      },
      "packages/core-user": { name: "@x/core-user", deps: ["@x/core"], files: { "src/u.test.ts": "" } },
      "packages/builder": {
        name: "@x/builder",
        files: {
          "testing/look/build.mjs": `import { buildCapture } from '${kit}';\n`,
          "testing/look/capture.mjs": `import { runCapture } from '${kit}';\n`,
          "src/build.test.ts": 'await run(path.join(pkg, "testing/look/build.mjs"));\n',
        },
      },
    },
  });
  const ws = readWorkspace(root);
  const runners = ["packages/core", "packages/reopen"];
  for (const file of ["packages/world/src/planet.ts", "packages/forest/src/forest.ts", "apps/desktop/src/main/main.ts"]) {
    const dirs = classify([file], ws).dirs;
    for (const dir of runners) assert.ok(dirs.includes(dir), `${file}: ${dir}`);
    assert.ok(!dirs.includes("packages/core-user"), `${file}: a runner's dependents stay out`);
    assert.ok(!dirs.includes("packages/builder"), `${file}: a package that only builds the page keeps ADR-1141 D2`);
  }
  assert.deepEqual(classify(["packages/site/src/site.ts"], ws).dirs, ["packages/site"], "outside the renderer's closure, no runner runs");
});

test("2.1 a package the renderer bundles reaching another by a relative path does not bring that other into the renderer's closure: its change runs the reader, not the page runners", (t) => {
  const kit = "../../../../apps/desktop/src/capture/index.ts";
  const root = workspace(t, {
    packages: {
      "packages/forest": {
        name: "@x/forest",
        files: { "src/forest.ts": "", "src/forest.test.ts": 'const bin = path.join(__dirname, "../../tool/dist/tool.js");\n' },
      },
      "packages/tool": { name: "@x/tool", files: { "src/tool.ts": "" } },
      "apps/desktop": {
        name: "@x/desktop",
        deps: ["@x/forest"],
        files: {
          "src/door/page.ts": 'import "@x/forest";\n',
          "src/capture/index.ts": 'export { runCapture } from "./runner.js";\n',
          "src/capture/runner.ts": "export async function runCapture() {}\n",
        },
      },
      "packages/core": {
        name: "@x/core",
        files: {
          "testing/look/capture.mjs": `import { runCapture } from '${kit}';\n`,
          "src/smoke.test.ts": 'const folder = path.join(pkg, "testing/look");\nawait run(path.join(folder, "capture.mjs"), "--smoke");\n',
        },
      },
    },
  });
  const ws = readWorkspace(root);
  assert.deepEqual(classify(["packages/tool/src/tool.ts"], ws).dirs, ["apps/desktop", "packages/forest", "packages/tool"]);
  assert.deepEqual(classify(["packages/forest/src/forest.ts"], ws).dirs, ["apps/desktop", "packages/core", "packages/forest"]);
});

test("2.1 a type-only import is erased before a test runs, so a path reaching it depends on nothing through it; typecheck, which runs in full, reads it", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/site": { name: "@x/site", files: { "src/site.ts": "" } },
      "packages/shop": { name: "@x/shop", files: { "src/shop.ts": "" } },
      "apps/desktop": {
        name: "@x/desktop",
        files: {
          "src/bridge.ts": 'import { CHANNELS } from "@x/site";\n',
          "src/capture/index.ts": 'import type { Bridge } from "../bridge.js";\nimport type {\n  Shop,\n} from "@x/shop";\nexport type { Bridge } from "../bridge.js";\n',
          "src/capture/live.ts": 'import { type Shop } from "@x/shop";\n',
        },
      },
      "packages/forest": { name: "@x/forest", files: { "src/in/f.test.ts": 'import "../../../../apps/desktop/src/capture/index.ts";\n' } },
      "packages/arc": { name: "@x/arc", files: { "src/in/a.test.ts": 'import "../../../../apps/desktop/src/capture/live.ts";\n' } },
    },
  });
  const ws = readWorkspace(root);
  assert.deepEqual(classify(["packages/site/src/site.ts"], ws).dirs, ["packages/site"]);
  assert.deepEqual(classify(["packages/shop/src/shop.ts"], ws).dirs, ["packages/arc", "packages/shop"], "an inline type specifier leaves the import in place");
  assert.deepEqual(classify(["apps/desktop/src/bridge.ts"], ws).dirs, ["apps/desktop"]);
});

test("2.1 a path to a folder whose code names no script under it reads its data, so it depends on the folder's files and not on what its scripts import", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/site": { name: "@x/site", files: { "src/site.ts": "" } },
      "packages/forest": {
        name: "@x/forest",
        files: {
          "src/evidence/look/build.mjs": 'import "../../../../site/src/site.ts";\n',
          "src/evidence/look/seed.json": "{}",
          "src/look.test.ts": 'run("evidence/look/build.mjs");\n',
        },
      },
      "packages/seeds": { name: "@x/seeds", files: { "src/seeds.ts": 'const at = "../../forest/src/evidence";\nread(path.join(at, "look", "seed.json"));\n' } },
      "packages/runs": { name: "@x/runs", files: { "src/runs.test.ts": 'const at = "../../forest/src/evidence";\nfor (const dir of dirs) run(path.join(at, dir, "build.mjs"));\n' } },
    },
  });
  const ws = readWorkspace(root);
  assert.deepEqual(classify(["packages/site/src/site.ts"], ws).dirs, ["packages/forest", "packages/runs", "packages/site"]);
  assert.deepEqual(classify(["packages/forest/src/evidence/look/seed.json"], ws).dirs, ["packages/forest", "packages/runs", "packages/seeds"]);
});

test("2.1 the real workspace: a story whose captures reach desktop's capture kit runs on a change to the kit or its seeds, not on what the kit's types or forest's evidence scripts import", () => {
  const ws = readWorkspace(repoRoot);
  const scope = (file) => classify([file], ws).dirs;
  const users = ["packages/knowledge-core"];
  for (const file of ["apps/desktop/src/capture/index.ts", "packages/forest/testing/view/code-rows/seed.json.gz"]) {
    for (const dir of users) assert.ok(scope(file).includes(dir), `${file}: ${dir}`);
  }
  assert.deepEqual(scope("apps/desktop/src/bridge.ts"), ["apps/desktop", "factory/plugins/micks-agent-runner", "factory/plugins/micks-dev-loop", "packages/cli", "packages/knowledge-core", "packages/map-renderer"]);
  for (const dir of users) assert.ok(scope("apps/desktop/src/renderer/road-worker.ts").includes(dir), dir);
});

test("2.1 the real workspace: a forest-world or desktop page change runs knowledge-core's and forest-world's browser smokes and not their dependents, a surface-feedback or ci-health change runs knowledge-core's and not forest-world's; a builder, or a change outside the renderer, does not (ADR-1302)", () => {
  const ws = readWorkspace(repoRoot);
  const scope = (file) => classify([file], ws).dirs;
  const runners = ["packages/knowledge-core", "packages/forest-world"];
  for (const file of ["apps/desktop/src/door/page.ts", "packages/forest-world/src/planet/road-worker.ts"]) {
    for (const dir of runners) assert.ok(scope(file).includes(dir), `${file}: ${dir}`);
  }
  for (const file of ["packages/surface-feedback/src/index.ts", "packages/ci-health/src/index.ts"]) {
    assert.ok(scope(file).includes("packages/knowledge-core"), `${file}: packages/knowledge-core`);
    assert.ok(!scope(file).includes("packages/forest-world"), `${file}: packages/forest-world`);
  }
  const drawn = classify(["packages/map-renderer/src/map/forest-view.tsx"], ws);
  assert.equal(drawn.mode, "full", "a change to the drawn map runs everything, the browser smokes included");
  assert.match(drawn.reason, /@storytree\/map-renderer/);
  assert.ok(scope("packages/ci-health/src/index.ts").includes("packages/app-setup"), "the MCP server's CI harvest composition makes app-setup a dependent");
  assert.ok(!scope("packages/ci-health/src/index.ts").includes("packages/surface-feedback"), "packages/surface-feedback");
  for (const dir of runners) assert.ok(!scope("packages/agent-pool/src/watch.mjs").includes(dir), dir);
  for (const dir of runners) assert.ok(!scope("packages/ci-harvest/src/harvest.ts").includes(dir), dir);
  for (const dir of ["packages/app-setup", "packages/teaching-cards"]) assert.ok(!scope("apps/desktop/src/bridge.ts").includes(dir), dir);
  for (const dir of runners) assert.ok(!scope("packages/cli/src/index.ts").includes(dir), dir);
  for (const dir of runners) assert.ok(!scope("packages/service-host/src/index.ts").includes(dir), dir);
});

test("the real workspace's undeclared reach is found: app-setup builds cli's bin by path", () => {
  const ws = readWorkspace(repoRoot);
  assert.ok(ws.find((p) => p.dir === "packages/app-setup").reaches.includes("packages/cli"));
  assert.ok(classify(["packages/cli/src/bins/storytree.ts"], ws).dirs.includes("packages/app-setup"));
});

test("2.2 a change in the dev loop runs everything: its runner, scoper and gate decide how every test runs (ADR-0805 D4)", () => {
  const decision = classify(["packages/repo-checks/src/gate.mjs"], readWorkspace(repoRoot));
  assert.equal(decision.mode, "full");
  assert.match(decision.reason, /@storytree\/repo-checks/);
});

test("2.22 · a package under factory/plugins/ is a unit of pnpm test: a change to it, or to a package it depends on, runs its tests, by package and by import graph", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/library": { name: "@x/library", manifest: { exports: { ".": "./src/index.ts" } }, files: { "src/index.ts": "export const a = 1;\n", "src/a.test.ts": 'import "./index.js";\n' } },
      "packages/forest": { name: "@x/forest", files: { "src/d.test.ts": "" } },
      "factory/plugins/voice": { name: "@x/voice", deps: ["@x/library"], files: { "src/say.ts": "export const say = 1;\n", "src/say.test.ts": 'import { say } from "./say.js";\nimport { a } from "@x/library";\n' } },
    },
  });
  const ws = readWorkspace(root);
  const own = "factory/plugins/voice/src/say.ts";
  const under = "packages/library/src/index.ts";
  const units = (changed) => planRun({ root, workspace: ws, decision: classify([changed], ws) }).units;

  assert.deepEqual(units(own), ["factory/plugins/voice"]);
  assert.deepEqual(units(under), ["factory/plugins/voice", "packages/library"]);

  const graph = readImportGraph(root, ws);
  const itself = classifyGraph([own], ws, graph);
  assert.equal(itself.mode, "graph", itself.reason);
  assert.deepEqual(itself.select, { "factory/plugins/voice": ["factory/plugins/voice/src/say.test.ts"] });
  const through = classifyGraph([under], ws, graph);
  assert.equal(through.mode, "graph", through.reason);
  assert.deepEqual(through.select["factory/plugins/voice"], ["factory/plugins/voice/src/say.test.ts"]);
});

test("2.22 · WORKSPACE_ROOTS and inWorkspace name the workspace's folders, factory/plugins among them and nothing else of factory/", () => {
  assert.deepEqual(scope.WORKSPACE_ROOTS, ["packages", "apps", "factory/plugins"]);
  const files = ["packages/a/src/x.ts", "apps/desktop/x.mjs", "factory/plugins/voice/src/x.ts", "factory/scripts/x.mjs", "factory/plugins-old/x.mjs", "docs/factory/plugins/x.mjs", "packages-old/x.mjs"];
  assert.deepEqual(files.filter((file) => scope.inWorkspace(file)), ["packages/a/src/x.ts", "apps/desktop/x.mjs", "factory/plugins/voice/src/x.ts"]);
});
