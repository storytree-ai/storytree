import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp, runNode } from "@storytree/test-waits";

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

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:STORYTREE_|GITHUB_|RUNNER_|NODE_TEST_CONTEXT$)/i.test(name)));

const start = (program, { imports = [], args = [], extra = {} } = {}) => runNode([...imports, program, ...args], { cwd: temp, env: { ...env, ...extra }, timeout: 180_000 });

const untimed = (text) => text.replace(/\(\d+ ms/g, "(N ms");

describe("a desktop release program started through a linked folder", () => {
  const app = path.join(temp, "checkout");
  const built = path.join(app, "dist", "agent-tools", "common");
  let linked;

  before(() => {
    mkdirSync(app);
    for (const name of readdirSync(APP).filter((each) => each.endsWith(".mjs"))) copyFileSync(path.join(APP, name), path.join(app, name));
    link(path.join(APP, "node_modules"), path.join("checkout", "node_modules"));
    linked = link(app, "linked-checkout");
  });

  const onSystem = (system) => {
    const preload = path.join(app, `on-${system}.mjs`);
    writeFileSync(preload, [
      'await import("@storytree/app-setup/bins");',
      'await import("@storytree/app-setup/deliver");',
      'await (await import("esbuild")).transform("");',
      `Object.defineProperty(process, "platform", { value: "${system}" });`,
      "",
    ].join("\n"));
    return pathToFileURL(preload).href;
  };

  const stage = async (system, folder) => {
    await removeTemp(path.join(app, "dist"));
    const result = await start(path.join(folder, "tools.mjs"), { imports: ["--import", TSX, "--import", onSystem(system)], extra: { NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://127.0.0.1:9" } });
    return {
      status: result.status,
      stdout: untimed(result.stdout),
      stderr: untimed(result.stderr),
      built: ["storytree.mjs", "storytree-mcp.mjs", "storytree-deliver.mjs"].filter((name) => existsSync(path.join(built, name))),
    };
  };

  test("4.55 · tools.mjs started through a linked folder on Windows does as by its real path: builds the desktop's tools beside itself and exits 1 naming the licence its folder lacks", async () => {
    const real = await stage("win32", app);
    assert.equal(real.status, 1, real.stdout + real.stderr);
    assert.match(real.stdout, /^tools: storytree commands \(buildBins\) START\ntools: storytree commands \(buildBins\) done \(N ms\)\ntools: delivery helper bundle START\ntools: delivery helper bundle done \(N ms\)\n/);
    assert.match(real.stderr, /ENOENT[^\n]*onnxruntime-LICENSE/);
    assert.deepEqual(real.built, ["storytree.mjs", "storytree-mcp.mjs", "storytree-deliver.mjs"]);
    assert.deepEqual(await stage("win32", linked), real);
  });

  test("4.55 · tools.mjs started through a linked folder off Windows does as by its real path: exits 1 saying the tools are built for Windows only, building nothing", async () => {
    const real = await stage("linux", app);
    assert.equal(real.status, 1, real.stdout + real.stderr);
    assert.match(real.stderr, /Error: [^\n]*Windows[^\n]*\blinux\b/);
    assert.equal(real.stdout, "");
    assert.deepEqual(real.built, []);
    assert.deepEqual(await stage("linux", linked), real);
  });
});
