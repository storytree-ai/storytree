import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const APP = fileURLToPath(new URL("../", import.meta.url));

const temp = mkdtempSync(path.join(tmpdir(), "linked-desktop-"));
const links = [];
after(async () => {
  for (const each of links.splice(0)) unlinkSync(each);
  await removeTemp(temp);
});

function link(target, name) {
  const at = path.join(temp, name);
  symlinkSync(target, at, "junction");
  links.push(at);
  return at;
}

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:STORYTREE_|APPLE_|(?:WIN_)?CSC_|GITHUB_|RUNNER_|NOTARY_|NODE_TEST_CONTEXT$)/i.test(name)));

function start(program, { imports = [], args = [], extra = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...imports, program, ...args], { cwd: temp, env: { ...env, ...extra }, timeout: 60_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const standIns = {
  "app-setup/bins": `export async function buildBins() { console.log("stand-in: the desktop tools' build was started"); process.exit(7); }
export const buildLauncher = () => {};
export const stageNativeProbes = async () => {};
export const ENTRY_BANNER = "";
export const LAUNCHER_PROGRAM = "stand-in";`,
  "app-setup/deliver": `export const linuxRuntime = () => {};
export const macRuntime = () => {};
export const windowsRuntime = () => {};
export const stageRuntime = async () => {};
export const writePayloadManifest = () => {};
export const NODE_VERSION = "0.0.0";`,
  esbuild: `export async function build() {}`,
};

const standingIn = `data:text/javascript,${encodeURIComponent(`import { registerHooks } from "node:module";
const standIns = new Map(Object.entries(${JSON.stringify(standIns)}));
registerHooks({ resolve(specifier, context, nextResolve) {
  const stood = [...standIns.keys()].find((end) => specifier === end || specifier.endsWith("/" + end));
  return stood !== undefined
    ? { url: "data:text/javascript," + encodeURIComponent(standIns.get(stood)), shortCircuit: true }
    : nextResolve(specifier, context);
} });`)}`;

describe("a desktop release program started through a linked folder", { concurrency: 2 }, () => {
  test("4.55 · mac-signing.mjs started through a linked folder writes the same signing mode to the job's output and exits 0, as by its real path", async () => {
    const linked = link(APP, "linked-app");
    const mode = async (folder, name) => {
      const output = path.join(temp, `${name}.output`);
      writeFileSync(output, "");
      const result = await start(path.join(folder, "mac-signing.mjs"), { args: ["mode"], extra: { GITHUB_OUTPUT: output } });
      return { ...result, wrote: readFileSync(output, "utf8") };
    };

    const real = await mode(APP, "mode-real");
    assert.deepEqual(real, { status: 0, stdout: "", stderr: "", wrote: "mode=ad-hoc\n" });
    assert.deepEqual(await mode(linked, "mode-linked"), real);
  });

  test("4.55 · tools.mjs started through a linked folder starts building the desktop's tools and exits with the build's code, as by its real path", async () => {
    const app = path.join(temp, "checkout");
    mkdirSync(app);
    for (const name of readdirSync(APP).filter((each) => each.endsWith(".mjs"))) copyFileSync(path.join(APP, name), path.join(app, name));
    const linked = link(app, "linked-checkout");
    const stage = (folder) => start(path.join(folder, "tools.mjs"), { imports: ["--import", standingIn] });

    const real = await stage(app);
    assert.deepEqual(real, { status: 7, stdout: "tools: storytree commands (buildBins) START\nstand-in: the desktop tools' build was started\n", stderr: "" });
    assert.deepEqual(await stage(linked), real);
  });
});
