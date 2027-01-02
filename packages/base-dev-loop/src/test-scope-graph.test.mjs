import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import * as sourceText from "./source-text.mjs";
import * as graphScope from "./test-scope.mjs";
import { parseTestArgs, planRun, readWorkspace, scopeFor, scopeLine, TEST_USAGE, unitGlobs } from "./test-scope.mjs";
import { fixture, git, repoRoot, workspace, write } from "./testing/test-scope-fixtures.mjs";

const HARNESS = "packages/repo-checks/src/door/test.mjs";
const UP = "../../" + "../";

function api(name) {
  assert.equal(typeof graphScope[name], "function", `test-scope.mjs must export ${name}`);
  return graphScope[name];
}

function decider(root, harness) {
  const ws = readWorkspace(root);
  const graph = api("readImportGraph")(root, ws, harness === undefined ? {} : { harness });
  return (...files) => api("classifyGraph")(files, ws, graph);
}

function shape({ mode, dirs, select }) {
  return { mode, dirs, select };
}

test("2.9 · a change runs the test files whose transitive relative imports reach it, and the changed test files, each within its package; type-only imports reach nothing; the scope line says the import graph decided", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/a": {
        name: "@x/a",
        files: {
          "src/leaf.mjs": "export const leaf = 1;\n",
          "src/mid.mjs": 'export * from "./leaf.mjs";\n',
          "src/sibling.ts": "export const sibling = 1;\n",
          "src/deep.ts": 'import "./sibling.js";\n',
          "src/other.mjs": "",
          "src/one.test.mjs": 'import "./mid.mjs";\n',
          "src/two.test.mjs": 'import "./other.mjs";\n',
          "src/via-js.test.ts": 'import "./deep.js";\n',
          "src/typed.test.ts": 'import type { Leaf } from "./leaf.mjs";\nexport type { Leaf } from "./leaf.mjs";\n',
        },
      },
      "packages/b": { name: "@x/b", deps: ["@x/a"], files: { "src/b.test.mjs": 'import "../../a/src/mid.mjs";\n', "src/c.test.mjs": "" } },
    },
  });
  const decide = decider(root);
  const leaf = decide("packages/a/src/leaf.mjs");
  assert.deepEqual(shape(leaf), {
    mode: "graph",
    dirs: ["packages/a", "packages/b"],
    select: { "packages/a": ["packages/a/src/one.test.mjs"], "packages/b": ["packages/b/src/b.test.mjs"] },
  });
  assert.match(scopeLine(leaf), /^scope: graph — /);
  assert.match(scopeLine(leaf), /import graph/);
  assert.deepEqual(shape(decide("packages/a/src/sibling.ts")), {
    mode: "graph",
    dirs: ["packages/a"],
    select: { "packages/a": ["packages/a/src/via-js.test.ts"] },
  });
  assert.deepEqual(shape(decide("packages/a/src/two.test.mjs")), {
    mode: "graph",
    dirs: ["packages/a"],
    select: { "packages/a": ["packages/a/src/two.test.mjs"] },
  });
  assert.deepEqual(shape(decide("packages/a/src/leaf.mjs", "packages/a/src/two.test.mjs")).select["packages/a"], ["packages/a/src/one.test.mjs", "packages/a/src/two.test.mjs"]);
});

test("2.9 · a package specifier is followed through the target's exports (a string, import or default) and main, a #subpath through the package's own imports, and a literal import() or require(); a test that does not reach the changed file stays out, even in a package that depends on the changed one", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/lib": {
        name: "@x/lib",
        manifest: { exports: { ".": "./src/index.mjs", "./sub": { import: "./src/sub.mjs" }, "./dflt": { default: "./src/dflt.mjs" }, "./str": "./src/str.mjs" } },
        files: { "src/index.mjs": "", "src/sub.mjs": "", "src/dflt.mjs": "", "src/str.mjs": "", "src/lib.test.mjs": 'import "./index.mjs";\n' },
      },
      "packages/old": { name: "@x/old", manifest: { main: "./src/main.mjs" }, files: { "src/main.mjs": "", "src/own.test.mjs": "" } },
      "packages/app": {
        name: "@x/app",
        deps: ["@x/lib", "@x/old"],
        manifest: { imports: { "#parts/*": "./src/parts/*.mjs" } },
        files: {
          "src/parts/widget.mjs": "",
          "src/lazy.mjs": "",
          "src/cjs.cjs": "",
          "src/idx.test.mjs": 'import "@x/lib";\n',
          "src/sub.test.mjs": 'import "@x/lib/sub";\n',
          "src/dflt.test.mjs": 'import "@x/lib/dflt";\n',
          "src/str.test.mjs": 'import "@x/lib/str";\n',
          "src/old.test.mjs": 'import "@x/old";\n',
          "src/parts.test.mjs": 'import "#parts/widget";\n',
          "src/lazy.test.mjs": 'await import("./lazy.mjs");\n',
          "src/req.test.mjs": 'const x = require("./cjs.cjs");\n',
          "src/none.test.mjs": "",
        },
      },
    },
  });
  const decide = decider(root);
  const app = (file) => `packages/app/src/${file}`;
  const cases = [
    ["packages/lib/src/sub.mjs", { "packages/app": [app("sub.test.mjs")] }],
    ["packages/lib/src/dflt.mjs", { "packages/app": [app("dflt.test.mjs")] }],
    ["packages/lib/src/str.mjs", { "packages/app": [app("str.test.mjs")] }],
    ["packages/lib/src/index.mjs", { "packages/app": [app("idx.test.mjs")], "packages/lib": ["packages/lib/src/lib.test.mjs"] }],
    ["packages/old/src/main.mjs", { "packages/app": [app("old.test.mjs")] }],
    ["packages/app/src/parts/widget.mjs", { "packages/app": [app("parts.test.mjs")] }],
    ["packages/app/src/lazy.mjs", { "packages/app": [app("lazy.test.mjs")] }],
    ["packages/app/src/cjs.cjs", { "packages/app": [app("req.test.mjs")] }],
  ];
  for (const [file, select] of cases) {
    assert.deepEqual(shape(decide(file)), { mode: "graph", dirs: Object.keys(select).sort(), select }, file);
  }
});

test("2.9 · a wildcard in a package's imports or exports maps the text the star matched into the target, with the pattern's own text after the star kept out of it", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/lib": {
        name: "@x/lib",
        manifest: { exports: { "./feat/*.js": "./src/feat/*.mjs" } },
        files: { "src/feat/alpha.mjs": "", "src/feat/other.mjs": "" },
      },
      "packages/app": {
        name: "@x/app",
        deps: ["@x/lib"],
        manifest: { imports: { "#parts/*.js": "./src/parts/*.mjs" } },
        files: {
          "src/parts/x.mjs": "",
          "src/imp.test.mjs": 'import "#parts/x.js";\n',
          "src/exp.test.mjs": 'import "@x/lib/feat/alpha.js";\n',
        },
      },
    },
  });
  const decide = decider(root);
  const app = (file) => `packages/app/src/${file}`;
  const cases = [
    ["packages/app/src/parts/x.mjs", { "packages/app": [app("imp.test.mjs")] }],
    ["packages/lib/src/feat/alpha.mjs", { "packages/app": [app("exp.test.mjs")] }],
  ];
  for (const [file, select] of cases) {
    assert.deepEqual(shape(decide(file)), { mode: "graph", dirs: Object.keys(select).sort(), select }, file);
  }
});

test("2.9 · a wildcard target holding the star twice fills every star with the matched text, in a package's imports and in its exports", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/lib": {
        name: "@x/lib",
        manifest: { exports: { "./feat/*.js": "./src/*/feat/*.mjs" } },
        files: { "src/alpha/feat/alpha.mjs": "" },
      },
      "packages/app": {
        name: "@x/app",
        deps: ["@x/lib"],
        manifest: { imports: { "#parts/*.js": "./src/*/parts/*.mjs" } },
        files: {
          "src/x/parts/x.mjs": "",
          "src/imp.test.mjs": 'import "#parts/x.js";\n',
          "src/exp.test.mjs": 'import "@x/lib/feat/alpha.js";\n',
        },
      },
    },
  });
  const decide = decider(root);
  const app = (file) => `packages/app/src/${file}`;
  const cases = [
    ["packages/app/src/x/parts/x.mjs", { "packages/app": [app("imp.test.mjs")] }],
    ["packages/lib/src/alpha/feat/alpha.mjs", { "packages/app": [app("exp.test.mjs")] }],
  ];
  for (const [file, select] of cases) {
    assert.deepEqual(shape(decide(file)), { mode: "graph", dirs: Object.keys(select).sort(), select }, file);
  }
});

test("2.10 · a test whose closure holds a file with a non-literal import() or require() depends on that file's whole package, and the scope line names the file", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/dyn": {
        name: "@x/dyn",
        manifest: { exports: { ".": "./src/loader.mjs" } },
        files: { "src/loader.mjs": "export const load = (name) => import(name);\n", "src/plugins/p1.mjs": "", "src/p1.test.mjs": 'import "./plugins/p1.mjs";\n' },
      },
      "packages/req": {
        name: "@x/req",
        manifest: { exports: { ".": "./src/loader.cjs" } },
        files: { "src/loader.cjs": "module.exports = (name) => require(name);\n", "src/extra.cjs": "", "src/r.test.mjs": 'import "./extra.cjs";\n' },
      },
      "packages/app": { name: "@x/app", deps: ["@x/dyn", "@x/req"], files: { "src/app.test.mjs": 'import "@x/dyn";\nimport "@x/req";\n' } },
      "packages/other": { name: "@x/other", files: { "src/o.test.mjs": "" } },
    },
  });
  const decide = decider(root);
  const viaDyn = decide("packages/dyn/src/plugins/p1.mjs");
  assert.deepEqual(shape(viaDyn), {
    mode: "graph",
    dirs: ["packages/app", "packages/dyn"],
    select: { "packages/app": ["packages/app/src/app.test.mjs"], "packages/dyn": ["packages/dyn/src/p1.test.mjs"] },
  });
  assert.ok(scopeLine(viaDyn).includes("packages/dyn/src/loader.mjs"), scopeLine(viaDyn));
  const viaReq = decide("packages/req/src/extra.cjs");
  assert.deepEqual(shape(viaReq), {
    mode: "graph",
    dirs: ["packages/app", "packages/req"],
    select: { "packages/app": ["packages/app/src/app.test.mjs"], "packages/req": ["packages/req/src/r.test.mjs"] },
  });
  assert.ok(scopeLine(viaReq).includes("packages/req/src/loader.cjs"), scopeLine(viaReq));
});

test("2.10 · a changed file in a package that no test's graph holds (a .json, a .sql, or source no test imports) runs its whole package, and the scope line names it; a held file beside it does not narrow that", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/data": {
        name: "@x/data",
        files: {
          "src/a.mjs": "",
          "src/a.test.mjs": 'import "./a.mjs";\n',
          "src/b.test.mjs": "",
          "src/schema.sql": "select 1;\n",
          "src/config.json": "{}",
          "src/orphan.mjs": "",
        },
      },
      "packages/quiet": { name: "@x/quiet", files: { "src/q.test.mjs": "" } },
    },
  });
  const decide = decider(root);
  for (const file of ["packages/data/src/schema.sql", "packages/data/src/config.json", "packages/data/src/orphan.mjs"]) {
    const decision = decide(file);
    assert.deepEqual(shape(decision), { mode: "graph", dirs: ["packages/data"], select: {} }, file);
    assert.ok(scopeLine(decision).includes(file), scopeLine(decision));
  }
  assert.deepEqual(shape(decide("packages/data/src/a.mjs")), { mode: "graph", dirs: ["packages/data"], select: { "packages/data": ["packages/data/src/a.test.mjs"] } });
  assert.deepEqual(shape(decide("packages/data/src/a.mjs", "packages/data/src/schema.sql")), { mode: "graph", dirs: ["packages/data"], select: {} });
});

test("2.10 · a literal relative path one package's code names into another package's file is an edge: a test whose closure holds the naming file runs on a change to the named file or to what it imports", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/world": { name: "@x/world", files: { "src/coast.mjs": 'import "./shore.mjs";\n', "src/shore.mjs": "", "src/w.test.mjs": "" } },
      "packages/forest": {
        name: "@x/forest",
        files: { "src/look.mjs": 'export const entry = "../../world/src/coast.mjs";\n', "src/look.test.mjs": 'import "./look.mjs";\n', "src/other.test.mjs": "" },
      },
    },
  });
  const decide = decider(root);
  const expected = { mode: "graph", dirs: ["packages/forest"], select: { "packages/forest": ["packages/forest/src/look.test.mjs"] } };
  assert.deepEqual(shape(decide("packages/world/src/coast.mjs")), expected);
  assert.deepEqual(shape(decide("packages/world/src/shore.mjs")), expected);
});

test("2.11 · a change to a file the renderer bundles also runs every page-running package whole; a file it does not bundle runs only what imports it", (t) => {
  const kit = "../../../../apps/desktop/src/capture/index.ts";
  const root = workspace(t, {
    packages: {
      "packages/world": { name: "@x/world", manifest: { exports: { ".": "./src/planet.ts" } }, files: { "src/planet.ts": "" } },
      "packages/forest": {
        name: "@x/forest",
        deps: ["@x/world"],
        manifest: { exports: { ".": "./src/forest.ts" } },
        files: { "src/forest.ts": 'import "@x/world";\n', "src/forest.test.ts": 'import "./forest.ts";\n', "src/unrelated.test.ts": "" },
      },
      "packages/site": { name: "@x/site", files: { "src/site.ts": "", "src/site.test.ts": 'import "./site.ts";\n' } },
      "apps/desktop": {
        name: "@x/desktop",
        deps: ["@x/forest"],
        files: {
          "src/door/page.ts": 'import "@x/forest";\n',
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
          "testing/sheet/reopen.mjs": `import { withCapture as capture } from '${kit}';\n`,
          "src/reopen.test.ts": "await run('packages/reopen/testing/sheet/reopen.mjs', '--smoke');\n",
        },
      },
      "packages/core-user": { name: "@x/core-user", deps: ["@x/core"], files: { "src/u.test.ts": "" } },
      "packages/builder": {
        name: "@x/builder",
        files: {
          "testing/look/build.mjs": `import { buildCapture } from '${kit}';\n`,
          "src/build.test.ts": 'await run(path.join(pkg, "testing/look/build.mjs"));\n',
        },
      },
    },
  });
  const decide = decider(root);
  const bundled = { "packages/forest": ["packages/forest/src/forest.test.ts"] };
  for (const file of ["packages/forest/src/forest.ts", "packages/world/src/planet.ts"]) {
    const decision = decide(file);
    assert.deepEqual(shape(decision), { mode: "graph", dirs: ["packages/core", "packages/forest", "packages/reopen"], select: bundled }, file);
    assert.match(scopeLine(decision), /page/, file);
  }
  assert.deepEqual(shape(decide("packages/site/src/site.ts")), { mode: "graph", dirs: ["packages/site"], select: { "packages/site": ["packages/site/src/site.test.ts"] } });
});

test("2.11 · a change in the test harness's import closure, the lockfile, any package.json, or a file outside the workspace packages runs everything and says why; the root-dependency rule does not apply", (t) => {
  const root = workspace(t, {
    rootDeps: { "@x/lib": "workspace:*" },
    packages: {
      "packages/h": {
        name: "@x/h",
        files: { "src/test.mjs": 'import "@x/lib";\nimport "./runner.mjs";\n', "src/runner.mjs": 'import "../../deep/src/deep.mjs";\n', "src/h.test.mjs": "" },
      },
      "packages/lib": {
        name: "@x/lib",
        manifest: { exports: { ".": "./src/index.mjs" } },
        files: { "src/index.mjs": "", "src/sub.mjs": "", "src/lib.test.mjs": 'import "./sub.mjs";\n' },
      },
      "packages/deep": { name: "@x/deep", files: { "src/deep.mjs": "", "src/deep.test.mjs": "" } },
    },
  });
  const decide = decider(root, "packages/h/src/test.mjs");
  const wide = {
    "packages/h/src/test.mjs": /harness/,
    "packages/h/src/runner.mjs": /harness/,
    "packages/lib/src/index.mjs": /harness/,
    "packages/deep/src/deep.mjs": /harness/,
    "pnpm-lock.yaml": /lockfile/,
    "packages/lib/package.json": /package\.json/,
    "package.json": /package\.json/,
    "README.md": /README\.md/,
    "packages/gone/src/old.mjs": /packages\/gone\/src\/old\.mjs/,
  };
  for (const [file, reason] of Object.entries(wide)) {
    const decision = decide("packages/lib/src/sub.mjs", file);
    assert.equal(decision.mode, "full", file);
    assert.match(decision.reason, reason, file);
  }
  assert.deepEqual(shape(decide("packages/lib/src/sub.mjs")), { mode: "graph", dirs: ["packages/lib"], select: { "packages/lib": ["packages/lib/src/lib.test.mjs"] } });
});

test("2.11 · a file the harness reaches only through a literal import() of a relative path is scoped by the graph, not run everything", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/h": {
        name: "@x/h",
        files: { "src/test.mjs": 'await import("./lazy.mjs");\n', "src/lazy.mjs": "", "src/h.test.mjs": "" },
      },
    },
  });
  const lazy = decider(root, "packages/h/src/test.mjs")("packages/h/src/lazy.mjs");
  assert.equal(lazy.mode, "graph", lazy.reason);
  assert.deepEqual(lazy.dirs, ["packages/h"]);
});

test("2.11 · a file the harness reaches only through a literal import() call by package name is scoped by the graph, while a file it reaches by a static import still runs everything naming the harness; a test's own dynamic import still selects it", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/h": {
        name: "@x/h",
        deps: ["@x/parts"],
        files: {
          "src/test.mjs": 'import "./runner.mjs";\nimport "./static.mjs";\n',
          "src/runner.mjs": 'const parts = await import("@x/parts");\nconst lazy = await import("./lazy.mjs");\n',
          "src/static.mjs": "",
          "src/lazy.mjs": "",
          "src/h.test.mjs": "",
        },
      },
      "packages/parts": {
        name: "@x/parts",
        manifest: { exports: { ".": "./src/index.mjs" } },
        files: { "src/index.mjs": 'import "./deep.mjs";\n', "src/deep.mjs": "" },
      },
      "packages/app": { name: "@x/app", deps: ["@x/parts"], files: { "src/app.test.mjs": 'await import("@x/parts");\n' } },
    },
  });
  const decide = decider(root, "packages/h/src/test.mjs");
  const reached = decide("packages/parts/src/deep.mjs");
  assert.equal(reached.mode, "graph", reached.reason);
  assert.deepEqual(shape(reached), { mode: "graph", dirs: ["packages/app"], select: { "packages/app": ["packages/app/src/app.test.mjs"] } });
  const fixed = decide("packages/h/src/static.mjs");
  assert.equal(fixed.mode, "full");
  assert.match(fixed.reason, /harness/);
});

test("2.11 · a change under docs/ runs the packages whose code reads that path and nothing when none does, as 2.7 says", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/pages": { name: "@x/pages", files: { "src/page.test.ts": `const page = new URL("${UP}docs/hooks.md", import.meta.url);\n` } },
      "packages/other": { name: "@x/other", files: { "src/o.test.ts": "" } },
    },
  });
  write(root, "docs/hooks.md", "# hooks\n");
  const decide = decider(root);
  assert.deepEqual(shape(decide("docs/hooks.md")).dirs, ["packages/pages"]);
  const none = decide("docs/design.md");
  assert.equal(none.mode, "graph");
  assert.deepEqual(none.dirs, []);
  assert.match(scopeLine(none), /^scope: graph — nothing — /);
});

const GUIDANCE_UNREAD = ["CLAUDE.md", "AGENTS.md", ".codex/agents/x.toml", ".agents/skills/s/SKILL.md", ".claude/skills/unread/SKILL.md"];

function guidanceWorkspace(t) {
  const root = workspace(t, {
    packages: {
      "packages/reader": {
        name: "@x/reader",
        files: {
          "src/agents.test.ts": `const agent = new URL("${UP}.claude/agents/x.md", import.meta.url);\n`,
          "src/skills.test.ts": `const skill = new URL("${UP}.claude/skills/read/SKILL.md", import.meta.url);\n`,
          "src/plain.test.ts": "",
        },
      },
      "packages/other": { name: "@x/other", files: { "src/o.test.ts": "" } },
    },
  });
  write(root, ".claude/agents/x.md", "# x\n");
  write(root, ".claude/skills/read/SKILL.md", "# read\n");
  return root;
}

test("2.17 · import-graph scope: a change to only a .claude/agents file selects just the test file that reads it by a relative path, not its package whole and not everything", (t) => {
  const decision = decider(guidanceWorkspace(t))(".claude/agents/x.md");
  assert.notEqual(decision.mode, "full", decision.reason);
  assert.deepEqual(shape(decision), {
    mode: "graph",
    dirs: ["packages/reader"],
    select: { "packages/reader": ["packages/reader/src/agents.test.ts"] },
  });
});

test("2.17 · import-graph scope: a change to only CLAUDE.md, AGENTS.md, a .codex/agents file, an .agents/skills file or a .claude/skills file selects nothing, is not full, and the scope line says no test reads them", (t) => {
  const decide = decider(guidanceWorkspace(t));
  for (const file of GUIDANCE_UNREAD) {
    const decision = decide(file);
    assert.notEqual(decision.mode, "full", `${file}: ${decision.reason}`);
    assert.deepEqual(decision.dirs, [], file);
    assert.deepEqual(decision.select, {}, file);
    assert.match(decision.reason, /no test reads/, file);
  }
  const together = decide(...GUIDANCE_UNREAD);
  assert.equal(together.mode, "graph", together.reason);
  assert.deepEqual(together.dirs, []);
  assert.match(scopeLine(together), /^scope: graph — nothing — .*no test reads/);
});

test("2.17 · package scope: a guidance-only change selects the package whose code reads it, and one nothing reads selects no package; neither is full", (t) => {
  const root = guidanceWorkspace(t);
  const ws = readWorkspace(root);
  const read = api("classify")([".claude/agents/x.md"], ws);
  assert.equal(read.mode, "affected", read.reason);
  assert.deepEqual(read.dirs, ["packages/reader"]);
  const none = api("classify")(GUIDANCE_UNREAD, ws);
  assert.equal(none.mode, "affected", none.reason);
  assert.deepEqual(none.dirs, []);
  assert.match(scopeLine(none), /^scope: affected — nothing — .*no test reads/);
});

test("2.17 · a change to only a .claude/skills file a test reads selects that test file with import-graph scope and its package with package scope, not everything, and each scope line says that package reads it", (t) => {
  const root = guidanceWorkspace(t);
  const skill = ".claude/skills/read/SKILL.md";
  const graph = decider(root)(skill);
  assert.equal(graph.mode, "graph", graph.reason);
  assert.deepEqual(shape(graph), {
    mode: "graph",
    dirs: ["packages/reader"],
    select: { "packages/reader": ["packages/reader/src/skills.test.ts"] },
  });
  assert.match(scopeLine(graph), /^scope: graph — .*1 generated guidance files, read by packages\/reader/);
  const affected = api("classify")([skill], readWorkspace(root));
  assert.equal(affected.mode, "affected", affected.reason);
  assert.deepEqual(affected.dirs, ["packages/reader"]);
  assert.match(scopeLine(affected), /^scope: affected — .*1 generated guidance files, read by packages\/reader/);
});

test("2.17 · the real workspace: guidance changes select only the one test file that reads .claude/agents/librarian-curator.md, and CLAUDE.md alone selects nothing and is not full", () => {
  const ws = readWorkspace(repoRoot);
  const graph = api("readImportGraph")(repoRoot, ws, { harness: HARNESS });
  const decide = (...files) => api("classifyGraph")(files, ws, graph);
  const rounds = "packages/library/src/librarian/rounds/rounds.test.ts";
  const read = decide(".claude/agents/librarian-curator.md", "CLAUDE.md", "AGENTS.md");
  assert.equal(read.mode, "graph", read.reason);
  assert.deepEqual(shape(read), { mode: "graph", dirs: ["packages/library"], select: { "packages/library": [rounds] } });
  const alone = decide("CLAUDE.md");
  assert.equal(alone.mode, "graph", alone.reason);
  assert.deepEqual(alone.dirs, []);
  assert.deepEqual(alone.select, {});
});

function workflowWorkspace(t) {
  const root = workspace(t, {
    packages: {
      "packages/reader": {
        name: "@x/reader",
        files: {
          "src/relative.test.ts": `const flow = new URL("${UP}.github/workflows/x.yml", import.meta.url);\n`,
          "src/joined.test.ts": 'import path from "node:path";\nconst flow = path.join(process.cwd(), ".github/workflows/x.yml");\n',
          "src/segments.test.ts": 'import path from "node:path";\nconst flow = path.join(process.cwd(), ".github", "workflows", "x.yml");\n',
          "src/plain.test.ts": "",
        },
      },
      "packages/globber": {
        name: "@x/globber",
        files: {
          "src/lint.mjs": 'export const FLOWS = ".github/workflows/*.yml";\n',
          "src/lint.test.mjs": "",
          "src/more.test.mjs": "",
        },
      },
      "packages/other": { name: "@x/other", files: { "src/o.test.ts": "" } },
    },
  });
  write(root, ".github/workflows/x.yml", "name: x\n");
  write(root, ".github/workflows/lonely.yml", "name: lonely\n");
  write(root, ".github/secret-check-exemptions.txt", "");
  return root;
}

const WORKFLOW_READERS = ["packages/reader/src/joined.test.ts", "packages/reader/src/relative.test.ts", "packages/reader/src/segments.test.ts"];

test("2.20 · import-graph scope: a changed workflow file selects the test files that read it by a relative path, by a join with a literal .github/workflows path or with the .github, workflows and file segments, and the scope line names the workflow file and its readers; not the package whole, not full", (t) => {
  const decision = decider(workflowWorkspace(t))(".github/workflows/x.yml");
  assert.notEqual(decision.mode, "full", decision.reason);
  assert.equal(decision.mode, "graph", decision.reason);
  assert.ok(decision.dirs.includes("packages/reader"), decision.reason);
  assert.deepEqual([...decision.select["packages/reader"]].sort(), WORKFLOW_READERS);
  assert.match(scopeLine(decision), /^scope: graph — /);
  assert.match(decision.reason, /1 workflow file/);
  assert.match(decision.reason, /read by/);
  assert.match(decision.reason, /relative\.test\.ts|packages\/reader/);
});

test("2.20 · import-graph scope: a non-test source naming a literal .github/workflows/*.yml glob runs its package whole on a workflow change, with no test file narrowing it", (t) => {
  const decision = decider(workflowWorkspace(t))(".github/workflows/x.yml");
  assert.notEqual(decision.mode, "full", decision.reason);
  assert.ok(decision.dirs.includes("packages/globber"), decision.reason);
  assert.equal(decision.select["packages/globber"], undefined);
  assert.ok(!decision.dirs.includes("packages/other"), decision.reason);
  assert.match(decision.reason, /lint\.mjs|packages\/globber/);
});

test("2.20 · import-graph scope: a workflow file only a non-test glob reader names runs that reader's package whole, selects nothing of the other packages, is not full, and the scope line says it is read by that reader", (t) => {
  const decision = decider(workflowWorkspace(t))(".github/workflows/lonely.yml");
  assert.notEqual(decision.mode, "full", decision.reason);
  assert.equal(decision.mode, "graph", decision.reason);
  assert.deepEqual(shape(decision), { mode: "graph", dirs: ["packages/globber"], select: {} });
  assert.match(decision.reason, /1 workflow file/);
  assert.match(decision.reason, /read by .*(lint\.mjs|packages\/globber)/);
  assert.doesNotMatch(decision.reason, /no test reads/);
});

test("2.20 · import-graph scope: a workflow file with no reader at all selects nothing and the scope line says no test reads it", (t) => {
  const root = workspace(t, { packages: { "packages/quiet": { name: "@x/quiet", files: { "src/q.test.mjs": "" } } } });
  write(root, ".github/workflows/lonely.yml", "name: lonely\n");
  const decision = decider(root)(".github/workflows/lonely.yml");
  assert.equal(decision.mode, "graph", decision.reason);
  assert.deepEqual(decision.dirs, []);
  assert.deepEqual(decision.select, {});
  assert.match(scopeLine(decision), /^scope: graph — nothing — .*no test reads/);
});

test("2.20 · import-graph scope: a changed .github file outside workflows, and one beside a workflow change, still runs everything", (t) => {
  const decide = decider(workflowWorkspace(t));
  for (const files of [[".github/secret-check-exemptions.txt"], [".github/workflows/x.yml", ".github/secret-check-exemptions.txt"]]) {
    const decision = decide(...files);
    assert.equal(decision.mode, "full", files.join(" "));
    assert.match(decision.reason, /secret-check-exemptions\.txt/);
  }
});

test("2.20 · package scope: a workflow change selects the packages whose code reads it (a glob's too) and a workflow nothing reads selects no package; neither is full", (t) => {
  const ws = readWorkspace(workflowWorkspace(t));
  const read = api("classify")([".github/workflows/x.yml"], ws);
  assert.equal(read.mode, "affected", read.reason);
  assert.deepEqual([...read.dirs].sort(), ["packages/globber", "packages/reader"]);
  assert.match(read.reason, /1 workflow file/);
  assert.match(read.reason, /read by/);
  const root = workspace(t, { packages: { "packages/quiet": { name: "@x/quiet", files: { "src/q.test.mjs": "" } } } });
  write(root, ".github/workflows/lonely.yml", "name: lonely\n");
  const none = api("classify")([".github/workflows/lonely.yml"], readWorkspace(root));
  assert.equal(none.mode, "affected", none.reason);
  assert.deepEqual(none.dirs, []);
  assert.match(scopeLine(none), /^scope: affected — nothing — .*no test reads/);
});

test("2.20 · the real workspace: a change to captures-nightly.yml alone is not full and runs packages/repo-checks (its workflow-env.mjs names the .github/workflows/*.yml glob) without running every package", () => {
  const ws = readWorkspace(repoRoot);
  const graph = api("readImportGraph")(repoRoot, ws, { harness: HARNESS });
  const decision = api("classifyGraph")([".github/workflows/captures-nightly.yml"], ws, graph);
  assert.equal(decision.mode, "graph", decision.reason);
  assert.ok(decision.dirs.includes("packages/repo-checks"), decision.reason);
  assert.equal(decision.select["packages/repo-checks"], undefined);
  assert.ok(!decision.dirs.includes("packages/forest"), decision.reason);
  assert.ok(!decision.dirs.includes("packages/library"), decision.reason);
  assert.match(decision.reason, /1 workflow file/);
});

test("2.11 · the real workspace: a session-management test-file-only change selects just that file; a change to the renderer runs the page-running packages; a change to unit-run.mjs runs everything", () => {
  const ws = readWorkspace(repoRoot);
  const graph = api("readImportGraph")(repoRoot, ws, { harness: HARNESS });
  const decide = (file) => api("classifyGraph")([file], ws, graph);

  const testFile = "packages/session-management/src/fold/log-fold.test.ts";
  assert.deepEqual(shape(decide(testFile)), { mode: "graph", dirs: ["packages/session-management"], select: { "packages/session-management": [testFile] } });

  const pages = ws.filter((p) => p.runsPage).map((p) => p.dir);
  assert.ok(pages.length > 0);
  const renderer = decide("apps/desktop/src/door/page.ts");
  assert.equal(renderer.mode, "graph", renderer.reason);
  for (const dir of pages) {
    assert.ok(renderer.dirs.includes(dir), dir);
    assert.equal(renderer.select[dir], undefined, `${dir} runs whole`);
  }

  const loop = decide("packages/base-dev-loop/src/unit-run.mjs");
  assert.equal(loop.mode, "full");
  assert.match(loop.reason, /harness/);
});

test("2.11 · the real workspace: a library file the harness reaches only through gate.mjs's import() calls is scoped by the graph, not run everything", () => {
  const ws = readWorkspace(repoRoot);
  const graph = api("readImportGraph")(repoRoot, ws, { harness: HARNESS });
  const decision = api("classifyGraph")(["packages/library/src/work/in-flight/plan-hold.ts"], ws, graph);
  assert.equal(decision.mode, "graph", decision.reason);
  assert.doesNotMatch(decision.reason, /harness/);
});

test("2.16 · the real workspace: a change to agent-pool's health.mjs, launch.mjs or interface.mjs names none of the three as a widening, and a health.mjs or launch.mjs change does not run packages/cli", () => {
  const ws = readWorkspace(repoRoot);
  const graph = api("readImportGraph")(repoRoot, ws, { harness: HARNESS });
  const files = ["health", "launch", "interface"].map((name) => `packages/agent-pool/src/${name}.mjs`);
  for (const changed of files) {
    const decision = api("classifyGraph")([changed], ws, graph);
    assert.equal(decision.mode, "graph", decision.reason);
    for (const widening of files) {
      assert.ok(!decision.reason.includes(widening), `${changed} change names ${widening} as a widening: ${decision.reason}`);
    }
    if (changed.endsWith("/interface.mjs")) continue;
    assert.ok(!decision.dirs.includes("packages/cli"), `${changed} change runs packages/cli: ${decision.dirs.join(", ")}`);
  }
});

test("2.19 · the real workspace: a change to agent-pool's queue.mjs or interface.mjs names none of part-await.mjs, library-pilot.mjs, launch.ts or plugin-views.ts as a widening and does not run packages/forest", () => {
  const ws = readWorkspace(repoRoot);
  const graph = api("readImportGraph")(repoRoot, ws, { harness: HARNESS });
  const widenings = [
    "packages/repo-checks/src/lint/part-await.mjs",
    "packages/repo-checks/src/library-pilot/library-pilot.mjs",
    "packages/browser-pictures/src/browser/launch.ts",
    "apps/desktop/src/renderer/plugin-views.ts",
  ];
  for (const widening of widenings) {
    assert.ok(existsSync(path.join(repoRoot, widening)), `${widening} is named as never a widening, and is no file in the checkout`);
  }
  for (const changed of ["queue", "interface"].map((name) => `packages/agent-pool/src/${name}.mjs`)) {
    const decision = api("classifyGraph")([changed], ws, graph);
    assert.equal(decision.mode, "graph", decision.reason);
    for (const widening of widenings) {
      assert.ok(!decision.reason.includes(widening), `${changed} change names ${widening} as a widening: ${decision.reason}`);
    }
    assert.ok(!decision.dirs.includes("packages/forest"), `${changed} change runs packages/forest: ${decision.dirs.join(", ")}`);
  }
});

test("2.12 · --graph and --package each set their flag and together are refused naming both; the usage names --package", () => {
  assert.equal(parseTestArgs(["--graph"]).flags.graph, true);
  assert.equal(parseTestArgs(["--graph"]).refusal, undefined);
  assert.equal(parseTestArgs(["--package"]).flags.package, true);
  assert.equal(parseTestArgs(["--package"]).refusal, undefined);
  assert.ok(!parseTestArgs([]).flags.package);
  assert.ok(!parseTestArgs([]).flags.graph);
  assert.match(parseTestArgs(["--graph", "--package"]).refusal ?? "", /--graph.*--package|--package.*--graph/s);
  assert.match(parseTestArgs(["--package", "--graph"]).refusal ?? "", /--graph.*--package|--package.*--graph/s);
  assert.match(TEST_USAGE, /--package/);
});

test("2.12 · with no scope chosen the scope is the import graph; --package or STORYTREE_TEST_SCOPE=package chooses package scope, --graph or STORYTREE_TEST_SCOPE=graph the graph", () => {
  const choose = api("testScope");
  assert.equal(choose({ flags: {}, env: {} }), "graph");
  assert.equal(choose({ flags: { graph: false, package: false }, env: {} }), "graph");
  assert.equal(choose({ flags: { package: true }, env: {} }), "package");
  assert.equal(choose({ flags: {}, env: { STORYTREE_TEST_SCOPE: "package" } }), "package");
  assert.equal(choose({ flags: { graph: true }, env: {} }), "graph");
  assert.equal(choose({ flags: {}, env: { STORYTREE_TEST_SCOPE: "graph" } }), "graph");
});

test("2.12 · scopeFor decides by package when not asked for the graph and by the import graph when asked, reading the same git changes", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/site": { name: "@x/site", files: { "src/site.mjs": "", "src/a.test.mjs": 'import "./site.mjs";\n', "src/b.test.mjs": "" } },
    },
  });
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  write(root, "packages/site/src/b.test.mjs", "edited\n");
  const ws = readWorkspace(root);

  const byPackage = scopeFor(root, ws);
  assert.equal(byPackage.mode, "affected");
  assert.deepEqual(byPackage.dirs, ["packages/site"]);
  assert.equal(byPackage.select, undefined);
  assert.deepEqual(shape(scopeFor(root, ws, { graph: true })), { mode: "graph", dirs: ["packages/site"], select: { "packages/site": ["packages/site/src/b.test.mjs"] } });
});

test("2.2 · an origin/main that cannot be read runs everything in the import-graph scope too, saying so", (t) => {
  const root = workspace(t, {
    packages: { "packages/site": { name: "@x/site", files: { "src/site.mjs": "", "src/a.test.mjs": 'import "./site.mjs";\n' } } },
  });
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  const decision = scopeFor(root, readWorkspace(root), { graph: true });
  assert.equal(decision.mode, "full");
  assert.match(decision.reason, /origin\/main/);
});

test("2.12 · a graph decision runs its dirs and carries its selection, and --full, --only and --rerun-failed behave as without it", (t) => {
  const root = fixture(t);
  const ws = readWorkspace(root);
  const select = { "packages/forest": ["packages/forest/src/d.test.ts"] };
  const decision = { mode: "graph", dirs: ["packages/forest", "packages/library"], select, reason: "import graph" };

  const plan = planRun({ root, workspace: ws, decision });
  assert.deepEqual(plan.units, ["packages/forest", "packages/library"]);
  assert.equal(plan.decision.mode, "graph");
  assert.deepEqual(plan.decision.select, select);

  const full = planRun({ root, workspace: ws, decision, flags: { full: true } });
  assert.equal(full.decision.mode, "full");
  assert.equal(full.decision.select, undefined);
  assert.equal(full.units.length, 6);

  const only = planRun({ root, workspace: ws, decision, flags: { only: ["cli"] } });
  assert.equal(only.decision.mode, "only");
  assert.equal(only.decision.select, undefined);
  assert.deepEqual(only.units, ["packages/cli"]);

  const record = { units: { "packages/cli": "fail", "packages/library": "pass" } };
  const rerun = planRun({ root, workspace: ws, decision, flags: { rerunFailed: true }, record });
  assert.equal(rerun.decision.mode, "rerun-failed");
  assert.equal(rerun.decision.select, undefined);
  assert.deepEqual(rerun.units, ["packages/cli"]);

  assert.deepEqual(unitGlobs("packages/forest", { root, select }), ["packages/forest/src/d.test.ts"]);
  assert.deepEqual(unitGlobs("packages/library", { root, select }), ["packages/library/src/**/*.test.ts", "packages/library/src/**/*.test.mjs"]);
});

function branchOfTwoTests(t) {
  const marker = (name, imports) => `import { writeFileSync } from "node:fs";\n${imports}writeFileSync(new URL("../../../ran-${name}", import.meta.url), "");\n`;
  const root = workspace(t, {
    packages: {
      "packages/site": {
        name: "@x/site",
        files: { "src/site.mjs": "export const site = 1;\n", "src/a.test.mjs": marker("a", 'import "./site.mjs";\n'), "src/b.test.mjs": marker("b", "") },
      },
    },
  });
  write(root, ".gitignore", ".pgtest/\nran-*\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(root, "checkout", "-q", "-b", "work");
  write(root, "packages/site/src/site.mjs", "export const site = 2;\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "change the site");
  return root;
}

test("2.12 · pnpm test with no scope chosen prints the graph scope line and runs only the files that reach the change; --package or STORYTREE_TEST_SCOPE=package runs the whole affected package; --graph still chooses the graph", (t) => {
  const harness = pathToFileURL(fileURLToPath(new URL("./test.mjs", import.meta.url))).href;
  const run = (argv, extraEnv = {}) => {
    const root = branchOfTwoTests(t);
    const home = mkdtempSync(path.join(tmpdir(), "test-graph-run-"));
    t.after(() => removeTemp(home));
    const env = { ...process.env, STORYTREE_HOME: home, STORYTREE_TEST_PG_URL: "postgres://unused", ...extraEnv };
    for (const name of ["STORYTREE_TEST_PG_ADMIN_URL", "STORYTREE_HEAVY_LOCK_HOLDER", "NODE_TEST_CONTEXT"]) delete env[name];
    if (extraEnv.STORYTREE_TEST_SCOPE === undefined) delete env.STORYTREE_TEST_SCOPE;
    const entry = `const { testCommand } = await import(${JSON.stringify(harness)}); testCommand({ argv: ${JSON.stringify(argv)}, root: ${JSON.stringify(root)} });`;
    const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", entry], { cwd: repoRoot, env, encoding: "utf8", timeout: 120_000 });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 0, output);
    return { output, ran: ["a", "b"].filter((name) => existsSync(path.join(root, `ran-${name}`))) };
  };

  const byDefault = run([]);
  assert.match(byDefault.output, /^scope: graph — .*import graph/m, byDefault.output);
  assert.deepEqual(byDefault.ran, ["a"]);

  const flagged = run(["--package"]);
  assert.match(flagged.output, /^scope: affected /m, flagged.output);
  assert.deepEqual(flagged.ran, ["a", "b"]);

  const env = run([], { STORYTREE_TEST_SCOPE: "package" });
  assert.match(env.output, /^scope: affected /m, env.output);
  assert.deepEqual(env.ran, ["a", "b"]);

  const graph = run(["--graph"]);
  assert.match(graph.output, /^scope: graph — .*import graph/m, graph.output);
  assert.deepEqual(graph.ran, ["a"]);

  const envGraph = run([], { STORYTREE_TEST_SCOPE: "graph" });
  assert.match(envGraph.output, /^scope: graph — .*import graph/m, envGraph.output);
  assert.deepEqual(envGraph.ran, ["a"]);
});

test("2.14 · with no change against origin/main, import-graph scope selects no unit and its reason says no change was found", (t) => {
  const root = workspace(t, {
    packages: { "packages/site": { name: "@x/site", files: { "src/site.mjs": "", "src/a.test.mjs": 'import "./site.mjs";\n' } } },
  });
  const decision = decider(root)();
  assert.notEqual(decision.mode, "full");
  assert.deepEqual(decision.dirs, []);
  assert.match(decision.reason, /no change/);
  assert.match(scopeLine(decision), /^scope: \S+ — nothing — .*no change/);
  const plan = planRun({ root, workspace: readWorkspace(root), decision });
  assert.deepEqual(plan.units, []);
});

test("2.14 · pnpm test in a checkout with no change against origin/main prints a scope line saying nothing runs and units: none, runs no unit, starts no Postgres and exits 0, by default and by package", (t) => {
  const harness = pathToFileURL(fileURLToPath(new URL("./test.mjs", import.meta.url))).href;
  const run = (argv) => {
    const root = branchOfTwoTests(t);
    git(root, "checkout", "-q", "main");
    const home = mkdtempSync(path.join(tmpdir(), "test-nochange-run-"));
    t.after(() => removeTemp(home));
    const env = { ...process.env, STORYTREE_HOME: home };
    for (const name of ["STORYTREE_TEST_PG_URL", "STORYTREE_TEST_PG_ADMIN_URL", "STORYTREE_HEAVY_LOCK_HOLDER", "STORYTREE_TEST_SCOPE", "NODE_TEST_CONTEXT"]) delete env[name];
    const entry = `const { testCommand } = await import(${JSON.stringify(harness)}); testCommand({ argv: ${JSON.stringify(argv)}, root: ${JSON.stringify(root)} });`;
    const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", entry], { cwd: repoRoot, env, encoding: "utf8", timeout: 120_000 });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 0, output);
    assert.match(output, /^scope: \S+ — nothing — .*no change/m, output);
    assert.match(output, /^units: none$/m, output);
    assert.deepEqual(["a", "b"].filter((name) => existsSync(path.join(root, `ran-${name}`))), [], output);
    assert.equal(existsSync(path.join(root, ".pgtest/data")), false, "no Postgres data directory was made");
  };
  run([]);
  run(["--package"]);
});

function ciTestStepLine() {
  const lines = readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8").split("\n");
  const start = lines.findIndex((line) => /^\s*- run: pnpm run test\b/.test(line));
  assert.ok(start >= 0, "ci.yml has a `pnpm run test` step");
  return { lines, start };
}

function ciTestStepFlags(event) {
  const { lines, start } = ciTestStepLine();
  const command = lines[start].replace(/^\s*- run:\s*/, "");
  const expressions = (text) => text.replace(/\$\{\{([^}]*)\}\}/g, (_, raw) => {
    const body = raw.trim();
    const ternary = body.match(/^github\.event_name\s*(==|!=)\s*'(\w+)'\s*&&\s*'([^']*)'\s*\|\|\s*'([^']*)'$/);
    if (ternary === null) return "";
    const [, operator, named, then, otherwise] = ternary;
    return (operator === "==") === (event === named) ? then : otherwise;
  });
  return expressions(command).split(/\s+/).filter((word) => word.startsWith("--") && !word.startsWith("--shard"));
}

function ciTestStepScope(event) {
  const lines = readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8").split("\n");
  const start = lines.findIndex((line) => /^\s*- run: pnpm run test\b/.test(line));
  assert.ok(start >= 0, "ci.yml has a `pnpm run test` step");
  const indent = lines[start].match(/^\s*/)[0].length;
  const step = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== "" && line.match(/^\s*/)[0].length <= indent) break;
    step.push(line);
  }
  const entry = step.find((line) => /^\s*STORYTREE_TEST_SCOPE:/.test(line));
  if (entry === undefined) return "";
  const value = entry.replace(/^\s*STORYTREE_TEST_SCOPE:\s*/, "").trim();
  const ternary = value.match(/^\$\{\{\s*github\.event_name\s*(==|!=)\s*'(\w+)'\s*&&\s*'(\w*)'\s*\|\|\s*'(\w*)'\s*\}\}$/);
  if (ternary === null) return value.replace(/^['"]|['"]$/g, "");
  const [, operator, named, then, otherwise] = ternary;
  return (operator === "==") === (event === named) ? then : otherwise;
}

test("2.13 · CI's test step takes the graph scope (or the default) for a pull request and package scope for the merge group and the push to main", () => {
  assert.ok(["graph", ""].includes(ciTestStepScope("pull_request")), ciTestStepScope("pull_request"));
  assert.equal(ciTestStepScope("merge_group"), "package");
  assert.equal(ciTestStepScope("push"), "package");
});

test("2.13 · CI's test step asks for everything (--full) on the push to main, and for a pull request and the merge group it does not", () => {
  assert.ok(ciTestStepFlags("push").includes("--full"), `push: ${ciTestStepFlags("push")}`);
  assert.ok(!ciTestStepFlags("pull_request").includes("--full"), `pull_request: ${ciTestStepFlags("pull_request")}`);
  assert.ok(!ciTestStepFlags("merge_group").includes("--full"), `merge_group: ${ciTestStepFlags("merge_group")}`);
});

test("2.15 · a template-string path no import(), require() or new URL() takes widens no run to its package, while a new URL() on such a template still widens it", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/subpath": {
        name: "@x/subpath",
        manifest: { exports: { ".": "./src/lookup.mjs" } },
        files: { "src/lookup.mjs": "export const entry = (name) => `./${name}`;\n", "src/plugins/p1.mjs": "", "src/p1.test.mjs": 'import "./plugins/p1.mjs";\n' },
      },
      "packages/asset": {
        name: "@x/asset",
        manifest: { exports: { ".": "./src/assets.mjs" } },
        files: {
          "src/assets.mjs": "export const find = (name) => new URL(`./${name}`, import.meta.url);\n",
          "src/data/a1.mjs": "",
          "src/a1.test.mjs": 'import "./data/a1.mjs";\n',
        },
      },
      "packages/app": { name: "@x/app", deps: ["@x/subpath", "@x/asset"], files: { "src/app.test.mjs": 'import "@x/subpath";\nimport "@x/asset";\n' } },
    },
  });
  const decide = decider(root);
  const template = decide("packages/subpath/src/plugins/p1.mjs");
  assert.deepEqual(shape(template), { mode: "graph", dirs: ["packages/subpath"], select: { "packages/subpath": ["packages/subpath/src/p1.test.mjs"] } });
  assert.ok(!scopeLine(template).includes("packages/subpath/src/lookup.mjs"), scopeLine(template));
  const url = decide("packages/asset/src/data/a1.mjs");
  assert.deepEqual(shape(url), {
    mode: "graph",
    dirs: ["packages/app", "packages/asset"],
    select: { "packages/app": ["packages/app/src/app.test.mjs"], "packages/asset": ["packages/asset/src/a1.test.mjs"] },
  });
  assert.ok(scopeLine(url).includes("packages/asset/src/assets.mjs"), scopeLine(url));
});

function readerWorkspace(t, files) {
  return workspace(t, {
    packages: {
      "packages/reader": {
        name: "@x/reader",
        files: {
          ...files,
          "src/other.mjs": "",
          "src/reader.test.mjs": 'import "./reader.mjs";\n',
          "src/other.test.mjs": 'import "./other.mjs";\n',
        },
      },
    },
  });
}

function launchWorkspace(t, launch, views) {
  return workspace(t, {
    packages: {
      "packages/browser-pictures": {
        name: "@x/browser-pictures",
        files: {
          "src/browser/launch.ts": launch,
          "src/other.ts": "export const other = 1;\n",
          "src/launch.test.ts": 'import "./browser/launch.js";\n',
          "src/other.test.ts": 'import "./other.js";\n',
        },
      },
      "apps/desktop": {
        name: "@x/desktop",
        files: {
          "src/renderer/plugin-views.ts": views,
          "src/other.ts": "export const other = 1;\n",
          "src/views.test.ts": 'import "./renderer/plugin-views.js";\n',
          "src/other.test.ts": 'import "./other.js";\n',
        },
      },
    },
  });
}

const OTHER_ONLY = { mode: "graph", dirs: ["packages/reader"], select: { "packages/reader": ["packages/reader/src/other.test.mjs"] } };
const LAUNCH = "export const load = (machine) => import(launchPlan(machine).module);\n";
const VIEWS = "export const load = async (url) => await import(url);\n";

test("2.18 · a file whose only import( text sits inside a quoted string's literal widens nothing, and a real non-literal import(name) beside that string still widens its package", (t) => {
  const quoted = decider(readerWorkspace(t, { "src/reader.mjs": "export const doc = 'await import(url);';\nexport const other = \"require(path)\";\n" }))("packages/reader/src/other.mjs");
  assert.deepEqual(shape(quoted), OTHER_ONLY, quoted.reason);
  assert.ok(!scopeLine(quoted).includes("packages/reader/src/reader.mjs"), scopeLine(quoted));
  const beside = decider(readerWorkspace(t, { "src/reader.mjs": "export const doc = 'await import(url);';\nexport const load = (name) => import(name);\n" }))("packages/reader/src/other.mjs");
  assert.deepEqual(beside.select["packages/reader"], ["packages/reader/src/other.test.mjs", "packages/reader/src/reader.test.mjs"]);
  assert.ok(scopeLine(beside).includes("packages/reader/src/reader.mjs"), scopeLine(beside));
});

test("2.18 · a file whose only import( text sits in a template literal's literal part, with a ${...} right after it, widens nothing", (t) => {
  const template = decider(readerWorkspace(t, { "src/reader.mjs": "export const note = (chain) => `reaches it by static import (${chain})`;\n" }))("packages/reader/src/other.mjs");
  assert.deepEqual(shape(template), OTHER_ONLY, template.reason);
  assert.ok(!scopeLine(template).includes("packages/reader/src/reader.mjs"), scopeLine(template));
  const inside = decider(readerWorkspace(t, { "src/reader.mjs": "export const load = (name) => `${import(name)}`;\n" }))("packages/reader/src/other.mjs");
  assert.deepEqual(inside.select["packages/reader"], ["packages/reader/src/other.test.mjs", "packages/reader/src/reader.test.mjs"]);
});

test("2.18 · unreadableImport reads import( and require( text outside literals as unreadable and the same text inside a string or template literal as not", () => {
  const unreadableImport = sourceText.unreadableImport;
  assert.equal(typeof unreadableImport, "function", "source-text.mjs must export unreadableImport");
  assert.equal(unreadableImport("const doc = 'await import(url)';", "a.mjs"), false);
  assert.equal(unreadableImport("const doc = `static import (${chain})`;", "a.mjs"), false);
  assert.equal(unreadableImport("const m = await import(name);", "a.mjs"), true);
  assert.equal(unreadableImport("const m = require(name);", "a.cjs"), true);
  assert.equal(unreadableImport("const m = import('./x.mjs');", "a.mjs"), false);
});

test("2.18 · a file whose only new URL(`./${x}` text sits inside a double- or single-quoted string widens nothing", (t) => {
  const quoted = decider(readerWorkspace(t, { "src/reader.mjs": "export const a = \"new URL(`./${x}`, import.meta.url)\";\nexport const b = 'new URL(`./${x}`, import.meta.url)';\n" }))("packages/reader/src/other.mjs");
  assert.deepEqual(shape(quoted), OTHER_ONLY, quoted.reason);
  assert.ok(!scopeLine(quoted).includes("packages/reader/src/reader.mjs"), scopeLine(quoted));
});

test("2.10 · a real new URL(`./${x}`, import.meta.url) beside a quoted string holding the same text still widens its package", (t) => {
  const beside = decider(readerWorkspace(t, { "src/reader.mjs": "export const doc = 'new URL(`./${x}`, import.meta.url)';\nexport const find = (x) => new URL(`./${x}`, import.meta.url);\n" }))("packages/reader/src/other.mjs");
  assert.deepEqual(beside.select["packages/reader"], ["packages/reader/src/other.test.mjs", "packages/reader/src/reader.test.mjs"], beside.reason);
  assert.ok(scopeLine(beside).includes("packages/reader/src/reader.mjs"), scopeLine(beside));
});

test("2.18 · unreadableImport is false for new URL(`./${x}` text held in a double- or single-quoted string and true for the same text as code", () => {
  const unreadableImport = sourceText.unreadableImport;
  assert.equal(typeof unreadableImport, "function", "source-text.mjs must export unreadableImport");
  assert.equal(unreadableImport("const a = \"new URL(`./${x}`, import.meta.url)\";", "a.mjs"), false);
  assert.equal(unreadableImport("const a = 'new URL(`./${x}`, import.meta.url)';", "a.mjs"), false);
  assert.equal(unreadableImport("const a = new URL(`./${x}`, import.meta.url);", "a.mjs"), true);
});

test("2.18 · withoutComments keeps a template's final literal part and its closing backtick in plain mode, and keeps only the closing backtick in blank mode", () => {
  const withoutComments = sourceText.withoutComments;
  assert.equal(typeof withoutComments, "function", "source-text.mjs must export withoutComments");
  assert.equal(withoutComments("const at = `./dep.mjs`;"), "const at = `./dep.mjs`;");
  assert.equal(withoutComments("const at = `./dep.mjs`;", { blankLiterals: true }), "const at = ``;");
  assert.equal(withoutComments("const at = `a${b}./c.mjs`;"), "const at = `a${b}./c.mjs`;");
  assert.equal(withoutComments("const at = `a${b}./c.mjs`;", { blankLiterals: true }), "const at = `${b}`;");
});

test("2.18 · the named outside-workspace calls in Browser pictures' launch.ts and apps/desktop's plugin-views.ts widen nothing", (t) => {
  const decide = decider(launchWorkspace(t, LAUNCH, VIEWS));
  for (const [dir, named] of [["packages/browser-pictures", "packages/browser-pictures/src/browser/launch.ts"], ["apps/desktop", "apps/desktop/src/renderer/plugin-views.ts"]]) {
    const decision = decide(`${dir}/src/other.ts`);
    assert.deepEqual(shape(decision), { mode: "graph", dirs: [dir], select: { [dir]: [`${dir}/src/other.test.ts`] } }, decision.reason);
    assert.ok(!scopeLine(decision).includes(named), scopeLine(decision));
  }
});

test("2.18 · unreadableImport is false for the named call text at its own path and true for the same call at another path or beside a second non-literal import", () => {
  const unreadableImport = sourceText.unreadableImport;
  assert.equal(typeof unreadableImport, "function", "source-text.mjs must export unreadableImport");
  assert.equal(unreadableImport(LAUNCH, "packages/browser-pictures/src/browser/launch.ts"), false);
  assert.equal(unreadableImport(VIEWS, "apps/desktop/src/renderer/plugin-views.ts"), false);
  assert.equal(unreadableImport(LAUNCH, "packages/browser-pictures/src/browser/other.ts"), true);
  assert.equal(unreadableImport(VIEWS, "packages/browser-pictures/src/browser/launch.ts"), true);
  assert.equal(unreadableImport(`${LAUNCH}export const more = (x) => import(other);\n`, "packages/browser-pictures/src/browser/launch.ts"), true);
});

test("2.18 · a named outside-workspace call beside a second non-literal import in the same file still widens that file's package", (t) => {
  const launch = decider(launchWorkspace(t, `${LAUNCH}export const more = (x) => import(other);\n`, VIEWS))("packages/browser-pictures/src/other.ts");
  assert.deepEqual(launch.select["packages/browser-pictures"], ["packages/browser-pictures/src/launch.test.ts", "packages/browser-pictures/src/other.test.ts"], launch.reason);
  assert.ok(scopeLine(launch).includes("packages/browser-pictures/src/browser/launch.ts"), scopeLine(launch));
  const views = decider(launchWorkspace(t, LAUNCH, `${VIEWS}export const more = (x) => import(other);\n`))("apps/desktop/src/other.ts");
  assert.deepEqual(views.select["apps/desktop"], ["apps/desktop/src/other.test.ts", "apps/desktop/src/views.test.ts"], views.reason);
  assert.ok(scopeLine(views).includes("apps/desktop/src/renderer/plugin-views.ts"), scopeLine(views));
});

const inDesktop = (...parts) => ["apps", "desktop", "src", ...parts].join("/");
const INDEX = "packages/lib/src/index.mjs";
const BOTH = 'export { a } from "./a.mjs";\nexport { b } from "./b.mjs";\n';
const ONLY_A = 'export { a } from "./a.mjs";\n';
const REACHING = ["packages/lib/src/b.test.mjs", "packages/lib/src/ns.test.mjs"];

function reexportRoot(t, index) {
  return workspace(t, {
    packages: {
      "packages/lib": {
        name: "@x/lib",
        files: {
          "src/index.mjs": index,
          "src/a.mjs": "export const a = 1;\n",
          "src/b.mjs": "export const b = 2;\n",
          "src/c.mjs": "export const c = 3;\n",
          "src/a.test.mjs": 'import { a } from "./index.mjs";\nvoid a;\n',
          "src/b.test.mjs": 'import { b } from "./index.mjs";\nvoid b;\n',
          "src/ns.test.mjs": 'import * as all from "./index.mjs";\nvoid all;\n',
          "src/none.test.mjs": 'import "./a.mjs";\n',
        },
      },
    },
  });
}

function decideWith(root, before) {
  const ws = readWorkspace(root);
  const graph = api("readImportGraph")(root, ws);
  return api("classifyGraph")([INDEX], ws, graph, before === undefined ? undefined : { before });
}

test("2.21 · a re-export-only file with a name added, removed or re-pointed runs only the tests whose closures import that name or read the file whole, and the scope line names the file and the name", (t) => {
  const cases = [
    ["added", BOTH, ONLY_A],
    ["removed", ONLY_A, BOTH],
    ["re-pointed", BOTH, 'export { a } from "./a.mjs";\nexport { b } from "./c.mjs";\n'],
  ];
  for (const [what, now, then] of cases) {
    const decision = decideWith(reexportRoot(t, now), (file) => (file === INDEX ? then : undefined));
    assert.deepEqual(shape(decision), { mode: "graph", dirs: ["packages/lib"], select: { "packages/lib": REACHING } }, `${what}: ${decision.reason}`);
    assert.match(scopeLine(decision), /packages\/lib\/src\/index\.mjs.*\bb\b/, what);
  }
});

test("2.21 · a changed file that is not re-export-only now or at the merge base, has no changed name, or is new at the merge base is decided as with no merge-base text", (t) => {
  const everyone = ["packages/lib/src/a.test.mjs", "packages/lib/src/b.test.mjs", "packages/lib/src/ns.test.mjs"];
  const cases = [
    ["a local declaration now", `${BOTH}export const local = 1;\n`, ONLY_A],
    ["a local declaration at the merge base", BOTH, `${ONLY_A}export const b = 1;\n`],
    ["an export * now", `export * from "./a.mjs";\nexport { b } from "./b.mjs";\n`, 'export * from "./a.mjs";\n'],
    ["only a type-only export changed", `${BOTH}export type { T } from "./a.mjs";\n`, BOTH],
    ["a file new at the merge base", BOTH, undefined],
  ];
  for (const [what, now, then] of cases) {
    const root = reexportRoot(t, now);
    const plain = decideWith(root);
    assert.deepEqual(plain.select["packages/lib"], everyone, what);
    const decision = decideWith(root, () => then);
    assert.deepEqual(decision, plain, what);
  }
});

test("2.21 · a re-export-only file the renderer's bundle holds runs the page-running packages whole when a name changes, and one it does not hold runs only the tests reaching the name", (t) => {
  const root = workspace(t, {
    packages: {
      "apps/desktop": {
        name: "@x/desktop",
        files: { "src/door/page.ts": 'import "../../../../packages/forest/src/forest.ts";\n' },
      },
      "packages/forest": {
        name: "@x/forest",
        files: {
          "src/forest.ts": 'export { x } from "./x.ts";\n',
          "src/x.ts": "export const x = 1;\n",
          "src/extra.ts": 'export { y } from "./y.ts";\nexport { z } from "./z.ts";\n',
          "src/y.ts": "export const y = 1;\n",
          "src/z.ts": "export const z = 1;\n",
          "src/x.test.ts": 'import { x } from "./forest.ts";\nvoid x;\n',
          "src/y.test.ts": 'import { y } from "./extra.ts";\nvoid y;\n',
          "src/z.test.ts": 'import { z } from "./extra.ts";\nvoid z;\n',
        },
      },
      "packages/core": {
        name: "@x/core",
        files: { "src/page.test.ts": `import { launch } from "${UP}apps/desktop/src/capture/index.js";\nvoid launch;\n`, "src/other.test.ts": "" },
      },
    },
  });
  const ws = readWorkspace(root);
  assert.equal(ws.find((p) => p.dir === "packages/core").runsPage, true);
  const graph = api("readImportGraph")(root, ws);
  const before = (file) => (file === "packages/forest/src/forest.ts" ? "" : file === "packages/forest/src/extra.ts" ? 'export { z } from "./z.ts";\n' : undefined);
  const bundled = api("classifyGraph")(["packages/forest/src/forest.ts"], ws, graph, { before });
  assert.deepEqual(shape(bundled), { mode: "graph", dirs: ["packages/core", "packages/forest"], select: { "packages/forest": ["packages/forest/src/x.test.ts"] } }, bundled.reason);
  const unbundled = api("classifyGraph")(["packages/forest/src/extra.ts"], ws, graph, { before });
  assert.deepEqual(shape(unbundled), { mode: "graph", dirs: ["packages/forest"], select: { "packages/forest": ["packages/forest/src/y.test.ts"] } }, unbundled.reason);
  assert.match(scopeLine(unbundled), /packages\/forest\/src\/extra\.ts.*\by\b/);
});

test("2.21 · readWorkspace keeps the files the renderer's bundle holds as a Set beside the renderer's packages", () => {
  const ws = readWorkspace(repoRoot);
  assert.ok(ws.bundled instanceof Set, "ws.bundled must be a Set of repo-relative files");
  assert.ok(ws.bundled.has(inDesktop("door", "page.ts")));
  assert.ok(!ws.bundled.has(inDesktop("capture", "index.ts")));
});

test("2.21 · the real workspace: the capture index losing refreshSeedLayouts at the merge base runs the test reading the index whole the door test whose closure is widened to a script importing the name and, in the two plugins, exactly the tests whose closures hold the dev loop's script that imports the index, no package whole, not packages/cli, and the scope line names the file and the name", () => {
  const index = inDesktop("capture", "index.ts");
  const now = readFileSync(path.join(repoRoot, ...index.split("/")), "utf8");
  const then = now.split("\n").filter((line) => !line.startsWith("export { refreshSeedLayouts }")).join("\n");
  assert.notEqual(then, now);
  const ws = readWorkspace(repoRoot);
  const graph = api("readImportGraph")(repoRoot, ws, { harness: HARNESS });
  const decision = api("classifyGraph")([index], ws, graph, { before: (file) => (file === index ? then : undefined) });
  assert.equal(decision.mode, "graph", decision.reason);
  assert.ok(!decision.dirs.includes("packages/cli"), decision.dirs.join(", "));
  for (const dir of decision.dirs) assert.notEqual(decision.select[dir], undefined, `${dir} runs whole: ${decision.reason}`);
  const door = "packages/forest/src/door/door.test.ts";
  const [runner, devLoop] = ["factory/plugins/micks-agent-runner", "factory/plugins/micks-dev-loop"];
  const { [runner]: ofRunner, [devLoop]: ofDevLoop, ...packages } = decision.select;
  assert.deepEqual(packages, { "apps/desktop": [inDesktop("capture", "runner.test.ts")], "packages/forest": [door] });
  assert.deepEqual(decision.dirs, ["apps/desktop", runner, devLoop, "packages/forest"]);
  const importer = `${devLoop}/src/desktop-lag.mjs`;
  const holding = (dir) => graph.tests.filter((test) => test.dir === dir && test.nodes.has(importer)).map((test) => test.file).sort();
  assert.deepEqual([...ofDevLoop].sort(), holding(devLoop));
  assert.deepEqual([...ofRunner].sort(), holding(runner));
  assert.ok(ofDevLoop.includes(`${devLoop}/src/desktop-lag.test.mjs`) && !ofDevLoop.includes(`${devLoop}/src/repo-carry.test.mjs`), ofDevLoop.join(", "));
  assert.ok(ofRunner.includes(`${runner}/src/health.test.mjs`) && !ofRunner.includes(`${runner}/src/sweep.test.mjs`), ofRunner.join(", "));
  assert.ok(scopeLine(decision).includes(index) && scopeLine(decision).includes("refreshSeedLayouts"), decision.reason);
});

test("2.21 · scopeFor reads the merge base's text of a changed file: a named re-export added on the branch selects only the importer of the new name", (t) => {
  const root = reexportRoot(t, ONLY_A);
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  write(root, INDEX, BOTH);
  const decision = scopeFor(root, readWorkspace(root), { graph: true });
  assert.deepEqual(shape(decision), { mode: "graph", dirs: ["packages/lib"], select: { "packages/lib": REACHING } }, decision.reason);
  assert.match(scopeLine(decision), /packages\/lib\/src\/index\.mjs.*\bb\b/);
});

test("2.21 · a test whose closure is widened to its package is selected when a file in the package imports the changed name from the file, and a test naming the file's folder by a literal path still holds the change, while a test reaching only the package root by its name is not selected", (t) => {
  const folder = "packages/lib/src/idx";
  const root = workspace(t, {
    packages: {
      "packages/lib": {
        name: "@x/lib",
        files: {
          "src/idx/index.mjs": BOTH,
          "src/idx/a.mjs": "export const a = 1;\n",
          "src/idx/b.mjs": "export const b = 2;\n",
          "src/tool.mjs": 'import { b } from "./idx/index.mjs";\nvoid b;\n',
          "src/a.test.mjs": 'import { a } from "./idx/index.mjs";\nvoid a;\n',
          "src/b.test.mjs": 'import { b } from "./idx/index.mjs";\nvoid b;\n',
          "src/folder.test.mjs": 'import "./idx";\n',
          "src/widened.test.mjs": "const name = process.env.PICK;\nawait import(name);\n",
        },
      },
      "packages/user": { name: "@x/user", deps: ["@x/lib"], files: { "src/bare.test.mjs": 'import "@x/lib";\n' } },
    },
  });
  const ws = readWorkspace(root);
  const graph = api("readImportGraph")(root, ws);
  const file = `${folder}/index.mjs`;
  const decision = api("classifyGraph")([file], ws, graph, { before: (at) => (at === file ? ONLY_A : undefined) });
  const chosen = ["b", "folder", "widened"].map((name) => `packages/lib/src/${name}.test.mjs`);
  assert.deepEqual(shape(decision), { mode: "graph", dirs: ["packages/lib"], select: { "packages/lib": chosen } }, decision.reason);
});
