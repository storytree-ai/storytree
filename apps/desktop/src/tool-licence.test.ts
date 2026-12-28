import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { NODE_VERSION } from "@storytree/app-setup/deliver";
import { removeTemp } from "@storytree/test-waits";

const NODE_24_24_0_LICENSE_SHA256 = "0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b";
const desktop = fileURLToPath(new URL("..", import.meta.url));
const native = "bin/napi-v6/linux/x64";

const deliver = `import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
export const NODE_VERSION = ${JSON.stringify(NODE_VERSION)};
export const linuxRuntime = () => ({}), macRuntime = linuxRuntime, windowsRuntime = linuxRuntime;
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
  "onnxruntime-node": { "dist/index.js": "", [`${native}/onnxruntime_binding.node`]: "", [`${native}/libonnxruntime.so.1`]: "" },
  "onnxruntime-common": { "dist/index.js": "" },
  sharp: { "dist/index.js": "" },
  "@img/sharp-linux-x64": {},
};

test("4.57 · the desktop's tool staging puts the pinned Node version's own licence in the payload as NODE-LICENSE, there before the manifest is written, with nothing fetched", async () => {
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
await stageTools("linux");\n`);
    const env = { ...process.env, STORYTREE_RELEASE_VERSION: undefined };
    const run = await new Promise<{ code: unknown; output: string }>((resolve) => {
      execFile(process.execPath, ["stage.mjs"], { cwd: dir, env, timeout: 60_000 }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, output: stdout + stderr }));
    });
    assert.equal(run.code, 0, run.output);
    const payload = path.join(dir, "dist", "agent-tools", "x64");
    assert.equal(readFileSync(path.join(payload, "licence-at-manifest"), "utf8"), NODE_24_24_0_LICENSE_SHA256, "the licence the manifest is written over");
    assert.equal(createHash("sha256").update(readFileSync(path.join(payload, "NODE-LICENSE"))).digest("hex"), NODE_24_24_0_LICENSE_SHA256);
  } finally { await removeTemp(dir); }
});
