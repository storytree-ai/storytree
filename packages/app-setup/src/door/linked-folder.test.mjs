import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const TSX = import.meta.resolve("tsx");

const temp = mkdtempSync(path.join(tmpdir(), "linked-setup-"));
const linked = path.join(temp, "linked");
symlinkSync(ROOT, linked, "junction");
after(async () => {
  unlinkSync(linked);
  await removeTemp(temp);
});

const home = path.join(temp, "home");
const ownEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:STORYTREE_|POSTHOG_|NODE_TEST_CONTEXT$)/i.test(name)));
const env = { ...ownEnv, HOME: home, USERPROFILE: home, STORYTREE_HOME: path.join(home, ".storytree"), POSTHOG_QUERY_APIKEY: "stand-in-key" };

function standingIn(program, modules) {
  const code = `import { registerHooks } from "node:module";
const modules = ${JSON.stringify(modules)};
registerHooks({ resolve(specifier, context, nextResolve) {
  const stood = Object.keys(modules).find((end) => specifier.endsWith("/" + end));
  if (!context.parentURL?.endsWith(${JSON.stringify(`/${program}`)}) || stood === undefined) return nextResolve(specifier, context);
  return { url: "data:text/javascript," + encodeURIComponent(modules[stood]), shortCircuit: true };
} });`;
  return `data:text/javascript,${encodeURIComponent(code)}`;
}

function start(folder, program, { args = [], stands }) {
  const imports = stands === undefined ? [TSX] : [TSX, standingIn(program, stands)];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...imports.flatMap((each) => ["--import", each]), path.join(folder, program), ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const install = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const renderer = path.join(temp, "renderer");

const CASES = [
  {
    program: "packages/app-setup/src/door/build-bins.ts",
    does: "builds the bins into the package's dist and names each",
    options: { stands: { "bins/build.js": `import path from "node:path";
export const buildBins = async (outdir) => ({ storytree: path.join(outdir, "stand-in.mjs") });` } },
    expected: { status: 0, stdout: `built ${path.join("packages", "app-setup", "dist", "stand-in.mjs")}\n`, stderr: "" },
  },
  {
    program: "packages/app-setup/src/door/dev-home.ts",
    does: "asked for nothing prints its usage and exits 2",
    options: {},
    expected: { status: 2, stdout: "", stderr: "usage: dev-home <dir> --codex [--claude] | dev-home <dir> --remove\n" },
  },
  {
    program: "packages/app-setup/src/door/journey-aggregates.ts",
    does: "prints the aggregates it read for the installs asked",
    options: {
      args: ["--project", "12", "--days", "7", install],
      stands: { "journey-events/aggregate.js": `export const journeyQueryKey = async () => "stand-in-key";
export const readJourneyAggregates = async (asked) => ({ asked });` },
    },
    expected: { status: 0, stdout: `${JSON.stringify({ asked: { projectId: "12", queryKey: "stand-in-key", installIds: [install], days: 7 } }, null, 2)}\n`, stderr: "" },
  },
  {
    program: "packages/app-setup/testing/journey-events/build.mjs",
    does: "builds the capture's renderer into the folder asked",
    options: {
      args: [renderer],
      stands: { "apps/desktop/src/capture/index.ts": `export const buildCapture = async ({ dist, root }) => console.log("stand-in: buildCapture into " + dist + " from " + root);` },
    },
    expected: { status: 0, stdout: `stand-in: buildCapture into ${renderer} from ${ROOT}\n`, stderr: "" },
  },
];

describe("a Setup program started through a linked folder", { concurrency: 2 }, () => {
  for (const { program, does, options, expected } of CASES) {
    test(`19.5 · ${path.posix.basename(path.posix.dirname(program))}/${path.posix.basename(program)} started through a linked folder ${does}, as by its real path`, async () => {
      const [real, through] = await Promise.all([start(ROOT, program, options), start(linked, program, options)]);
      assert.deepEqual(real, expected);
      assert.deepEqual(through, real);
    });
  }
});
