import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const PROGRAM = "packages/plugin-loader/src/compose/parts-list.ts";

const temp = realpathSync(mkdtempSync(path.join(tmpdir(), "linked-parts-")));
const linked = path.join(temp, "linked");
symlinkSync(ROOT, linked, "junction");
after(async () => {
  unlinkSync(linked);
  await removeTemp(temp);
});

const ownEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_TEST_CONTEXT"));

function write(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

const host = path.join(temp, "host");
write(path.join(host, "package.json"), { name: "host", imports: { "#parts/verbs": "./verbs.ts" }, dependencies: { "@s/voice": "*" } });
write(path.join(host, "node_modules", "@s", "voice", "package.json"), { name: "@s/voice", exports: { "./verbs": "./verbs.js" }, storytree: { verbs: [{ from: "./verbs", export: "VOICE_VERBS" }] } });

function start(folder, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), path.join(folder, PROGRAM), ...args], { cwd: ROOT, env: ownEnv, stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

async function listInto(folder, name) {
  const file = path.join(temp, name);
  const answer = await start(folder, [host, file]);
  return { ...answer, list: existsSync(file) ? readFileSync(file, "utf8") : "no list written" };
}

describe("the parts-list step started through a linked folder", { concurrency: 2 }, () => {
  test("2.2 · parts-list.ts started through a linked folder writes the same list, as by its real path", async () => {
    const [real, through] = await Promise.all([listInto(ROOT, "by-real-path.json"), listInto(linked, "by-link.json")]);
    assert.deepEqual({ status: real.status, stdout: real.stdout, stderr: real.stderr }, { status: 0, stdout: "", stderr: "" });
    const { kinds, graph } = JSON.parse(real.list);
    assert.deepEqual({ kinds, graph }, { kinds: { verbs: [{ module: "@s/voice/verbs", export: "VOICE_VERBS", owner: "voice" }] }, graph: { voice: [] } });
    assert.deepEqual(through, real);
  });

  test("2.2 · parts-list.ts started through a linked folder with no list file refuses with its usage, as by its real path", async () => {
    const [real, through] = await Promise.all([start(ROOT, [host]), start(linked, [host])]);
    assert.equal(real.status, 1, real.stdout + real.stderr);
    assert.match(real.stderr, /^Error: usage: parts-list\.ts <host folder> <list file>$/m);
    assert.deepEqual(through, real);
  });
});
