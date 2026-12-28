import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import * as boundaries from "./package-boundaries.mjs";
import { boundaryProblems, STORIES } from "./package-boundaries.mjs";

const root = fileURLToPath(new URL("../../../..", import.meta.url));

test("5.1 · this repository keeps the package rule with storytree's own declarations of its stories, frame, front door and the owner's edge list", () => {
  assert.deepEqual(boundaryProblems(root), []);
});

function plant(t, manifests) {
  const dir = mkdtempSync(path.join(tmpdir(), "package-boundaries-"));
  t.after(() => removeTemp(dir));
  for (const [folder, manifest] of Object.entries(manifests)) {
    mkdirSync(path.join(dir, "packages", folder), { recursive: true });
    writeFileSync(path.join(dir, "packages", folder, "package.json"), JSON.stringify(manifest));
  }
  return dir;
}

const neither = (folder) => `packages/${folder} is neither a story's package nor the frame: every package belongs to a story (ADR-0805 D5)`;

test("5.4 · packages whose package.json names a story id are that story's: a checkout of two marked packages has no problem at all", (t) => {
  const planted = plant(t, {
    alpha: { name: "@planted/alpha", story: "story_0123456789ab" },
    zeta: { name: "@planted/zeta", story: "story_fedcba987654" },
  });
  assert.deepEqual(boundaryProblems(planted), []);
});

test("5.4 · a package naming no story, or a malformed one, is refused with the neither-a-story's-nor-the-frame sentence, and only it", (t) => {
  const planted = plant(t, {
    alpha: { name: "@planted/alpha", story: "story_0123456789ab" },
    bare: { name: "@planted/bare" },
    folder: { name: "@planted/folder", story: "agent-pool" },
    number: { name: "@planted/number", story: 123456789012 },
    nested: { name: "@planted/nested", storytree: { story: "story_0123456789cd" } },
    short: { name: "@planted/short", story: "story_0123456789a" },
    long: { name: "@planted/long", story: "story_0123456789abc" },
    prefixed: { name: "@planted/prefixed", story: "xstory_0123456789ef" },
    upper: { name: "@planted/upper", story: "story_ABCDEF012345" },
  });
  assert.deepEqual(
    [...boundaryProblems(planted)].sort(),
    ["bare", "folder", "long", "nested", "number", "prefixed", "short", "upper"].map(neither).sort(),
  );
});

test("5.4 · two packages naming the same story id are refused in one sentence naming both folders and the id", (t) => {
  const planted = plant(t, {
    alpha: { name: "@planted/alpha", story: "story_aaaaaaaaaaaa" },
    beta: { name: "@planted/beta", story: "story_aaaaaaaaaaaa" },
    gamma: { name: "@planted/gamma", story: "story_bbbbbbbbbbbb" },
  });
  const problems = boundaryProblems(planted);
  assert.equal(problems.length, 1, `one sentence for the shared story, got: ${JSON.stringify(problems)}`);
  assert.match(problems[0], /packages\/alpha\b/);
  assert.match(problems[0], /packages\/beta\b/);
  assert.match(problems[0], /story_aaaaaaaaaaaa/);
  assert.doesNotMatch(problems[0], /gamma|story_bbbbbbbbbbbb/);
});

test("5.4 · a checkout with no packages/ folder names no story and has no problem", (t) => {
  assert.deepEqual(boundaryProblems(plant(t, {})), []);
});

test("5.4 · STORIES is this repo's marked packages by folder name: every folder under packages/ with a package.json", () => {
  const folders = readdirSync(path.join(root, "packages"))
    .filter((name) => existsSync(path.join(root, "packages", name, "package.json")))
    .sort();
  assert.ok(folders.includes("repo-checks"));
  assert.deepEqual([...STORIES].sort(), folders);
});

function plantTree(t, { root: rootManifest = { name: "storytree" }, packages = {}, apps = {}, files = {} }) {
  const dir = mkdtempSync(path.join(tmpdir(), "package-boundaries-"));
  t.after(() => removeTemp(dir));
  if (rootManifest) writeFileSync(path.join(dir, "package.json"), JSON.stringify(rootManifest));
  for (const [group, manifests] of [["packages", packages], ["apps", apps]]) {
    for (const [folder, manifest] of Object.entries(manifests)) {
      mkdirSync(path.join(dir, group, folder), { recursive: true });
      writeFileSync(path.join(dir, group, folder, "package.json"), JSON.stringify(manifest));
    }
  }
  for (const [relative, source] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
    writeFileSync(path.join(dir, relative), source);
  }
  return dir;
}

function undiscovered(dir) {
  assert.equal(typeof boundaries.undiscoveredPartProblems, "function", "package-boundaries.mjs must export undiscoveredPartProblems(root)");
  return boundaries.undiscoveredPartProblems(dir);
}

const part = (name, kind) => ({ name, story: "story_0123456789ab", storytree: { [kind]: [{ from: "./x", export: "X" }] } });
const host = (name, kind, dependencies = {}, devDependencies = {}) => ({ name, story: "story_fedcba987654", imports: { [`#parts/${kind}`]: "./src/x.ts" }, dependencies, devDependencies });
const refused = (name, kind, hosts) =>
  `${name} declares ${kind} in its package.json storytree block, but no host that discovers ${kind} depends on it, so they are never mounted: add it to the dependencies or devDependencies of ${hosts.join(" or ")} (escape_9160ef47f89d)`;

test("5.5 · a package declaring services that service-host does not depend on is refused naming the package, the kind and the host, and listing it in devDependencies clears it", (t) => {
  const manifests = (hostDevDependencies) => ({
    "ci-health": part("@storytree/ci-health", "services"),
    "service-host": { name: "@storytree/service-host", story: "story_fedcba987654", devDependencies: hostDevDependencies },
  });
  assert.deepEqual(undiscovered(plantTree(t, { packages: manifests({}) })), [refused("@storytree/ci-health", "services", ["@storytree/service-host"])]);
  assert.deepEqual(undiscovered(plantTree(t, { packages: manifests({ "@storytree/ci-health": "workspace:*" }) })), []);
});

test("5.5 · a dependency (not only a devDependency) of the host also satisfies a services declaration", (t) => {
  const planted = plantTree(t, {
    packages: {
      "ci-health": part("@storytree/ci-health", "services"),
      "service-host": { name: "@storytree/service-host", story: "story_fedcba987654", dependencies: { "@storytree/ci-health": "workspace:*" } },
    },
  });
  assert.deepEqual(undiscovered(planted), []);
});

test("5.5 · a kind a package imports map #parts/<kind> hosts is discovered: a verbs declarer the host does not depend on is refused, one it depends on is not", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs", { "@storytree/wired": "workspace:*" }),
      wired: part("@storytree/wired", "verbs"),
      loose: part("@storytree/loose", "verbs"),
    },
  });
  assert.deepEqual(undiscovered(planted), [refused("@storytree/loose", "verbs", ["@storytree/cli"])]);
});

test("5.5 · with two hosts of a kind one depending on the declarer is enough, and with neither the problem names both hosts sorted", (t) => {
  const hosts = {
    mcp: host("@storytree/mcp-server", "verbs"),
    cli: host("@storytree/cli", "verbs", {}, { "@storytree/wired": "workspace:*" }),
  };
  const satisfied = plantTree(t, { packages: { ...hosts, wired: part("@storytree/wired", "verbs") } });
  assert.deepEqual(undiscovered(satisfied), []);
  const neither = plantTree(t, { packages: { ...hosts, loose: part("@storytree/loose", "verbs") } });
  assert.deepEqual(undiscovered(neither), [refused("@storytree/loose", "verbs", ["@storytree/cli", "@storytree/mcp-server"])]);
});

test("5.5 · a host under apps/ discovers a kind too, and the declarer under apps/ is read", (t) => {
  const planted = plantTree(t, {
    apps: { desktop: host("@storytree/desktop", "hooks"), extra: part("@storytree/extra", "hooks") },
  });
  assert.deepEqual(undiscovered(planted), [refused("@storytree/extra", "hooks", ["@storytree/desktop"])]);
});

test("5.5 · gateSteps declared by a package the root package.json does not depend on is refused naming the root package.json, and depending on it clears it", (t) => {
  const packages = { steps: part("@storytree/steps", "gateSteps") };
  assert.deepEqual(undiscovered(plantTree(t, { packages })), [refused("@storytree/steps", "gateSteps", ["the root package.json"])]);
  assert.deepEqual(undiscovered(plantTree(t, { root: { name: "storytree", devDependencies: { "@storytree/steps": "workspace:*" } }, packages })), []);
});

test("5.5 · a checkout with no root package.json refuses a gateSteps declarer naming the root package.json, without crashing", (t) => {
  const planted = plantTree(t, { root: null, packages: { steps: part("@storytree/steps", "gateSteps") } });
  assert.deepEqual(undiscovered(planted), [refused("@storytree/steps", "gateSteps", ["the root package.json"])]);
});

test("5.5 · a kind no host discovers (measures) is never a problem, with or without a dependency", (t) => {
  const planted = plantTree(t, {
    packages: { gauge: part("@storytree/gauge", "measures"), other: part("@storytree/other", "declares") },
  });
  assert.deepEqual(undiscovered(planted), []);
});

test("5.5 · a host is not its own host: a package that discovers verbs and declares verbs, with no other host depending on it, is refused", (t) => {
  const planted = plantTree(t, {
    packages: {
      "service-host": { ...host("@storytree/service-host", "verbs"), storytree: { verbs: [{ from: "./verbs", export: "V" }] } },
    },
  });
  assert.deepEqual(undiscovered(planted), [refused("@storytree/service-host", "verbs", ["@storytree/service-host"])]);
});

test("5.5 · several refusals are listed sorted by package name, then by kind", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs"),
      desk: host("@storytree/desk", "hooks"),
      zed: { ...part("@storytree/zed", "verbs"), storytree: { verbs: [], hooks: [] } },
      alpha: part("@storytree/alpha", "hooks"),
    },
  });
  assert.deepEqual(undiscovered(planted), [
    refused("@storytree/alpha", "hooks", ["@storytree/desk"]),
    refused("@storytree/zed", "hooks", ["@storytree/desk"]),
    refused("@storytree/zed", "verbs", ["@storytree/cli"]),
  ]);
});

test("5.5 · boundaryProblems includes the undiscovered-part refusal", (t) => {
  const planted = plantTree(t, {
    packages: {
      "ci-health": part("@storytree/ci-health", "services"),
      "service-host": { name: "@storytree/service-host", story: "story_fedcba987654" },
    },
  });
  assert.ok(
    boundaryProblems(planted).includes(refused("@storytree/ci-health", "services", ["@storytree/service-host"])),
    `boundaryProblems: ${JSON.stringify(boundaryProblems(planted))}`,
  );
});

const verbsModule = (halves) => `export const verbs = [{ ${halves} }];\n`;
const toolHalf = 'tool: { name: "switch_factory", description: "Switch the factory" }';
const commandHalf = 'command: { name: "switch-factory", description: "Switch the factory" }';
const toolAbsent = 'tool: { absent: "not offered to the model" }';
const commandAbsent = 'command: { absent: "not offered on the command line" }';
const verbsDeclarer = (name, entries) => ({
  name,
  story: "story_0123456789ab",
  exports: entries,
  storytree: { verbs: Object.keys(entries).map((from) => ({ from, export: "verbs" })) },
});
const notOffered = (name, half, from, hostName) =>
  `${name} declares verbs whose ${half} half (${from}) is mounted only by ${hostName}, which does not depend on it, so it is never offered: add it to the dependencies or devDependencies of ${hostName} (escape_9160ef47f89d)`;

test("5.6 · a verbs declarer whose tool half only the front door depends on is refused naming the tool half and mcp-server, and a devDependency on it clears it", (t) => {
  const tree = (mcpDevDependencies) => ({
    packages: {
      cli: host("@storytree/cli", "verbs", { "@storytree/app": "workspace:*" }),
      "mcp-server": host("@storytree/mcp-server", "verbs", {}, mcpDevDependencies),
      app: verbsDeclarer("@storytree/app", { "./surfaces/verbs": "./surfaces/verbs.ts" }),
    },
    files: { "packages/app/surfaces/verbs.ts": verbsModule(`${toolHalf}, ${commandAbsent}`) },
  });
  assert.deepEqual(undiscovered(plantTree(t, tree({}))), [notOffered("@storytree/app", "tool", "./surfaces/verbs", "@storytree/mcp-server")]);
  assert.deepEqual(undiscovered(plantTree(t, tree({ "@storytree/app": "workspace:*" }))), []);
});

test("5.6 · a verbs declarer whose command half only mcp-server depends on is refused naming the command half and cli, and a dependency on it clears it", (t) => {
  const tree = (cliDependencies) => ({
    packages: {
      cli: host("@storytree/cli", "verbs", cliDependencies),
      "mcp-server": host("@storytree/mcp-server", "verbs", { "@storytree/app": "workspace:*" }),
      app: verbsDeclarer("@storytree/app", { "./surfaces/verbs": "./surfaces/verbs.ts" }),
    },
    files: { "packages/app/surfaces/verbs.ts": verbsModule(`${toolAbsent}, ${commandHalf}`) },
  });
  assert.deepEqual(undiscovered(plantTree(t, tree({}))), [notOffered("@storytree/app", "command", "./surfaces/verbs", "@storytree/cli")]);
  assert.deepEqual(undiscovered(plantTree(t, tree({ "@storytree/app": "workspace:*" }))), []);
});

test("5.6 · a tool half reached through relative imports is found: a .js specifier resolving to a .ts file, a specifier resolved by appending .ts, and a ../ inside the declarer's folder", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs", { "@storytree/app": "workspace:*" }),
      "mcp-server": host("@storytree/mcp-server", "verbs"),
      app: verbsDeclarer("@storytree/app", { "./surfaces/verbs": "./surfaces/verbs.ts" }),
    },
    files: {
      "packages/app/surfaces/verbs.ts": 'import { verbs } from "../lib/mid.js";\nexport { verbs };\n',
      "packages/app/lib/mid.ts": 'export { verbs } from "./leaf";\n',
      "packages/app/lib/leaf.ts": verbsModule(`${toolHalf}, ${commandAbsent}`),
    },
  });
  assert.deepEqual(undiscovered(planted), [notOffered("@storytree/app", "tool", "./surfaces/verbs", "@storytree/mcp-server")]);
});

test("5.6 · files that import each other are read once: a cyclic relative import still yields its problem and does not hang", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs", { "@storytree/app": "workspace:*" }),
      "mcp-server": host("@storytree/mcp-server", "verbs"),
      app: verbsDeclarer("@storytree/app", { "./surfaces/verbs": "./surfaces/verbs.ts" }),
    },
    files: {
      "packages/app/surfaces/verbs.ts": 'export * from "./other.js";\n',
      "packages/app/surfaces/other.ts": `export * from "./verbs.js";\n${verbsModule(`${toolHalf}, ${commandAbsent}`)}`,
    },
  });
  assert.deepEqual(undiscovered(planted), [notOffered("@storytree/app", "tool", "./surfaces/verbs", "@storytree/mcp-server")]);
});

test("5.6 · a command half reached through a dynamic import of a folder's index.ts is found", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs"),
      "mcp-server": host("@storytree/mcp-server", "verbs", { "@storytree/app": "workspace:*" }),
      app: verbsDeclarer("@storytree/app", { "./surfaces/verbs": "./surfaces/verbs.ts" }),
    },
    files: {
      "packages/app/surfaces/verbs.ts": 'export const load = () => import("./halves");\n',
      "packages/app/surfaces/halves/index.ts": verbsModule(`${toolAbsent}, ${commandHalf}`),
    },
  });
  assert.deepEqual(undiscovered(planted), [notOffered("@storytree/app", "command", "./surfaces/verbs", "@storytree/cli")]);
});

test("5.6 · a half written absent is no half: tool: { absent: ... } is not a tool half, also across a line break", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs", { "@storytree/app": "workspace:*" }),
      "mcp-server": host("@storytree/mcp-server", "verbs"),
      app: verbsDeclarer("@storytree/app", { "./surfaces/verbs": "./surfaces/verbs.ts" }),
    },
    files: { "packages/app/surfaces/verbs.ts": `export const verbs = [{\n  tool:\n  {\n    absent: "not offered",\n  },\n  ${commandHalf},\n}];\n` },
  });
  assert.deepEqual(undiscovered(planted), []);
});

test("5.6 · a half that holds a multi-line object is found: tool:, a line break, then { name ... }", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs", { "@storytree/app": "workspace:*" }),
      "mcp-server": host("@storytree/mcp-server", "verbs"),
      app: verbsDeclarer("@storytree/app", { "./surfaces/verbs": "./surfaces/verbs.ts" }),
    },
    files: { "packages/app/surfaces/verbs.ts": 'export const verbs = [{\n  tool:\n  {\n    name: "switch_factory",\n  },\n  command: { absent: "none" },\n}];\n' },
  });
  assert.deepEqual(undiscovered(planted), [notOffered("@storytree/app", "tool", "./surfaces/verbs", "@storytree/mcp-server")]);
});

test("5.6 · a file outside the declarer's folder reached by ../../ is not followed", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs", { "@storytree/app": "workspace:*" }),
      "mcp-server": host("@storytree/mcp-server", "verbs"),
      app: verbsDeclarer("@storytree/app", { "./surfaces/verbs": "./surfaces/verbs.ts" }),
    },
    files: {
      "packages/app/surfaces/verbs.ts": 'export { verbs } from "../../other/verbs.ts";\n',
      "packages/other/verbs.ts": verbsModule(`${toolHalf}, ${commandAbsent}`),
    },
  });
  assert.deepEqual(undiscovered(planted), []);
});

test("5.6 · an export given as an object is read through its import or its default, and each entry's own from names its problem", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs", { "@storytree/app": "workspace:*" }),
      "mcp-server": host("@storytree/mcp-server", "verbs"),
      app: verbsDeclarer("@storytree/app", {
        "./a": { types: "./a.d.ts", import: "./a.ts" },
        "./b": { default: "./b.ts" },
      }),
    },
    files: {
      "packages/app/a.ts": verbsModule(`${toolHalf}, ${commandAbsent}`),
      "packages/app/b.ts": verbsModule(`${toolHalf}, ${commandAbsent}`),
    },
  });
  assert.deepEqual(undiscovered(planted), [
    notOffered("@storytree/app", "tool", "./a", "@storytree/mcp-server"),
    notOffered("@storytree/app", "tool", "./b", "@storytree/mcp-server"),
  ]);
});

test("5.6 · a host that discovers no verbs is not asked to depend: mcp-server without #parts/verbs gives no problem for a tool half", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs", { "@storytree/app": "workspace:*" }),
      "mcp-server": { name: "@storytree/mcp-server", story: "story_fedcba987654" },
      app: verbsDeclarer("@storytree/app", { "./surfaces/verbs": "./surfaces/verbs.ts" }),
    },
    files: { "packages/app/surfaces/verbs.ts": verbsModule(`${toolHalf}, ${commandAbsent}`) },
  });
  assert.deepEqual(undiscovered(planted), []);
});

test("5.6 · a declaration 5.5 already refuses is not refused again for its halves: only the 5.5 sentence comes back", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs"),
      "mcp-server": host("@storytree/mcp-server", "verbs"),
      app: verbsDeclarer("@storytree/app", { "./surfaces/verbs": "./surfaces/verbs.ts" }),
    },
    files: { "packages/app/surfaces/verbs.ts": verbsModule(`${toolHalf}, ${commandHalf}`) },
  });
  assert.deepEqual(undiscovered(planted), [refused("@storytree/app", "verbs", ["@storytree/cli", "@storytree/mcp-server"])]);
});

test("5.6 · a module that cannot be read, or an export that names none, contributes nothing and does not crash", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs", { "@storytree/app": "workspace:*" }),
      "mcp-server": host("@storytree/mcp-server", "verbs"),
      app: {
        ...verbsDeclarer("@storytree/app", { "./missing": "./missing.ts" }),
        storytree: { verbs: [{ from: "./missing", export: "verbs" }, { from: "./unlisted", export: "verbs" }] },
      },
    },
  });
  assert.deepEqual(undiscovered(planted), []);
});

test("5.6 · with both halves unmounted the problems come back sorted by package name, then text, with the command half before the tool half", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs"),
      "mcp-server": host("@storytree/mcp-server", "verbs"),
      desktop: host("@storytree/desktop", "verbs", { "@storytree/zed": "workspace:*", "@storytree/alpha": "workspace:*" }),
      zed: verbsDeclarer("@storytree/zed", { "./verbs": "./verbs.ts" }),
      alpha: verbsDeclarer("@storytree/alpha", { "./b": "./b.ts", "./a": "./a.ts" }),
    },
    files: {
      "packages/zed/verbs.ts": verbsModule(`${toolHalf}, ${commandHalf}`),
      "packages/alpha/a.ts": verbsModule(`${toolHalf}, ${commandHalf}`),
      "packages/alpha/b.ts": verbsModule(`${toolAbsent}, ${commandHalf}`),
    },
  });
  assert.deepEqual(undiscovered(planted), [
    notOffered("@storytree/alpha", "command", "./a", "@storytree/cli"),
    notOffered("@storytree/alpha", "command", "./b", "@storytree/cli"),
    notOffered("@storytree/alpha", "tool", "./a", "@storytree/mcp-server"),
    notOffered("@storytree/zed", "command", "./verbs", "@storytree/cli"),
    notOffered("@storytree/zed", "tool", "./verbs", "@storytree/mcp-server"),
  ]);
});

test("5.6 · boundaryProblems includes the unmounted-half refusal", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: host("@storytree/cli", "verbs", { "@storytree/app": "workspace:*" }),
      "mcp-server": host("@storytree/mcp-server", "verbs"),
      app: verbsDeclarer("@storytree/app", { "./surfaces/verbs": "./surfaces/verbs.ts" }),
    },
    files: { "packages/app/surfaces/verbs.ts": verbsModule(`${toolHalf}, ${commandAbsent}`) },
  });
  assert.ok(
    boundaryProblems(planted).includes(notOffered("@storytree/app", "tool", "./surfaces/verbs", "@storytree/mcp-server")),
    `boundaryProblems: ${JSON.stringify(boundaryProblems(planted))}`,
  );
});

const factory = (folder, manifest) => ({ [`factory/plugins/${folder}/package.json`]: JSON.stringify(manifest) });
const ALPHA = { name: "@planted/alpha", story: "story_aaaaaaaaaaaa", exports: { ".": "./src/index.ts", "./readings": "./src/readings.ts" } };
const VOICE = { name: "@planted/voice", story: "story_cccccccccccc", exports: { ".": "./src/index.ts" }, dependencies: { "@planted/alpha": "workspace:*" } };

test("5.7 · a package under factory/plugins/ that names no story, or a story another package names, is refused by its folder there", (t) => {
  const kept = plantTree(t, { packages: { alpha: ALPHA }, files: factory("voice", VOICE) });
  assert.deepEqual(boundaryProblems(kept), []);

  const bare = boundaryProblems(plantTree(t, { packages: { alpha: ALPHA }, files: factory("bare", { name: "@planted/bare" }) }));
  assert.equal(bare.length, 1, JSON.stringify(bare));
  assert.match(bare[0], /^factory\/plugins\/bare\b.*story/);

  const twin = boundaryProblems(plantTree(t, { packages: { alpha: ALPHA }, files: factory("twin", { name: "@planted/twin", story: ALPHA.story }) }));
  assert.equal(twin.length, 1, JSON.stringify(twin));
  assert.match(twin[0], /packages\/alpha\b/);
  assert.match(twin[0], /factory\/plugins\/twin\b/);
  assert.match(twin[0], /story_aaaaaaaaaaaa/);
  assert.doesNotMatch(twin[0], /packages\/twin/);
});

test("5.7 · a package under factory/plugins/ that reaches past another package's exports, a base one's or another factory plugin's, by name or by path, is refused naming the file and what it names", (t) => {
  const specifiers = {
    "factory/plugins/voice/src/by-name.ts": "@planted/alpha/src/inner.ts",
    "factory/plugins/voice/src/by-path.ts": "../../../../packages/alpha/src/inner.js",
    "factory/plugins/voice/src/sideways.ts": "../../other/src/secret.js",
  };
  const problems = boundaryProblems(plantTree(t, {
    packages: { alpha: ALPHA },
    files: {
      ...factory("voice", VOICE),
      ...factory("other", { name: "@planted/other", story: "story_dddddddddddd", exports: { ".": "./src/index.ts" } }),
      "factory/plugins/voice/src/kept.ts": 'import "@planted/alpha";\nimport "@planted/alpha/readings";\nimport "./by-name.js";\n',
      ...Object.fromEntries(Object.entries(specifiers).map(([file, specifier]) => [file, `import { inner } from "${specifier}";\n`])),
    },
  }));
  assert.equal(problems.length, 3, JSON.stringify(problems));
  for (const [file, specifier] of Object.entries(specifiers)) {
    assert.ok(problems.some((problem) => problem.startsWith(`${file} `) && problem.includes(specifier)), `${file} naming ${specifier}: ${JSON.stringify(problems)}`);
  }
});

test("5.7 · two packages under factory/plugins/ that depend on each other are refused as a cycle", (t) => {
  const problems = boundaryProblems(plantTree(t, {
    files: {
      ...factory("voice", { name: "@planted/voice", story: "story_cccccccccccc", dependencies: { "@planted/other": "workspace:*" } }),
      ...factory("other", { name: "@planted/other", story: "story_dddddddddddd", devDependencies: { "@planted/voice": "workspace:*" } }),
    },
  }));
  assert.equal(problems.length, 1, JSON.stringify(problems));
  assert.match(problems[0], /@planted\/other → @planted\/voice → @planted\/other/);
});

test("5.8 · the parts a package under factory/plugins/ declares are never refused for a base host that does not depend on it, while the plugin itself is still held to the package rule", (t) => {
  const planted = plantTree(t, {
    packages: {
      cli: { ...host("@storytree/cli", "verbs"), story: "story_111111111111" },
      "mcp-server": { ...host("@storytree/mcp-server", "verbs"), story: "story_222222222222" },
      "service-host": { name: "@storytree/service-host", story: "story_333333333333" },
      alpha: ALPHA,
    },
    apps: { desktop: { ...host("@storytree/desktop", "hooks"), story: "story_444444444444" } },
    files: {
      ...factory("voice", {
        name: "@planted/voice",
        story: ALPHA.story,
        exports: { "./verbs": "./verbs.ts" },
        storytree: { verbs: [{ from: "./verbs", export: "verbs" }], services: [], hooks: [], gateSteps: [] },
      }),
      "factory/plugins/voice/verbs.ts": verbsModule(`${toolHalf}, ${commandHalf}`),
    },
  });
  const problems = boundaryProblems(planted);
  assert.equal(problems.length, 1, `only the shared story, got: ${JSON.stringify(problems)}`);
  assert.match(problems[0], /factory\/plugins\/voice\b/);
  assert.match(problems[0], /story_aaaaaaaaaaaa/);
  assert.deepEqual(undiscovered(planted), []);
});
