import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const TSX = import.meta.resolve("tsx");
const RUN = "packages/forest-world/src/layout-measures/benchmark.ts";
const BUILD = "packages/forest-world/testing/sheet-overlays/build.mjs";

const temp = mkdtempSync(path.join(tmpdir(), "linked-drawing-"));
const linked = path.join(temp, "linked");
symlinkSync(ROOT, linked, "junction");
after(async () => {
  unlinkSync(linked);
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const ownEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));

function start(folder, program, { args = [], imports = [], env = {} }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...imports.flatMap((each) => ["--import", each]), path.join(folder, program), ...args], { cwd: ROOT, env: { ...ownEnv, ...env }, stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const stands = {
  "apps/desktop/src/capture/output.ts": `export const buildFolder = () => process.env.STAND_IN_OUT;`,
  esbuild: `import { writeFileSync } from "node:fs";
export const build = async ({ entryPoints, outfile }) => writeFileSync(outfile, "stand-in bundle of " + entryPoints.join());
export const stop = () => {};`,
};

const standIns = `data:text/javascript,${encodeURIComponent(`import { registerHooks } from "node:module";
const modules = ${JSON.stringify(stands)};
registerHooks({ resolve(specifier, context, nextResolve) {
  const stood = Object.keys(modules).find((end) => specifier === end || specifier.endsWith("/" + end));
  if (!context.parentURL?.endsWith(${JSON.stringify(`/${BUILD}`)}) || stood === undefined) return nextResolve(specifier, context);
  return { url: "data:text/javascript," + encodeURIComponent(modules[stood]), shortCircuit: true };
} });`)}`;

async function buildInto(folder, name) {
  const out = path.join(temp, name);
  const answer = await start(folder, BUILD, { imports: [standIns], env: { STAND_IN_OUT: out } });
  const built = existsSync(out) ? Object.fromEntries(readdirSync(out).sort().map((file) => [file, readFileSync(path.join(out, file), "utf8")])) : {};
  return { ...answer, built };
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

  test("6.3 · testing/sheet-overlays/build.mjs started through a linked folder writes the page and its bundle, as by its real path", async () => {
    const [real, through] = await Promise.all([buildInto(ROOT, "by-real-path"), buildInto(linked, "by-link")]);
    assert.deepEqual({ status: real.status, stdout: real.stdout, stderr: real.stderr }, { status: 0, stdout: "", stderr: "" });
    assert.deepEqual(Object.keys(real.built), ["bundle.js", "index.html"]);
    assert.equal(real.built["bundle.js"], `stand-in bundle of ${path.join(ROOT, "packages", "forest-world", "testing", "sheet-overlays", "page.tsx")}`);
    assert.match(real.built["index.html"], /<div id="globe"><\/div><script src="\/bundle\.js"><\/script>/);
    assert.deepEqual(through, real);
  });
});
