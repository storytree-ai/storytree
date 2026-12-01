// Capability 3 · Run-time composition
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const REPO = fileURLToPath(new URL("../../..", import.meta.url));

const ENTRIES: Readonly<Record<string, readonly string[]>> = {
  "apps/desktop": ["src/main/main.ts"],
  "packages/app-setup": ["src/bins/storytree-hook.ts", "src/bins/storytree-setup.ts"],
  "packages/cli": ["src/bins/storytree.ts"],
  "packages/mcp-server": ["src/bins/storytree-mcp.ts"],
};

interface Manifest { readonly name?: string; readonly imports?: Record<string, unknown>; readonly dependencies?: Record<string, string>; readonly storytree?: { readonly storyKinds?: unknown } }
interface Workspace { readonly dir: string; readonly manifest: Manifest }

const SKIPPED = new Set(["node_modules", "dist", "out", "test", "tests", "__tests__", "testing", "fixtures"]);
const SOURCE = /\.(?:[cm]?[jt]s|tsx)$/;
const TEST_FILE = /\.(?:test|spec)\.[^.]+$/;
const LIBRARY_IMPORT = /\bimport(?:(?!\s+type\b)[^;(]*?\bfrom\s*|\(\s*)["']@storytree\/library["']/;
const BINDS_CONNECT = /\{[^{}]*\bconnect\b[^{}]*\}/;

function workspaces(root: string): Workspace[] {
  return ["apps", "packages"].flatMap((top) => (existsSync(path.join(root, top)) ? readdirSync(path.join(root, top)) : [])
    .map((name) => `${top}/${name}`)
    .filter((dir) => existsSync(path.join(root, dir, "package.json")))
    .map((dir) => ({ dir, manifest: JSON.parse(readFileSync(path.join(root, dir, "package.json"), "utf8")) as Manifest })));
}

function sources(root: string, dir: string): string[] {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name.startsWith(".") || SKIPPED.has(entry.name) ? [] : sources(root, file);
    return SOURCE.test(entry.name) && !TEST_FILE.test(entry.name) ? [file] : [];
  });
}

const isHost = ({ manifest }: Workspace): boolean => Object.keys(manifest.imports ?? {}).some((key) => key.startsWith("#parts/"));

function unhandedOpeners(root: string): string[] {
  const all = workspaces(root);
  const declaring = new Set(all.filter(({ manifest }) => manifest.storytree?.storyKinds !== undefined).map(({ manifest }) => manifest.name));
  return all
    .filter((one) => !isHost(one) && one.manifest.name !== "@storytree/library" && Object.keys(one.manifest.dependencies ?? {}).some((name) => declaring.has(name)))
    .flatMap(({ dir }) => sources(root, dir))
    .filter((file) => {
      const text = readFileSync(path.join(root, file), "utf8");
      return LIBRARY_IMPORT.test(text) && BINDS_CONNECT.test(text) && !text.includes("useStoryKinds(");
    })
    .sort();
}

function fixtureWorkspace(t: TestContext): string {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-story-kind-openers-"));
  t.after(() => removeTemp(root));
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  const opens = `import { connect } from "@storytree/library";\nexport const open = () => connect({ url: "postgres://x" });\n`;
  write("packages/library/package.json", JSON.stringify({ name: "@storytree/library", dependencies: { "@s/ledger": "*" } }));
  write("packages/library/src/open.ts", opens);
  write("packages/ledger/package.json", JSON.stringify({ name: "@s/ledger", storytree: { storyKinds: [{ from: "./kinds", export: "ledgerKinds" }] } }));
  write("packages/user/package.json", JSON.stringify({ name: "@s/user", dependencies: { "@s/ledger": "*", "@storytree/library": "*" } }));
  write("packages/user/src/open.ts", opens);
  write("packages/user/src/lazy.mjs", `export async function open() {\n  const [{ connect }] = await Promise.all([import('@storytree/library')]);\n  return connect({});\n}\n`);
  write("packages/user/src/handed.ts", `import { connect, useStoryKinds } from "@storytree/library";\nimport { ledgerKinds } from "@s/ledger/kinds";\nuseStoryKinds(ledgerKinds);\nexport const open = () => connect({});\n`);
  write("packages/user/src/typed.ts", `import type { Storytree } from "@storytree/library";\nexport const close = (storytree: Storytree) => storytree.close();\n`);
  write("packages/user/src/open.test.ts", opens);
  write("packages/user/src/testing/pg.ts", opens);
  write("packages/user/src/subpath.ts", `import { connect } from "@storytree/library/reads";\nexport { connect };\n`);
  write("packages/other/package.json", JSON.stringify({ name: "@s/other", dependencies: { "@storytree/library": "*" } }));
  write("packages/other/src/open.ts", opens);
  write("apps/host/package.json", JSON.stringify({ name: "@s/host", imports: { "#parts/storyKinds": "./src/parts/story-kinds.ts" }, dependencies: { "@s/ledger": "*" } }));
  write("apps/host/src/open.ts", opens);
  return root;
}

test("3.3 · every host package maps #parts/storyKinds, and each of its process entries imports #parts/storyKinds and calls useStoryKinds before any connect call it makes", () => {
  assert.deepEqual(workspaces(REPO).filter(isHost).map(({ dir }) => dir).sort(), Object.keys(ENTRIES).sort(), "a new host's process entries are named here");
  const missing = Object.entries(ENTRIES).flatMap(([host, entries]) => {
    const manifest = JSON.parse(readFileSync(path.join(REPO, host, "package.json"), "utf8")) as Manifest;
    const unmapped = Object.hasOwn(manifest.imports ?? {}, "#parts/storyKinds") ? [] : [`${host}/package.json maps no #parts/storyKinds`];
    return [...unmapped, ...entries.flatMap((entry) => {
      const text = readFileSync(path.join(REPO, host, entry), "utf8");
      const handed = text.indexOf("useStoryKinds(");
      const connects = text.search(/(?<![\w.])connect\(/);
      return text.includes("#parts/storyKinds") && handed >= 0 && (connects < 0 || handed < connects) ? [] : [`${host}/${entry} does not hand #parts/storyKinds to useStoryKinds before it connects`];
    })];
  });
  assert.deepEqual(missing, []);
});

test("3.3 · no production library opener outside a host, in a package depending on a story whose manifest declares storyKinds, leaves the story's kinds unhanded; a fixture workspace's unhanded openers are named", (t) => {
  assert.deepEqual(unhandedOpeners(REPO), []);
  assert.deepEqual(unhandedOpeners(fixtureWorkspace(t)), ["packages/user/src/lazy.mjs", "packages/user/src/open.ts"]);
});
