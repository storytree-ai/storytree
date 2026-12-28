import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { setLibrary } from "@storytree/project-and-caller";
import { removeTemp } from "@storytree/test-waits";

const skip = process.platform === "win32" && "platform:posix: the launcher runs the box's bash run-lane.sh";

test("1.1 · the launcher (bins/session-manager-run.ts) hands ~/storytree-lanes/run-lane.sh --manager a scheduled run's brief, log and error files from ~/code/storytree03, marks its end and says how it ended", { skip }, async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via pnpm test");
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "session-manager-launcher-")));
  t.after(() => removeTemp(home));
  const lanes = path.join(home, "storytree-lanes");
  const repo = path.join(home, "code", "storytree03");
  await mkdir(lanes, { recursive: true });
  await mkdir(repo, { recursive: true });
  const called = path.join(home, "called");
  await writeFile(path.join(lanes, "run-lane.sh"), `printf '%s\\n' "$PWD" "$@" > "${called}"\n`);

  const saved = { HOME: process.env.HOME, STORYTREE_HOME: process.env.STORYTREE_HOME, PGPASSWORD: process.env.PGPASSWORD, AGENT_POOL_CONFIG: process.env.AGENT_POOL_CONFIG };
  const argv = process.argv;
  const exitCode = process.exitCode;
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    process.argv = argv;
    process.exitCode = exitCode;
  });
  const address = new URL(url);
  process.env.HOME = home;
  process.env.STORYTREE_HOME = path.join(home, ".storytree", "0.3");
  process.env.PGPASSWORD = decodeURIComponent(address.password);
  delete process.env.AGENT_POOL_CONFIG;
  address.password = "";
  await mkdir(process.env.STORYTREE_HOME, { recursive: true });
  setLibrary(["postgres", address.href], process.env.STORYTREE_HOME);
  process.argv = [process.execPath, "session-manager-run.ts"];
  const said: string[] = [];
  t.mock.method(console, "log", (line: string) => void said.push(line));
  t.mock.method(console, "error", (line: string) => void said.push(line));

  await import("./session-manager-run.js");

  const [from, flag, brief = "", log = "", err = "", ...rest] = (await readFile(called, "utf8")).trim().split("\n");
  const stamp = /^manager-run-(.+)\.brief\.md$/.exec(path.basename(brief))?.[1];
  assert.ok(stamp, `the brief run-lane.sh was handed: ${brief}`);
  const runs = path.join(lanes, "manager-runs");
  assert.deepEqual([from, flag, brief, log, err, rest], [repo, "--manager", path.join(runs, `manager-run-${stamp}.brief.md`), path.join(runs, `manager-run-${stamp}.log`), path.join(runs, `manager-run-${stamp}.err`), []]);
  assert.ok((await readFile(brief, "utf8")).startsWith("# A scheduled session manager run on the Mint box ("));
  assert.equal(await readFile(path.join(runs, `manager-run-${stamp}.ended`), "utf8"), "0\n");
  assert.deepEqual(said, [`session manager run manager-run-${stamp} ended 0`]);
  assert.equal(process.exitCode, 0);
});
