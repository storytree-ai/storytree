import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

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
  test("4.55 · tools.mjs started through a linked folder does as by its real path: on Windows it builds the desktop's tools beside itself and exits 1 naming the licence its folder lacks, and elsewhere it exits 1 saying they are built for Windows only, building nothing", async () => {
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
    if (process.platform === "win32") {
      assert.match(real.stdout, /^tools: storytree commands \(buildBins\) START\ntools: storytree commands \(buildBins\) done \(N ms\)\ntools: delivery helper bundle START\ntools: delivery helper bundle done \(N ms\)\n/);
      assert.match(real.stderr, /ENOENT[^\n]*onnxruntime-LICENSE/);
      assert.deepEqual(real.built, ["storytree.mjs", "storytree-mcp.mjs", "storytree-deliver.mjs"]);
    } else {
      assert.match(real.stderr, /Error: [^\n]*Windows/);
      assert.equal(real.stdout, "");
      assert.deepEqual(real.built, []);
    }
    assert.deepEqual(await stage(linked), real);
  });
});
