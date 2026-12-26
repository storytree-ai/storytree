import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const TSX = import.meta.resolve("tsx");

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:STORYTREE_|NODE_TEST_CONTEXT$|PATH$)/i.test(name)));

function plantPnpm(bin) {
  mkdirSync(bin);
  const recorder = path.join(bin, "recorder.mjs");
  writeFileSync(recorder, `process.stdout.write("planted pnpm in " + process.cwd() + " tier=" + process.env.STORYTREE_PROPERTY_TIER + ": " + process.argv.slice(2).join(" ") + "\\n");\nprocess.exitCode = 3;\n`);
  if (process.platform === "win32") writeFileSync(path.join(bin, "pnpm.cmd"), `@"${process.execPath}" "${recorder}" %*\r\n@exit /b %errorlevel%\r\n`);
  else {
    writeFileSync(path.join(bin, "pnpm"), `#!/bin/sh\nexec "${process.execPath}" "${recorder}" "$@"\n`);
    chmodSync(path.join(bin, "pnpm"), 0o755);
  }
}

function start(folder, bin) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", TSX, path.join(folder, "src", "nightly.ts")], { env: { ...env, PATH: bin, NODE_NO_WARNINGS: "1" }, timeout: 60_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("3.3 · nightly.ts started through a linked folder runs the property checks and exits with their code, as by its real path", async (t) => {
  const temp = realpathSync.native(mkdtempSync(path.join(tmpdir(), "linked-nightly-")));
  const linked = path.join(temp, "linked");
  symlinkSync(PACKAGE, linked, "junction");
  t.after(async () => {
    unlinkSync(linked);
    await removeTemp(temp);
  });

  const bin = path.join(temp, "bin");
  plantPnpm(bin);

  const [real, through] = await Promise.all([start(PACKAGE, bin), start(linked, bin)]);
  assert.equal(real.status, 3, real.stdout + real.stderr);
  const said = /^The nightly tier runs (\d+) file\(s\) holding property checks: ([^\n]+)\nplanted pnpm in ([^\n]+) tier=nightly: test ([^\n]+)\n$/.exec(real.stdout);
  assert.ok(said, real.stdout + real.stderr);
  const [, count, listed, ranIn, passed] = said;
  assert.equal(ranIn, path.dirname(path.dirname(path.resolve(PACKAGE))));
  assert.deepEqual(passed.split(" "), listed.split(", "));
  assert.equal(passed.split(" ").length, Number(count));
  for (const file of passed.split(" ")) assert.match(file, /\.test\.[cm]?[jt]sx?$/);
  assert.deepEqual(through, real);
});
