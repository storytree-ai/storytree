import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));

const temp = realpathSync.native(mkdtempSync(path.join(tmpdir(), "linked-host-")));
const linked = path.join(temp, "linked");
symlinkSync(PACKAGE, linked, "junction");
after(async () => {
  unlinkSync(linked);
  await removeTemp(temp);
});

const bin = path.join(temp, "bin");
mkdirSync(bin);
const recorder = path.join(bin, "recorder.mjs");
writeFileSync(recorder, `process.stderr.write("planted gcloud " + process.argv.slice(2).join(" ") + "\\n");\nprocess.stdout.write("[]");\n`);
if (process.platform === "win32") writeFileSync(path.join(bin, "gcloud.cmd"), `@"${process.execPath}" "${recorder}" %*\r\n@exit /b %errorlevel%\r\n`);
else {
  writeFileSync(path.join(bin, "gcloud"), `#!/bin/sh\nexec "${process.execPath}" "${recorder}" "$@"\n`);
  chmodSync(path.join(bin, "gcloud"), 0o755);
}

const home = path.join(temp, "home");
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:STORYTREE_|NODE_TEST_CONTEXT$|CLOUDSDK_|GOOGLE_|PATH$)/i.test(name))), PATH: bin, HOME: home, USERPROFILE: home, NODE_NO_WARNINGS: "1" };

function start(folder, program, { args = [] }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(folder, "src", program), ...args], { cwd: temp, env, timeout: 60_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const CASES = [
  {
    program: "verify-offbox.mjs",
    does: "asks gcloud for the project's backups and, told of none, fails saying so",
    options: { args: ["--project", "planted-project", "--state", path.join(temp, "state")] },
    stderr: "planted gcloud --quiet storage objects list gs://planted-project-library-backups/backups/** --format=json\nNo backup carries a digest\n",
  },
  {
    program: "pull-offline.mjs",
    does: "given no folder to write to fails saying so",
    options: { args: [] },
    stderr: "Give --out <folder>, the offline disk to write to\n",
  },
];

describe("an off-box copy program started through a linked folder", { concurrency: 2 }, () => {
  for (const { program, does, options, stderr } of CASES) {
    test(`2.6 · ${program} started through a linked folder ${does} and exits 1, as by its real path`, async () => {
      const real = await start(PACKAGE, program, options);
      assert.deepEqual(real, { status: 1, stdout: "", stderr });
      assert.deepEqual(await start(linked, program, options), real);
    });
  }
});
