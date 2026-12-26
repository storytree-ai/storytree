import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const RUNNING = "packages/service-host/src/running";

const temp = realpathSync(mkdtempSync(path.join(tmpdir(), "linked-services-")));
const linked = path.join(temp, "linked");
symlinkSync(ROOT, linked, "junction");
after(async () => {
  unlinkSync(linked);
  await removeTemp(temp);
});

const home = path.join(temp, "home");
const ownEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:STORYTREE_|NODE_TEST_CONTEXT$)/i.test(name)));
const env = { ...ownEnv, HOME: home, USERPROFILE: home, STORYTREE_HOME: path.join(home, ".storytree") };
mkdirSync(home);

function write(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const host = path.join(temp, "host");
const part = path.join(host, "node_modules", "@s", "voice");
write(path.join(host, "package.json"), JSON.stringify({ name: "host", dependencies: { "@s/voice": "*" } }));
write(path.join(part, "package.json"), JSON.stringify({ name: "@s/voice", type: "module", exports: { "./services": "./services.js" }, storytree: { services: [{ name: "listen", from: "./services", export: "listen", run: "always" }] } }));
write(path.join(part, "services.js"), 'export const listen = { start({ folder, log }) { log("stand-in service started in " + folder); } };\n');

function start(folder, program, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), path.join(folder, RUNNING, program), ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const service = { id: "voice/listen", part: "voice", name: "listen", run: "always", folder: part, from: { module: "@s/voice/services", export: "listen", host } };

describe("a service host program started through a linked folder", { concurrency: 2 }, () => {
  test("1.6 · child.ts started through a linked folder runs its service, as by its real path", async () => {
    const args = [JSON.stringify({ service, home })];
    const [real, through] = await Promise.all([start(ROOT, "child.ts", args), start(linked, "child.ts", args)]);
    assert.deepEqual(real, { status: 0, stdout: `stand-in service started in ${part}\n`, stderr: "" });
    assert.deepEqual(through, real);
  });

  test("1.6 · declared.ts started through a linked folder prints the mounted services, as by its real path", async () => {
    const args = [host, home];
    const [real, through] = await Promise.all([start(ROOT, "declared.ts", args), start(linked, "declared.ts", args)]);
    assert.deepEqual({ status: real.status, stderr: real.stderr }, { status: 0, stderr: "" }, real.stdout);
    assert.deepEqual(JSON.parse(real.stdout), { services: [{ ...service, on: false }], off: [] });
    assert.deepEqual(through, real);
  });
});
