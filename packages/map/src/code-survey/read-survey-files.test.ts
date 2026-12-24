import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import type { AnnotatedTree } from "@storytree/library";

import { codeSurveyReader, readCodeSurvey } from "./read-survey.js";
import { focusProject } from "../read.js";
import * as packageFoldersOf from "./package-of.js";

const tree = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }] }] } as unknown as AnnotatedTree;

test("8.1, 8.5 Constructor stories survey alongside ordinary stories and storytree's package aliases, which a user's story of the same title does not take, and a factory plugin's story is surveyed from its plugin's package whatever its title", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-titles-"));
  const fixtures = [["story-shop", "Shop", "shop"], ["story_f9fb5136c28f", "The command line", "cli"],
    ["story_6def59292b78", "Context", "project-and-caller"],
    ["story_73dad81ba7a7", "Code map", "map"], ["story_deee4230348c", "Map view", "forest"], ["story_d754d997f22a", "Knowledge graph", "knowledge-core"],
    ["story_7722ddb5461e", "Work board", "arc-surface"], ["story_a93c6fb1a257", "Desktop app", "app"], ["story_b91056a06337", "Setup", "app-setup"],
    ["story-user-setup", "Setup", "setup"], ["story-user-context", "Context", "context"], ["story-user-command-line", "The command line", "command-line"],
    ["story-voice", "Talk to storytree by voice", "voice"],
    ["story-website", "Website", "website"], ["story-constructor", "Constructor", "constructor"]] as const;
  const stories = fixtures.map(([id, title, name]) => ({ id, title, ...(id === "story-voice" ? { plugin: "voice" } : {}), capabilities: [{ id: `cap-${name}`, title: "1 · Value" }] }));
  const ordinary = { arcs: [], stories: stories.slice(0, -1) } as unknown as AnnotatedTree;
  const reader = codeSurveyReader();
  try {
    for (const [id, , name] of fixtures) {
      const src = path.join(folder, id === "story-voice" ? "factory/plugins" : "packages", name, "src");
      await mkdir(src, { recursive: true });
      await writeFile(path.join(src, "value.ts"), "export const value = 1;\n");
      await writeFile(path.join(src, "value.test.ts"), 'import { value } from "./value.js";\ntest("1.1 a value", () => value);\n');
    }
    const before = await reader.read(folder, ordinary);
    for (const title of ["Constructor", "The Constructor"]) {
      const plan = { arcs: [], stories: stories.map(story => story.id === "story-constructor" ? { ...story, title } : story) } as unknown as AnnotatedTree;
      const survey = await reader.read(folder, plan);
      assert.deepEqual(Object.keys(survey).sort(), stories.map(story => story.id).sort());
      for (const [id, , name] of fixtures) {
        assert.deepEqual(survey[id]?.files, [{ path: "src/value.ts", lines: 1, capability: `cap-${name}` }]);
      }
    }
    await writeFile(path.join(folder, "packages/shop/src/value.ts"), "export const value = 1;\nexport const another = 2;\n");
    const after = await reader.read(folder, ordinary);
    assert.equal(after["story-shop"]?.files[0]?.lines, 2);
    assert.equal(after["story-constructor"], undefined);
    assert.equal(after["story_f9fb5136c28f"], before["story_f9fb5136c28f"]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.75 a plugin's story is surveyed from factory/plugins/<plugin>/ in the checkout: its files, tests, imports and links to a package and to another plugin are named by their paths there, and nothing under packages/<plugin>/ is read for it", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-factory-"));
  const plan = { arcs: [], stories: [
    { id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }] },
    { id: "story-ears", title: "Hearing", plugin: "ears", capabilities: [{ id: "cap-hearing", title: "1 · Hearing" }] },
    { id: "story-voice", title: "Talk to storytree by voice", plugin: "voice", capabilities: [{ id: "cap-listen", title: "1 · Listening" }, { id: "cap-hush", title: "2 · Hushing" }] },
  ] } as unknown as AnnotatedTree;
  const written = {
    "packages/shop/package.json": JSON.stringify({ name: "@x/shop", exports: { "./claim": "./src/claim.ts" } }),
    "packages/shop/src/claim.ts": "export const claim = 1;\n",
    "packages/shop/src/claim.test.ts": 'import { claim } from "./claim.js";\ntest("3.1 claims", () => claim);\n',
    "factory/plugins/ears/package.json": JSON.stringify({ name: "@x/ears", exports: { "./hear": "./src/hear.ts" } }),
    "factory/plugins/ears/src/hear.ts": "export const ears = 1;\n",
    "factory/plugins/ears/src/hear.test.ts": 'import { ears } from "./hear.js";\ntest("1.1 hears", () => ears);\n',
    "factory/plugins/voice/package.json": JSON.stringify({ name: "@x/voice", exports: { "./listen": "./src/listen.ts" }, dependencies: { "@x/shop": "workspace:*", "@x/ears": "workspace:*" } }),
    "factory/plugins/voice/src/listen.ts": 'import { claim } from "@x/shop/claim";\nimport { ears } from "@x/ears/hear";\nimport { tune } from "./tune.js";\nexport const listen = () => claim + ears + tune;\n',
    "factory/plugins/voice/src/tune.ts": "export const tune = 1;\n",
    "factory/plugins/voice/src/listen.test.ts": 'import { listen } from "@x/voice/listen";\ntest("1.1 listens", () => listen());\n',
    "factory/plugins/voice/src/hush.ts": "export const hush = 1;\n",
    "factory/plugins/voice/src/loud.ts": "export const loud = 1;\n",
    "factory/plugins/voice/survey-coverage.json": JSON.stringify({ "src/loud.ts": { "2": 1 } }),
    "factory/plugins/voice/test/fake-ears.ts": 'export { hush } from "../src/hush.js";\n',
    "factory/plugins/voice/test/hush.test.ts": 'import { hush } from "./fake-ears.js";\ntest("2.1 hushes", () => hush);\n',
    "packages/voice/src/decoy.ts": "export const decoy = 1;\n",
  };
  const byPath = <T extends { readonly path: string }>(items: readonly T[]) => [...items].sort((a, b) => a.path.localeCompare(b.path));
  try {
    for (const [file, text] of Object.entries(written)) {
      await mkdir(path.dirname(path.join(folder, file)), { recursive: true });
      await writeFile(path.join(folder, file), text);
    }
    const survey = await codeSurveyReader().read(folder, plan);
    const voice = survey["story-voice"];
    assert.deepEqual(byPath(voice?.files ?? []), [
      { path: "src/hush.ts", lines: 1, capability: "cap-hush" },
      { path: "src/listen.ts", lines: 4, capability: "cap-listen" },
      { path: "src/loud.ts", lines: 1, capability: "cap-hush" },
      { path: "src/tune.ts", lines: 1, capability: "cap-listen" },
    ]);
    assert.deepEqual(voice?.imports, [{ from: "src/listen.ts", to: "src/tune.ts" }]);
    assert.deepEqual(byPath(voice?.tests ?? []).map((file) => [file.path, file.imports.map((one) => one.to)]), [
      ["src/listen.test.ts", ["src/listen.ts"]],
      ["test/fake-ears.ts", ["src/hush.ts"]],
      ["test/hush.test.ts", ["test/fake-ears.ts"]],
    ]);
    assert.deepEqual(voice?.dependsOn, ["story-shop", "story-ears"]);
    assert.deepEqual([...voice?.edges ?? []].sort((a, b) => a.story.localeCompare(b.story)).map(({ from, story, to, files }) => ({ from, story, to, files: files.map((file) => [file.from, file.to]) })), [
      { from: "cap-listen", story: "story-ears", to: "cap-hearing", files: [["src/listen.ts", "src/hear.ts"]] },
      { from: "cap-listen", story: "story-shop", to: "cap-claims", files: [["src/listen.ts", "src/claim.ts"]] },
    ]);
    assert.deepEqual(survey["story-ears"]?.files, [{ path: "src/hear.ts", lines: 1, capability: "cap-hearing" }]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.10 disk, fetched-main and focus surveys skip oversized titles and retain unrelated proof", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-bounds-"));
  const plan = { ...tree, stories: [{ ...tree.stories[0], capabilities: [{ ...tree.stories[0]!.capabilities[0], dependsOn: [],
    contracts: [{ id: "claim-proof", title: "3.1 a claim holds" }],
  }] }] } as unknown as AnnotatedTree;
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", windowsHide: true });
  try {
    for (const mode of ["disk", "git"]) {
      const checkout = path.join(folder, mode);
      const src = path.join(checkout, "packages/shop/src");
      await mkdir(src, { recursive: true });
      await writeFile(path.join(src, "claim.ts"), "export const claim = 1;");
      await writeFile(path.join(src, "claim.test.ts"), 'import { claim } from "./claim.js";\ntest("3.1–3.2 ordinary proof", () => claim);');
      await writeFile(path.join(src, "oversized.test.ts"), [
        'throw new Error("source must never execute");',
        'test("3.1–3.9007199254740991 oversized", () => {});',
        'const TITLE = "shop 3.1–3.128, 3.129–3.257 cumulative";',
        'test(TITLE, () => {});',
        'test(`${TITLE} template`, () => {});',
        'test("3.3 valid after refusal", () => {});',
      ].join("\n"));
      if (mode === "git") {
        git(checkout, "init", "-b", "main");
        git(checkout, "add", ".");
        git(checkout, "-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
        const origin = path.join(folder, "origin.git");
        git(folder, "init", "--bare", origin);
        git(checkout, "remote", "add", "origin", origin);
        git(checkout, "push", "origin", "main");
      }
      const survey = (await readCodeSurvey(checkout, plan))["story-shop"]!;
      assert.deepEqual(survey.files, [{ path: "src/claim.ts", lines: 1, capability: "cap-claims" }]);
      assert.deepEqual(survey.tests?.find(file => file.path === "src/claim.test.ts")?.titles.map(title => title.number), ["3.1", "3.2"]);
      assert.deepEqual(survey.tests?.find(file => file.path === "src/oversized.test.ts")?.titles, [{ number: "3.3", title: "3.3 valid after refusal" }]);
      const focus = await focusProject({ projectTree: async () => plan }, checkout, { select: "promise:claim-proof", down: 1, mode: "show" });
      assert.equal(focus.refused, false);
      assert.ok(focus.rows?.some(row => row.id === "test:packages/shop/src/claim.test.ts"));
      assert.equal(focus.rows?.some(row => row.id === "test:packages/shop/src/oversized.test.ts"), false);
    }
  } finally {
    await removeTemp(folder);
  }
});

test("8.1 a numbered test reaches its own package's public subpath through package.json exports", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-self-"));
  try {
    const root = path.join(folder, "packages", "shop");
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "@x/shop", exports: { "./claim": "./src/claim.ts" } }));
    await writeFile(path.join(root, "src/claim.ts"), "export const claim = () => 1;\n");
    await writeFile(path.join(root, "src/claim.test.ts"), 'import { claim } from "@x/shop/claim";\ntest("3.1 a claim holds", () => claim());\n');
    const survey = await codeSurveyReader().read(folder, tree);
    assert.deepEqual(survey["story-shop"]?.files, [{ path: "src/claim.ts", lines: 1, capability: "cap-claims" }]);
    assert.deepEqual(survey["story-shop"]?.tests?.[0]?.imports, [{ from: "src/claim.test.ts", to: "src/claim.ts" }]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.13 a numbered test outside src reaches source through its helpers without reading unrelated scripts", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-tests-"));
  try {
    const root = path.join(folder, "packages", "shop");
    await mkdir(path.join(root, "src"), { recursive: true });
    await mkdir(path.join(root, "test"), { recursive: true });
    await writeFile(path.join(root, "src/claim.js"), "export const claim = () => 1;\n");
    await writeFile(path.join(root, "test/fake-dom.ts"), 'export { claim } from "../src/claim.js";\n');
    await writeFile(path.join(root, "test/claim.test.js"), 'import { claim } from "./fake-dom.js";\ntest("3.1 a claim holds", () => claim());\n');
    await writeFile(path.join(root, "release.js"), 'throw new Error("unrelated script");\n');
    const read: string[] = [];
    const survey = await codeSurveyReader({ readFile: file => (read.push(file), readFile(file, "utf8")) }).read(folder, tree);
    assert.deepEqual(survey["story-shop"]?.files, [{ path: "src/claim.js", lines: 1, capability: "cap-claims" }]);
    assert.deepEqual(survey["story-shop"]?.tests?.map(file => file.path), ["test/claim.test.js", "test/fake-dom.ts"]);
    assert.equal(read.includes(path.join(root, "release.js")), false);
  } finally {
    await removeTemp(folder);
  }
});

test("8.13 8.5 CommonJS helper chains stay within the package and refresh when a helper changes or disappears", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-helpers-"));
  try {
    const root = path.join(folder, "packages/shop");
    for (const dir of ["src", "test", "helpers", "node_modules/hidden", "../other"]) {
      await mkdir(path.join(root, dir), { recursive: true });
    }
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "@x/shop", exports: { "./helper": "./helpers/index.js" } }));
    await writeFile(path.join(root, "src/claim.js"), "module.exports = () => 1;\n");
    await writeFile(path.join(root, "test/claim.test.cjs"), 'const claim = require("./page-helpers.cjs");\ntest("3.1 a claim holds", () => claim());\n');
    await writeFile(path.join(root, "test/page-helpers.cjs"), 'module.exports = require("@x/shop/helper");\nrequire("../../other/helper.js");\nrequire("../node_modules/hidden/index.js");\n');
    const helper = path.join(root, "helpers/index.js");
    await writeFile(helper, 'require("../test/page-helpers.cjs");\nmodule.exports = require("../src/claim.js");\n');
    await writeFile(path.join(root, "../other/helper.js"), 'require("../shop/src/claim.js");\n');
    await writeFile(path.join(root, "node_modules/hidden/index.js"), 'require("../../src/claim.js");\n');
    const read: string[] = [];
    const reader = codeSurveyReader({ readFile: file => (read.push(file), readFile(file, "utf8")) });
    const first = await reader.read(folder, tree);
    assert.deepEqual(first["story-shop"]?.files, [{ path: "src/claim.js", lines: 1, capability: "cap-claims" }]);
    assert.deepEqual(first["story-shop"]?.tests?.map(file => file.path), ["test/claim.test.cjs", "test/page-helpers.cjs", "helpers/index.js"]);
    assert.equal(read.some(file => file.includes(`${path.sep}other${path.sep}`) || file.includes(`${path.sep}node_modules${path.sep}`)), false);
    read.length = 0;
    assert.equal((await reader.read(folder, tree))["story-shop"], first["story-shop"]);
    assert.deepEqual(read, []);
    await writeFile(helper, "module.exports = () => 2;\n");
    const changed = await reader.read(folder, tree);
    assert.deepEqual(read, [helper]);
    assert.deepEqual(changed["story-shop"]?.files, [{ path: "src/claim.js", lines: 1 }]);
    await rm(helper);
    const removed = await reader.read(folder, tree);
    assert.deepEqual(removed["story-shop"]?.tests?.map(file => file.path), ["test/claim.test.cjs", "test/page-helpers.cjs"]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.5 changes to a package's exports refresh self reach without rereading its source", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-self-cache-"));
  try {
    const root = path.join(folder, "packages", "shop");
    await mkdir(path.join(root, "src"), { recursive: true });
    const manifest = path.join(root, "package.json");
    await writeFile(path.join(root, "src/claim.ts"), "export const claim = () => 1;\n");
    await writeFile(path.join(root, "src/claim.test.ts"), 'import { claim } from "@x/shop/claim";\ntest("3.1 a claim holds", () => claim());\n');
    const read: string[] = [];
    const reader = codeSurveyReader({ readFile: file => (read.push(file), readFile(file, "utf8")) });
    await reader.read(folder, tree);
    for (const [text, reached] of [
      [JSON.stringify({ name: "@x/shop", exports: { "./claim": "./src/claim.ts" } }), true],
      [JSON.stringify({ name: "@x/shop-other", exports: { "./claim": "./src/claim.ts" } }), false],
      [JSON.stringify({ name: "@x/shop", exports: { "./claim": "./src/claim.ts" } }), true],
      [JSON.stringify({ name: "@x/shop", exports: { "./claim": "./../shop/src/claim.ts" } }), false],
      [JSON.stringify({ name: "@x/shop", exports: { "./claim": "./src/claim.ts" } }), true],
      ['{"name":', false],
    ] as const) {
      await writeFile(manifest, text);
      read.length = 0;
      const survey = await reader.read(folder, tree);
      assert.deepEqual(read, [manifest]);
      assert.equal(survey["story-shop"]?.files[0]?.capability, reached ? "cap-claims" : undefined, text);
      read.length = 0;
      assert.equal((await reader.read(folder, tree))["story-shop"], survey["story-shop"]);
      assert.deepEqual(read, []);
    }
  } finally {
    await removeTemp(folder);
  }
});

test("8.5 a second survey with no file changed reads no file again, and a changed file is read again", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-"));
  try {
    const src = path.join(folder, "packages", "shop", "src");
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "claim.ts"), "export const claim = () => 1;\n");
    await writeFile(path.join(src, "claim.test.ts"), 'import { claim } from "./claim.js";\ntest("3.1 a claim holds", () => claim());\n');
    const read: string[] = [];
    const survey = codeSurveyReader({ readFile: (file) => (read.push(file), readFile(file, "utf8")) });

    const first = await survey.read(folder, tree);
    assert.equal(read.length, 2);
    read.length = 0;

    const second = await survey.read(folder, tree);
    assert.deepEqual(read, []);
    assert.equal(second["story-shop"], first["story-shop"]);

    await writeFile(path.join(src, "claim.ts"), "export const claim = () => 1;\n\nexport const twice = () => 2;\n");
    const third = await survey.read(folder, tree);
    assert.deepEqual(read, [path.join(src, "claim.ts")]);
    assert.equal(third["story-shop"]?.files.find((file) => file.path === "src/claim.ts")?.lines, 2);
  } finally {
    await removeTemp(folder);
  }
});

test("8.8 each surveyed story names the stories whose packages its package depends on, through any dependency field", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-"));
  const stories = { arcs: [], stories: ["Shop", "Till", "Bank"].map((title) => ({ id: `story-${title.toLowerCase()}`, title, capabilities: [] })) } as unknown as AnnotatedTree;
  try {
    const manifests = {
      shop: { name: "@x/shop", dependencies: { "@x/till": "workspace:*", lodash: "4" }, devDependencies: { "@x/bank": "workspace:*" } },
      till: { name: "@x/till", peerDependencies: { "@x/bank": "workspace:*" } },
      bank: { name: "@x/bank" },
    };
    for (const [name, manifest] of Object.entries(manifests)) {
      await mkdir(path.join(folder, "packages", name, "src"), { recursive: true });
      await writeFile(path.join(folder, "packages", name, "package.json"), JSON.stringify(manifest));
      await writeFile(path.join(folder, "packages", name, "src", "index.ts"), "export const it = 1;\n");
    }
    const survey = await codeSurveyReader().read(folder, stories);
    assert.deepEqual(survey["story-shop"]?.dependsOn, ["story-till", "story-bank"]);
    assert.deepEqual(survey["story-till"]?.dependsOn, ["story-bank"]);
    assert.deepEqual(survey["story-bank"]?.dependsOn, []);
  } finally {
    await removeTemp(folder);
  }
});

test("8.8 the app unions its package and desktop dependencies and refreshes only changed manifests", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-desktop-deps-"));
  const stories = { arcs: [], stories: ["App", "Till", "Bank", "Shop", "Cloud"].map((title) => ({ id: `story-${title.toLowerCase()}`, title, capabilities: [] })) } as unknown as AnnotatedTree;
  try {
    const manifests = {
      app: { name: "@x/app", dependencies: { "@x/till": "workspace:*" } },
      till: { name: "@x/till" },
      bank: { name: "@x/bank", dependencies: { "@x/desktop": "workspace:*" } },
      shop: { name: "@x/shop" },
      cloud: { name: "@x/cloud" },
    };
    for (const [name, manifest] of Object.entries(manifests)) {
      await mkdir(path.join(folder, "packages", name, "src"), { recursive: true });
      await writeFile(path.join(folder, "packages", name, "package.json"), JSON.stringify(manifest));
      await writeFile(path.join(folder, "packages", name, "src", "index.ts"), "export const value = 1;\n");
    }
    await mkdir(path.join(folder, "apps/desktop"), { recursive: true });
    const desktopManifest = path.join(folder, "apps/desktop/package.json");
    await writeFile(desktopManifest, JSON.stringify({ name: "@x/desktop", dependencies: { "@x/bank": "workspace:*" }, devDependencies: { "@x/till": "workspace:*" }, optionalDependencies: { "@x/shop": "workspace:*" }, peerDependencies: { "@x/cloud": "workspace:*", "@x/app": "workspace:*" } }));
    const read: string[] = [];
    const reader = codeSurveyReader({ readFile: (file) => (read.push(file), readFile(file, "utf8")) });
    const first = await reader.read(folder, stories);
    assert.deepEqual(first["story-app"]?.dependsOn, ["story-till", "story-bank", "story-shop", "story-cloud"]);
    assert.deepEqual(first["story-bank"]?.dependsOn, ["story-app"], "both package names identify the app story");
    read.length = 0;
    const second = await reader.read(folder, stories);
    assert.deepEqual(read, []);
    assert.equal(second["story-app"], first["story-app"]);
    await writeFile(desktopManifest, JSON.stringify({ name: "@x/desktop", optionalDependencies: { "@x/shop": "workspace:*" } }));
    const changed = await reader.read(folder, stories);
    assert.deepEqual(read, [desktopManifest]);
    assert.deepEqual(changed["story-app"]?.dependsOn, ["story-till", "story-shop"]);
    assert.equal(changed["story-app"]?.files, first["story-app"]?.files, "manifest changes retain the code survey");
    await rm(desktopManifest);
    const removed = await reader.read(folder, stories);
    assert.deepEqual(removed["story-app"]?.dependsOn, ["story-till"]);
    assert.deepEqual(removed["story-bank"]?.dependsOn, [], "a removed manifest no longer identifies a package");
  } finally {
    await removeTemp(folder);
  }
});

test("8.9 the app survey includes desktop source and resolves its imports as the same story", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-desktop-"));
  const app = { arcs: [], stories: [{ id: "app", title: "The app", capabilities: [{ id: "projects", title: "2 · Projects" }] }] } as unknown as AnnotatedTree;
  try {
    await mkdir(path.join(folder, "packages/app/src"), { recursive: true });
    await mkdir(path.join(folder, "apps/desktop/src/view"), { recursive: true });
    await writeFile(path.join(folder, "packages/app/src/projects.ts"), "export const projects = true;\n");
    await writeFile(path.join(folder, "packages/app/src/projects.test.ts"), 'import { view } from "../../../apps/desktop/src/view/view.js";\ntest("2.5 Projects view", () => view);\n');
    const projectsImport = path.posix.relative("apps/desktop/src/view", "packages/app/src/projects.js");
    await writeFile(path.join(folder, "apps/desktop/src/view/view.ts"), `import { projects } from "${projectsImport}";\nexport const view = projects;\n`);
    const survey = await codeSurveyReader().read(folder, app);
    assert.deepEqual(survey["app"]?.files, [
      { path: "src/projects.ts", lines: 1, capability: "projects" },
      { path: "../../apps/desktop/src/view/view.ts", lines: 2, capability: "projects" },
    ]);
    assert.deepEqual(survey["app"]?.imports, [{ from: "../../apps/desktop/src/view/view.ts", to: "src/projects.ts" }]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.75 package-of exports the two package roots as PACKAGE_ROOTS, packages then factory/plugins: a plugin's story's folder is under factory/plugins and any other story's under packages", () => {
  assert.deepEqual((packageFoldersOf as { PACKAGE_ROOTS?: unknown }).PACKAGE_ROOTS, ["packages", "factory/plugins"]);
  assert.deepEqual(packageFoldersOf.packageFolders({ id: "story-horn", title: "Loud hailer", plugin: "megaphone" }), ["factory/plugins/megaphone"]);
  assert.deepEqual(packageFoldersOf.packageFolders({ id: "story-shop", title: "Shop" }), ["packages/shop"]);
});
