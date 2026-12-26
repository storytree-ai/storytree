import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const PACKAGE = fileURLToPath(new URL("../../", import.meta.url));
const TSX = import.meta.resolve("tsx");

const temp = realpathSync.native(mkdtempSync(path.join(tmpdir(), "linked-setup-")));
const links = [];
after(async () => {
  for (const each of links.splice(0)) unlinkSync(each);
  await removeTemp(temp);
});

function link(target, at) {
  symlinkSync(target, at, "junction");
  links.push(at);
  return at;
}

const linkedRoot = link(ROOT, path.join(temp, "linked"));
const home = path.join(temp, "home");
const empty = path.join(temp, "empty");
mkdirSync(empty);
const ownEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:STORYTREE_|POSTHOG_|GOOGLE_|CLOUDSDK_|NODE_TEST_CONTEXT$)/i.test(name)));
const env = { ...ownEnv, HOME: home, USERPROFILE: home, STORYTREE_HOME: path.join(home, ".storytree") };
const noPrograms = { ...Object.fromEntries(Object.entries(env).filter(([name]) => !/^path$/i.test(name))), PATH: empty };

function start(program, { args = [], cwd = ROOT, imports = [TSX], vars = env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...imports.flatMap((each) => ["--import", each]), program, ...args], { cwd, env: vars, stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const install = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const CASES = [
  {
    program: "packages/app-setup/src/door/dev-home.ts",
    does: "asked for nothing prints its usage and exits 2",
    options: {},
    expected: { status: 2, stdout: "", stderr: "usage: dev-home <dir> --codex [--claude] | dev-home <dir> --remove\n" },
  },
  {
    program: "packages/app-setup/src/door/journey-aggregates.ts",
    does: "with no query key to be had says so and exits 1",
    options: { args: ["--project", "12", "--days", "7", install], cwd: temp, vars: noPrograms },
    expected: { status: 1, stdout: "", stderr: "No query-read key: set POSTHOG_QUERY_APIKEY or the secret posthog_query_apikey.\n" },
  },
];

const ENTRIES = [
  { built: "storytree-hook.mjs", source: ["app-setup", "src", "door", "storytree-hook.ts"] },
  { built: "storytree-setup.mjs", source: ["app-setup", "src", "door", "storytree-setup.ts"] },
  { built: "storytree-mcp.mjs", source: ["mcp-server", "src", "bins", "storytree-mcp.ts"] },
  { built: "storytree.mjs", source: ["cli", "src", "bins", "storytree.ts"] },
];

function plantedCheckout() {
  const checkout = path.join(temp, "checkout");
  const own = path.join(checkout, "packages", "app-setup");
  cpSync(path.join(PACKAGE, "src"), path.join(own, "src"), { recursive: true });
  for (const { built, source } of ENTRIES) {
    const file = path.join(checkout, "packages", ...source);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(path.join(checkout, "packages", source[0], "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(file, `const planted: string = "planted ${built}";\nconsole.log(planted);\n`);
  }
  link(path.join(PACKAGE, "node_modules"), path.join(own, "node_modules"));
  return checkout;
}

const untimed = (text) => text.replace(/\(\d+ ms/g, "(N ms");

describe("a Setup program started through a linked folder", { concurrency: 2 }, () => {
  for (const { program, does, options, expected } of CASES) {
    test(`19.5 · ${path.posix.basename(path.posix.dirname(program))}/${path.posix.basename(program)} started through a linked folder ${does}, as by its real path`, async () => {
      const [real, through] = await Promise.all([start(path.join(ROOT, program), options), start(path.join(linkedRoot, program), options)]);
      assert.deepEqual(real, expected);
      assert.deepEqual(through, real);
    });
  }

  test("19.5 · door/build-bins.ts started through a linked folder builds bins that run into its package's dist and names each, as by its real path", async () => {
    const checkout = plantedCheckout();
    const linked = link(checkout, path.join(temp, "linked-checkout"));
    const dist = path.join(checkout, "packages", "app-setup", "dist");
    const build = async (folder) => {
      await removeTemp(dist);
      const said = await start(path.join(folder, "packages", "app-setup", "src", "door", "build-bins.ts"), { cwd: checkout });
      assert.equal(said.status, 0, said.stdout + said.stderr);
      const ran = await Promise.all(ENTRIES.map(({ built }) => start(path.join(dist, built), { cwd: checkout, imports: [] })));
      return { status: said.status, stdout: said.stdout, stderr: untimed(said.stderr), ran };
    };

    const real = await build(checkout);
    const phases = ["bundle JavaScript", "stage native probes", ...(process.platform === "win32" ? ["compile Windows launcher"] : [])];
    assert.deepEqual(real, {
      status: 0,
      stdout: ENTRIES.map(({ built }) => `built ${path.join("packages", "app-setup", "dist", built)}\n`).join(""),
      stderr: phases.map((phase) => `buildBins: ${phase} START (N ms)\nbuildBins: ${phase} PASS (N ms)\n`).join(""),
      ran: ENTRIES.map(({ built }) => ({ status: 0, stdout: `planted ${built}\n`, stderr: "" })),
    });
    assert.deepEqual(await build(linked), real);
  });

  test("19.5 · journey-events/build.mjs started through a linked folder builds the capture's renderer into the folder asked and says so, as by its real path", async () => {
    const renderer = path.join(temp, "renderer");
    const build = async (folder) => {
      await removeTemp(renderer);
      const said = await start(path.join(folder, "packages/app-setup/testing/journey-events/build.mjs"), { args: [renderer] });
      return { ...said, built: existsSync(renderer) ? readdirSync(renderer).sort() : [] };
    };

    const real = await build(ROOT);
    assert.equal(real.status, 0, real.stdout + real.stderr);
    assert.equal(real.stdout, `Built ${ROOT}'s desktop page into ${renderer}.\n`, real.stderr);
    for (const name of ["index.html", "renderer.js", "road-worker.js", "territory-worker.js", "styles.css"]) assert.ok(real.built.includes(name), `${name} among ${real.built.join(", ")}`);
    assert.deepEqual(await build(linkedRoot), real);
  });
});
