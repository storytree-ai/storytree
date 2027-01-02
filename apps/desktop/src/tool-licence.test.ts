import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { NODE_VERSION } from "@storytree/app-setup/deliver";
import { removeTemp } from "@storytree/test-waits";

const NODE_24_24_0_LICENSE_SHA256 = "0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b";
const desktop = fileURLToPath(new URL("..", import.meta.url));
const natives = ["x64", "arm64"].map((arch) => `bin/napi-v6/win32/${arch}`);

const deliver = `import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
export const NODE_VERSION = ${JSON.stringify(NODE_VERSION)};
export const windowsRuntime = () => ({});
export const linuxRuntime = windowsRuntime, macRuntime = windowsRuntime;
export const stageRuntime = async (file) => writeFileSync(file, "");
export const writePayloadManifest = (dir) => {
  const licence = path.join(dir, "NODE-LICENSE");
  writeFileSync(path.join(dir, "licence-at-manifest"), existsSync(licence) ? createHash("sha256").update(readFileSync(licence)).digest("hex") : "no NODE-LICENSE");
};`;

const standIns: Record<string, Record<string, string>> = {
  "@storytree/app-setup": {
    "bins.js": "export const buildBins = () => {}, buildLauncher = buildBins, stageNativeProbes = buildBins, ENTRY_BANNER = '', LAUNCHER_PROGRAM = '';",
    "deliver.js": deliver,
  },
  esbuild: { "index.js": "export const build = async () => {};" },
  "@huggingface/transformers": { "dist/transformers.node.mjs": "", "dist/transformers.node.cjs": "" },
  "onnxruntime-node": { "dist/index.js": "", ...Object.fromEntries(natives.flatMap((native) => [[`${native}/onnxruntime_binding.node`, ""], [`${native}/onnxruntime.dll`, ""]])) },
  "onnxruntime-common": { "dist/index.js": "" },
  sharp: { "dist/index.js": "" },
  "@img/sharp-win32-x64": {},
  "@img/sharp-win32-arm64": {},
};

async function stage(platform: string, check: (dir: string, run: { code: unknown; output: string }) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree tool payload "));
  try {
    for (const name of ["tools.mjs", "started-directly.mjs", "licenses"]) cpSync(path.join(desktop, name), path.join(dir, name), { recursive: true });
    for (const [name, files] of Object.entries(standIns)) {
      const manifest = { name, version: "1.0.0", type: "module", main: "index.js", ...(name === "@storytree/app-setup" ? { exports: { "./bins": "./bins.js", "./deliver": "./deliver.js" } } : {}) };
      for (const [file, text] of Object.entries({ "package.json": JSON.stringify(manifest), ...files })) {
        const target = path.join(dir, "node_modules", name, file);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, text);
      }
    }
    writeFileSync(path.join(dir, "stage.mjs"), `globalThis.fetch = async (url) => { throw new Error("nothing is fetched in this test: " + url); };
const { stageTools } = await import("./tools.mjs");
await stageTools(${JSON.stringify(platform)});\n`);
    const env = { ...process.env, STORYTREE_RELEASE_VERSION: undefined };
    const run = await new Promise<{ code: unknown; output: string }>((resolve) => {
      execFile(process.execPath, ["stage.mjs"], { cwd: dir, env, timeout: 60_000 }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, output: stdout + stderr }));
    });
    check(dir, run);
  } finally { await removeTemp(dir); }
}

test("4.57 · the desktop's tool staging puts the pinned Node version's own licence in the payload as NODE-LICENSE, there before the manifest is written, with nothing fetched", async () => {
  await stage("win32", (dir, run) => {
    assert.equal(run.code, 0, run.output);
    for (const arch of ["x64", "arm64"]) {
      const payload = path.join(dir, "dist", "agent-tools", arch);
      assert.equal(readFileSync(path.join(payload, "licence-at-manifest"), "utf8"), NODE_24_24_0_LICENSE_SHA256, `the licence the ${arch} manifest is written over`);
      assert.equal(createHash("sha256").update(readFileSync(path.join(payload, "NODE-LICENSE"))).digest("hex"), NODE_24_24_0_LICENSE_SHA256);
    }
  });
});

test("4.22 · staging the desktop's tools for any system but Windows is refused, saying they are built for Windows and naming the system asked for, and stages nothing", async () => {
  for (const platform of ["linux", "darwin", "freebsd"]) {
    await stage(platform, (dir, run) => {
      assert.notEqual(run.code, 0, `${platform}: ${run.output}`);
      assert.match(run.output, new RegExp(`Error: (?=[^\\n]*Windows)[^\\n]*\\b${platform}\\b`), platform);
      assert.equal(existsSync(path.join(dir, "dist", "agent-tools")), false, platform);
    });
  }
});
