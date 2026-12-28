import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const oldFactory = fileURLToPath(new URL("./fixtures/old-factory/", import.meta.url));
const BOUND_MS = 30_000;

function install(cwd) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(npm_|pnpm_|CI$)/i.test(key)));
  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", ["install"], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let output = "", killed = false;
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const timer = setTimeout(() => { killed = true; child.kill("SIGKILL"); }, BOUND_MS);
    child.on("error", reject);
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, killed, output }); });
  });
}

test("14.9 · pnpm install under the factory's own pnpm and workspace settings, in a worktree whose modules directory must be purged, finishes on an unanswered input and reinstalls the dependency", { skip: process.platform === "win32" && "platform:posix: the box's lanes run pnpm through corepack on POSIX", timeout: 120_000 }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "install-purge-"));
  t.after(() => removeTemp(scratch));
  const { packageManager } = JSON.parse(await readFile(join(oldFactory, "package.json.txt"), "utf8"));
  await writeFile(join(scratch, "package.json"), JSON.stringify({ name: "r", private: true, packageManager, dependencies: { dep: "file:./dep" } }));
  await copyFile(join(oldFactory, "pnpm-workspace.yaml.txt"), join(scratch, "pnpm-workspace.yaml"));
  await mkdir(join(scratch, "dep"));
  await writeFile(join(scratch, "dep", "package.json"), JSON.stringify({ name: "dep", version: "1.0.0" }));

  const first = await install(scratch);
  assert.equal(first.code, 0, `the first install failed (setup): ${first.output}`);
  assert.ok(existsSync(join(scratch, "node_modules", "dep")), "the first install links dep");

  await writeFile(join(scratch, ".npmrc"), "virtual-store-dir=node_modules/.pnpm2\n");
  const second = await install(scratch);

  assert.equal(second.killed, false, `pnpm install was still waiting after ${BOUND_MS} ms on input nobody answers: ${second.output}`);
  assert.equal(second.code, 0, second.output);
  assert.ok(existsSync(join(scratch, "node_modules", ".pnpm2")), `the modules were reinstalled under the new virtual store: ${second.output}`);
  assert.ok(existsSync(join(scratch, "node_modules", "dep", "package.json")), `dep was reinstalled: ${second.output}`);
});
