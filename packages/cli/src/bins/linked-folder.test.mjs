import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const PROGRAM = "packages/cli/src/bins/build.ts";
const TSX = import.meta.resolve("tsx");

const temp = mkdtempSync(path.join(tmpdir(), "linked-command-"));
const linked = path.join(temp, "linked");
symlinkSync(ROOT, linked, "junction");
after(async () => {
  unlinkSync(linked);
  await removeTemp(temp);
});

const stands = {
  esbuild: `export const build = async ({ entryPoints, outdir }) => console.log("stand-in: build of " + Object.keys(entryPoints).join() + " into " + outdir);`,
  "app-setup/bins": `export const LAUNCHER_PROGRAM = "stand-in-launcher";
export const partsFromList = () => ({});
export const stageNativeProbes = async () => {};
export const buildLauncher = () => {};`,
  "map/tree-sitter-bundle": `export const embedTreeSitterWasm = () => ({});`,
};

const standIns = `data:text/javascript,${encodeURIComponent(`import { registerHooks } from "node:module";
const modules = ${JSON.stringify(stands)};
registerHooks({ resolve(specifier, context, nextResolve) {
  const stood = Object.keys(modules).find((end) => specifier === end || specifier.endsWith("/" + end));
  if (!context.parentURL?.endsWith(${JSON.stringify(`/${PROGRAM}`)}) || stood === undefined) return nextResolve(specifier, context);
  return { url: "data:text/javascript," + encodeURIComponent(modules[stood]), shortCircuit: true };
} });`)}`;

function start(folder) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ["--import", TSX, "--import", standIns, path.join(folder, PROGRAM)], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("16.4 · bins/build.ts started through a linked folder builds the command into the package's dist and says so, as by its real path", async () => {
  const [real, through] = await Promise.all([start(ROOT), start(linked)]);
  assert.deepEqual(real, {
    status: 0,
    stdout: `stand-in: build of storytree into ${path.join(ROOT, "packages", "cli", "dist")}\nbuilt ${path.join("packages", "cli", "dist", "storytree.mjs")}\n`,
    stderr: "",
  });
  assert.deepEqual(through, real);
});
