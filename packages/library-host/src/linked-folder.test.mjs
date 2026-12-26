import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));

const temp = mkdtempSync(path.join(tmpdir(), "linked-host-"));
const linked = path.join(temp, "linked");
symlinkSync(PACKAGE, linked, "junction");
after(async () => {
  unlinkSync(linked);
  await removeTemp(temp);
});

const standInBucket = `export const gcloudBucket = ({ project }) => ({
  async list(pattern) { throw new Error("stand-in bucket of " + project + ": no backup at " + pattern); },
  async download() { throw new Error("stand-in bucket: nothing to download"); },
});`;

const standingIn = `data:text/javascript,${encodeURIComponent(`import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, nextResolve) {
  return specifier === "./pull-offline.mjs" && context.parentURL?.endsWith("/src/verify-offbox.mjs")
    ? { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(standInBucket)}`)}, shortCircuit: true }
    : nextResolve(specifier, context);
} });`)}`;

const home = path.join(temp, "home");
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:STORYTREE_|NODE_TEST_CONTEXT$|CLOUDSDK_|GOOGLE_)/i.test(name))), HOME: home, USERPROFILE: home };

function start(folder, program, { imports = [], args = [] }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...imports, path.join(folder, "src", program), ...args], { cwd: temp, env, timeout: 60_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const CASES = [
  {
    program: "verify-offbox.mjs",
    does: "asks the bucket for its backups and fails saying why",
    options: { imports: ["--import", standingIn], args: ["--project", "planted-project", "--state", path.join(temp, "state")] },
    stderr: "stand-in bucket of planted-project: no backup at backups/**\n",
  },
  {
    program: "pull-offline.mjs",
    does: "given no folder to write to fails saying so",
    options: { args: [] },
    stderr: "Give --out <folder>, the offline disk to write to\n",
  },
];

describe("an off-box copy program started through a linked folder", { concurrency: 2 }, () => {
  for (const { program, does, options, stderr } of CASES) {
    test(`2.6 · ${program} started through a linked folder ${does} and exits 1, as by its real path`, async () => {
      const real = await start(PACKAGE, program, options);
      assert.deepEqual(real, { status: 1, stdout: "", stderr });
      assert.deepEqual(await start(linked, program, options), real);
    });
  }
});
