import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const APP = fileURLToPath(new URL("../", import.meta.url));
const TSX = import.meta.resolve("tsx");

const temp = realpathSync.native(mkdtempSync(path.join(tmpdir(), "linked-desktop-")));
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
    const child = spawn(process.execPath, [...imports, program, ...args], { cwd: temp, env: { ...env, ...extra }, timeout: 180_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const untimed = (text) => text.replace(/\(\d+ ms/g, "(N ms");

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

  test("4.55 · tools.mjs started through a linked folder builds the desktop's tools beside itself and exits 1 naming the licence its folder lacks, as by its real path", async () => {
    const app = path.join(temp, "checkout");
    mkdirSync(app);
    for (const name of readdirSync(APP).filter((each) => each.endsWith(".mjs"))) copyFileSync(path.join(APP, name), path.join(app, name));
    link(path.join(APP, "node_modules"), path.join("checkout", "node_modules"));
    const linked = link(app, "linked-checkout");
    const built = path.join(app, "dist", "agent-tools", "common");
    const stage = async (folder) => {
      await removeTemp(path.join(app, "dist"));
      const result = await start(path.join(folder, "tools.mjs"), { imports: ["--import", TSX], extra: { NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://127.0.0.1:9" } });
      return {
        status: result.status,
        stdout: untimed(result.stdout),
        stderr: untimed(result.stderr),
        built: ["storytree.mjs", "storytree-mcp.mjs", "storytree-deliver.mjs"].filter((name) => existsSync(path.join(built, name))),
      };
    };

    const real = await stage(app);
    assert.equal(real.status, 1, real.stdout + real.stderr);
    assert.match(real.stdout, /^tools: storytree commands \(buildBins\) START\ntools: storytree commands \(buildBins\) done \(N ms\)\ntools: delivery helper bundle START\ntools: delivery helper bundle done \(N ms\)\n/);
    assert.match(real.stderr, /ENOENT[^\n]*onnxruntime-LICENSE/);
    assert.deepEqual(real.built, ["storytree.mjs", "storytree-mcp.mjs", "storytree-deliver.mjs"]);
    assert.deepEqual(await stage(linked), real);
  });
});
