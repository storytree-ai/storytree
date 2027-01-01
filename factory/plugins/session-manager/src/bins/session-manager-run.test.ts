import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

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

  const saved = { HOME: process.env.HOME, STORYTREE_HOME: process.env.STORYTREE_HOME, PGPASSWORD: process.env.PGPASSWORD, AGENT_POOL_CONFIG: process.env.AGENT_POOL_CONFIG, LANES_DIR: process.env.LANES_DIR };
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
  delete process.env.LANES_DIR;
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

test("1.18 · a scheduled run starts run-lane.sh from, keeps its brief, log, end mark and overnight log in, and reads question prep's failed attempts from, the lanes folder the pool configuration names", { skip }, async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via pnpm test");
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "session-manager-lanes-")));
  t.after(() => removeTemp(home));
  const lanes = path.join(home, "pool-elsewhere");
  const left = path.join(home, "storytree-lanes");
  const repo = path.join(home, "code", "storytree03");
  const storytreeHome = path.join(home, ".storytree", "0.3");
  await mkdir(repo, { recursive: true });
  await mkdir(storytreeHome, { recursive: true });
  const called = path.join(home, "called");
  for (const [folder, run] of [[lanes, "prep-configured"], [left, "prep-left-behind"]] as const) {
    await mkdir(path.join(folder, "question-prep"), { recursive: true });
    await writeFile(path.join(folder, "question-prep", `${run}.questions.json`), JSON.stringify({ questions: ["question-1"], outcome: { state: "failed" } }));
    await writeFile(path.join(folder, "run-lane.sh"), `printf '%s\\n' "$0" "$PWD" "$@" > "${called}"\n`);
  }
  await writeFile(path.join(home, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/pool-elsewhere" }));
  const address = new URL(url);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, STORYTREE_HOME: storytreeHome, PGPASSWORD: decodeURIComponent(address.password) };
  delete env.AGENT_POOL_CONFIG;
  delete env.LANES_DIR;
  address.password = "";
  setLibrary(["postgres", address.href], storytreeHome);

  const ran = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("./session-manager-run.ts", import.meta.url))], { env, encoding: "utf8", timeout: 120_000 });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);

  const [script, from, flag, brief = "", log = "", err = "", ...rest] = (await readFile(called, "utf8")).trim().split("\n");
  assert.equal(script, path.join(lanes, "run-lane.sh"), ran.stdout + ran.stderr);
  const stamp = /^manager-run-(.+)\.brief\.md$/.exec(path.basename(brief))?.[1];
  assert.ok(stamp, `the brief run-lane.sh was handed: ${brief}`);
  const runs = path.join(lanes, "manager-runs");
  assert.deepEqual([from, flag, brief, log, err, rest], [repo, "--manager", path.join(runs, `manager-run-${stamp}.brief.md`), path.join(runs, `manager-run-${stamp}.log`), path.join(runs, `manager-run-${stamp}.err`), []]);
  assert.equal(await readFile(path.join(runs, `manager-run-${stamp}.ended`), "utf8"), "0\n");
  const text = await readFile(brief, "utf8");
  assert.match(text, /QUESTION PREP ATTEMPTS[\s\S]*Concerns:[\s\S]*prep-configured/);
  assert.doesNotMatch(text, /prep-left-behind/);
  assert.ok((await readFile(path.join(lanes, "overnight-log.md"), "utf8")).includes(log), "the launcher's note on a silent run is in the configured folder's overnight log");
});
