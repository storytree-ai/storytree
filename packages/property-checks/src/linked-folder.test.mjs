import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const TSX = import.meta.resolve("tsx");

const standInSpawn = `export function spawn(command, args, { env }) {
  process.stdout.write("spawned " + command + " " + args.join(" ") + " tier=" + env.STORYTREE_PROPERTY_TIER + "\\n");
  const child = { on(event, done) { if (event === "close") queueMicrotask(() => done(3)); return child; } };
  return child;
}`;

const standingIn = `data:text/javascript,${encodeURIComponent(`import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, nextResolve) {
  return specifier === "node:child_process" && context.parentURL?.endsWith("/src/nightly.ts")
    ? { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(standInSpawn)}`)}, shortCircuit: true }
    : nextResolve(specifier, context);
} });`)}`;

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:STORYTREE_|NODE_TEST_CONTEXT$)/i.test(name)));

function start(folder) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", TSX, "--import", standingIn, path.join(folder, "src", "nightly.ts")], { env, timeout: 60_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("3.3 · nightly.ts started through a linked folder runs the property checks and exits with their code, as by its real path", async (t) => {
  const temp = mkdtempSync(path.join(tmpdir(), "linked-nightly-"));
  const linked = path.join(temp, "linked");
  symlinkSync(PACKAGE, linked, "junction");
  t.after(async () => {
    unlinkSync(linked);
    await removeTemp(temp);
  });

  const [real, through] = await Promise.all([start(PACKAGE), start(linked)]);
  assert.equal(real.status, 3, real.stdout + real.stderr);
  assert.match(real.stdout, /^The nightly tier runs \d+ file\(s\) holding property checks: [^\n]+\nspawned pnpm test (?:[^ \n]+\.test\.[cm]?[jt]sx? )+tier=nightly\n$/);
  assert.deepEqual(through, real);
});
