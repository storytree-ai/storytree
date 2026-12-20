import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp, retryStep } from "@storytree/test-waits";

import { codeDistance } from "./code-distance.js";

test("3.5 · CommonJS bundled schema errors explain source-run recovery and installed-app updates with a pending release or without one", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-bundled-schema-"));
  try {
    const require = createRequire(import.meta.url);
    const { buildSync } = createRequire(require.resolve("tsx"))("esbuild");
    const bundle = path.join(folder, "errors.cjs");
    buildSync({
      entryPoints: [fileURLToPath(new URL("./errors.ts", import.meta.url))],
      outfile: bundle, bundle: true, platform: "node", format: "cjs", logLevel: "silent",
    });
    const bundled = require(bundle) as typeof import("./errors.js") & {
      setInstalledAppUpdate?: (reader: (() => { readonly version: string; readonly next?: string }) | undefined) => void;
    };
    const { NewerSchemaError } = bundled;
    const error = new NewerSchemaError("story_newer", "story", 2, 1);
    assert.ok(error instanceof Error);
    assert.equal(error.name, "NewerSchemaError");
    assert.deepEqual(
      { id: error.id, type: error.type, version: error.version, knownVersion: error.knownVersion },
      { id: "story_newer", type: "story", version: 2, knownVersion: 1 },
    );
    assert.match(error.message, /schema version 2.*newer than version 1/);
    assert.match(error.message, /distance from locally fetched origin\/main is unknown/);
    assert.match(error.message, /git pull/);
    assert.match(error.message, /pnpm install/);
    assert.match(error.message, /restart the MCP server from a current worktree/);
    try {
      bundled.setInstalledAppUpdate?.(() => ({ version: "0.3.3545", next: "0.3.3556" }));
      const pending = new NewerSchemaError("story_newer", "story", 2, 1);
      bundled.setInstalledAppUpdate?.(() => ({ version: "0.3.3545" }));
      const newest = new NewerSchemaError("story_newer", "story", 2, 1);
      assert.deepEqual(
        { pending: pending.message, newest: newest.message },
        {
          pending: 'record "story_newer" (story) was written on schema version 2, which is newer than version 1, the newest story version this code knows: it is refused rather than guessed at. This installed storytree is version 0.3.3545; version 0.3.3556 is ready to install. Quit and reopen storytree to install the update.',
          newest: 'record "story_newer" (story) was written on schema version 2, which is newer than version 1, the newest story version this code knows: it is refused rather than guessed at. This installed storytree is version 0.3.3545. Quit and reopen storytree to install the newest release.',
        },
      );
    } finally {
      bundled.setInstalledAppUpdate?.(undefined);
    }
  } finally {
    await removeTemp(folder);
  }
});

test("3.5 · code distance stays pinned to loaded code after the checkout advances, and follows fetched main", async (t: TestContext) => {
  const retryTest = { diagnostic: (message: string) => t.diagnostic(message), ...(t.filePath === undefined ? {} : { filePath: t.filePath }) };
  const timedOutRead = (error: unknown) => error instanceof assert.AssertionError && error.actual === undefined;
  const expectNumber = (what: string, step: () => void) => retryStep(retryTest, what, step, { retries: 2, retryable: timedOutRead });
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-code-distance-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    git("init", "-q");
    git("config", "user.name", "Schema test");
    git("config", "user.email", "schema@example.test");
    const source = path.join(folder, "source.ts");
    writeFileSync(source, "// first version\n");
    git("add", "source.ts");
    git("-c", "commit.gpgsign=false", "commit", "-qm", "initial");
    let distance = codeDistance(source);
    assert.equal(distance(), undefined, "origin/main has not been fetched");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    let reads = 0;
    await expectNumber("distance at fetched main", () => {
      if (reads++ > 0) distance = codeDistance(source);
      assert.equal(distance(), 0);
    });

    git("-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "one ahead");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    await expectNumber("distance one ahead", () => assert.equal(distance(), 1, "advancing the checkout does not update code already loaded"));
    git("-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "two ahead");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    await expectNumber("distance two ahead", () => assert.equal(distance(), 2, "a later fetch changes the reference, not the loaded revision"));
    await expectNumber("restarted distance", () => assert.equal(codeDistance(source)(), 0, "restarted code reads the updated checkout"));

    const bundle = path.join(folder, "bundle.mjs");
    writeFileSync(bundle, "// installed build of unknown age\n");
    assert.equal(codeDistance(bundle)(), undefined, "an untracked installed bundle cannot borrow a containing checkout's revision");
    git("update-ref", "-d", "refs/remotes/origin/main");
    assert.equal(distance(), undefined, "losing the reference cannot mask the schema refusal");
  } finally {
    await removeTemp(folder);
  }
});

test("3.5 · code outside a checkout has no invented commit distance", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-code-distance-"));
  try {
    const source = path.join(folder, "installed.mjs");
    writeFileSync(source, "// installed build\n");
    assert.equal(codeDistance(source)(), undefined);
  } finally {
    await removeTemp(folder);
  }
});
