import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { removeTemp } from "@storytree/test-waits";

const ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const TSX = import.meta.resolve("tsx");
const RUN = "packages/forest-world/src/layout-measures/benchmark.ts";
const BUILD = "packages/forest-world/testing/sheet-overlays/build.mjs";

const temp = realpathSync.native(mkdtempSync(path.join(tmpdir(), "linked-drawing-")));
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

const linked = link(ROOT, path.join(temp, "linked"));

const ownEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));

function start(folder, program, { args = [], imports = [], cwd = ROOT }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...imports.flatMap((each) => ["--import", each]), path.join(folder, program), ...args], { cwd, env: ownEnv, stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function plantedCheckout() {
  const checkout = path.join(temp, "checkout");
  const own = path.join(checkout, "packages", "forest-world");
  const overlays = path.join(own, "testing", "sheet-overlays");
  const pictures = path.join(checkout, "packages", "browser-pictures");
  for (const folder of [overlays, pictures, path.join(own, "node_modules", "@storytree"), path.join(pictures, "node_modules")]) mkdirSync(folder, { recursive: true });
  copyFileSync(path.join(ROOT, BUILD), path.join(checkout, BUILD));
  cpSync(path.join(ROOT, "packages", "browser-pictures", "src"), path.join(pictures, "src"), { recursive: true });
  copyFileSync(path.join(ROOT, "packages", "browser-pictures", "package.json"), path.join(pictures, "package.json"));
  writeFileSync(path.join(checkout, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(path.join(checkout, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
  writeFileSync(path.join(overlays, "page.tsx"), `const planted: string = "planted sheet page";\ndocument.title = planted;\n`);
  link(realpathSync.native(path.join(ROOT, "packages", "forest-world", "node_modules", "esbuild")), path.join(own, "node_modules", "esbuild"));
  link(pictures, path.join(own, "node_modules", "@storytree", "browser-pictures"));
  link(realpathSync.native(path.join(ROOT, "packages", "browser-pictures", "node_modules", "playwright-core")), path.join(pictures, "node_modules", "playwright-core"));
  return checkout;
}

function reading({ status, stdout, stderr }) {
  if (stdout === "") return { status, stderr, layout: "nothing printed" };
  const { islands, lanes, ...measured } = JSON.parse(stdout);
  return { status, stderr, layout: { islands, lanes, ...Object.fromEntries(Object.entries(measured).map(([name, value]) => [name, value > 0 ? "measured" : value])) } };
}

describe("a drawing engine program started through a linked folder", { concurrency: 2 }, () => {
  test("6.3 · layout-measures/benchmark.ts started through a linked folder lays out the seed and prints its reading, as by its real path", async () => {
    const options = { imports: [TSX], args: ["five-story-row"] };
    const [real, through] = await Promise.all([start(ROOT, RUN, options), start(linked, RUN, options)]);
    assert.deepEqual(reading(real), { status: 0, stderr: "", layout: { islands: 5, lanes: 4, layout: "measured", routing: "measured", peak: "measured" } }, real.stdout + real.stderr);
    assert.deepEqual(reading(through), reading(real));
  });

  test("6.3 · testing/sheet-overlays/build.mjs started through a linked folder writes the page and its bundle into its checkout's build folder, as by its real path", async () => {
    const checkout = plantedCheckout();
    const linkedCheckout = link(checkout, path.join(temp, "linked-checkout"));
    const out = path.join(checkout, ".evidence-builds", "packages", "forest-world", "testing", "sheet-overlays");
    const build = async (folder) => {
      await removeTemp(path.join(checkout, ".evidence-builds"));
      const answer = await start(folder, BUILD, { imports: [TSX], cwd: checkout });
      assert.equal(answer.status, 0, answer.stdout + answer.stderr);
      const built = existsSync(out) ? Object.fromEntries(readdirSync(out).sort().map((file) => [file, readFileSync(path.join(out, file), "utf8")])) : {};
      return { ...answer, built };
    };

    const real = await build(checkout);
    assert.deepEqual({ status: real.status, stdout: real.stdout, stderr: real.stderr }, { status: 0, stdout: "", stderr: "" });
    assert.deepEqual(Object.keys(real.built), ["bundle.js", "bundle.js.map", "index.html"]);
    const document = { title: "" };
    runInNewContext(real.built["bundle.js"], { document });
    assert.equal(document.title, "planted sheet page");
    assert.match(real.built["index.html"], /<div id="globe"><\/div><script src="\/bundle\.js"><\/script>/);
    assert.deepEqual(await build(linkedCheckout), real);
  });
});
