import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { harness, skip, UPGRADED, CANDIDATE, HARNESS_AT, harnessIn, ownEnv, configureLanes, routine, box } from "./testing/stable-routine.js";

test("1.27 fortnight.sh keeps its log, the run's evidence folder and its last run in the lanes folder the pool configuration names", { skip }, async () => {
  const r = routine([CANDIDATE], { runLog: "VERDICT: PASS\n" + UPGRADED, runStatus: 0, lanes: "~/pool-elsewhere" });
  try {
    const kept = path.join(r.home, "pool-elsewhere", "stable-acceptance");
    assert.ok(existsSync(path.join(kept, "routine.log")), `routine.log is in ${kept}`);
    assert.ok(r.outs[0]?.startsWith(`${kept}${path.sep}`), `run.sh is given an evidence folder under ${kept}: ${r.outs[0]}`);
    assert.ok(existsSync(path.join(kept, "last-run")), `last-run is in ${kept}`);
    assert.equal(existsSync(path.join(r.home, "storytree-lanes")), false, "nothing is written to ~/storytree-lanes");
  } finally { await removeTemp(r.root); }
});

test("1.27 run.sh reads the laptop's name and the run's token from, and writes its evidence under, the lanes folder the pool configuration names, ~/storytree-lanes on a machine with none; STABLE_ACCEPTANCE_HOST and STABLE_ACCEPTANCE_TOKEN_FILE still win where set", { skip }, async () => {
  for (const { configured, overridden } of [{ configured: true, overridden: false }, { configured: false, overridden: false }, { configured: true, overridden: true }]) {
    const root = mkdtempSync(path.join(tmpdir(), "storytree-stable-run-lanes-"));
    try {
      const here = harnessIn(root), bin = path.join(root, "bin"), home = path.join(root, "home");
      const lanes = path.join(home, configured ? "pool-elsewhere" : "storytree-lanes");
      for (const dir of [bin, path.join(lanes, "stable-acceptance"), path.join(lanes, "secrets")]) mkdirSync(dir, { recursive: true });
      spawnSync("git", ["init", "-q", here]);
      for (const file of ["run.sh", "user.ps1", "state.ps1"]) copyFileSync(path.join(harness, file), path.join(here, file));
      if (configured) configureLanes(home, "~/pool-elsewhere");
      const env: NodeJS.ProcessEnv = { HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` };
      if (overridden) {
        const token = path.join(root, "named-token");
        writeFileSync(token, "sk-ant-oat01-named\n");
        Object.assign(env, { STABLE_ACCEPTANCE_HOST: "laptop-named", STABLE_ACCEPTANCE_TOKEN_FILE: token });
      } else {
        writeFileSync(path.join(lanes, "stable-acceptance", "host"), "laptop-kept\n");
        writeFileSync(path.join(lanes, "secrets", "stable-acceptance.claude-token"), "sk-ant-oat01-kept\n");
      }
      const script = (name: string, body: string) => { writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
      script("ssh", `echo "ssh $*" >> "${root}/calls"`);
      script("scp", "exit 0");
      script("curl", "echo STORYTREE_ACCEPTANCE_VERSION");
      script("pnpm", "exit 0");
      const result = spawnSync("bash", [path.join(here, "run.sh"), "0.3.2167", "", "before"], { encoding: "utf8", env: ownEnv(env) });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const host = overridden ? "laptop-named" : "laptop-kept";
      assert.match(readFileSync(path.join(root, "calls"), "utf8"), new RegExp(`^ssh -n ${host} if not exist st-acc mkdir st-acc\n`));
      const evidence = path.join(lanes, "stable-acceptance");
      const runs = readdirSync(evidence).filter((name) => /^\d{8}T\d{6}Z-0\.3\.2167$/.test(name));
      assert.equal(runs.length, 1, `one evidence folder under ${evidence}: ${result.stdout}`);
      assert.ok(existsSync(path.join(evidence, runs[0]!, "run.log")));
      if (configured) assert.equal(existsSync(path.join(home, "storytree-lanes")), false, "nothing is written to ~/storytree-lanes");
    } finally { await removeTemp(root); }
  }
});

test("1.27 judge.sh signs in with the token in the lanes folder the pool configuration names, ~/storytree-lanes on a machine with none", { skip }, async () => {
  for (const configured of [true, false]) {
    const root = mkdtempSync(path.join(tmpdir(), "storytree-stable-judge-lanes-"));
    try {
      const here = harnessIn(root), bin = path.join(root, "bin"), out = path.join(root, "out"), home = path.join(root, "home");
      for (const dir of [bin, out]) mkdirSync(dir);
      for (const folder of ["storytree-lanes", "pool-elsewhere"]) {
        mkdirSync(path.join(home, folder, "secrets"), { recursive: true });
        writeFileSync(path.join(home, folder, "secrets", "stable-acceptance.claude-token"), `token-in-${folder}\n`);
      }
      if (configured) configureLanes(home, "~/pool-elsewhere");
      copyFileSync(path.join(harness, "judge.sh"), path.join(here, "judge.sh"));
      writeFileSync(path.join(here, "criteria.md"), "judge it\n");
      writeFileSync(path.join(bin, "claude"), `#!/bin/bash\nprintf '{"result":"VERDICT: PASS","token":"%s"}' "$CLAUDE_CODE_OAUTH_TOKEN"\n`);
      chmodSync(path.join(bin, "claude"), 0o755);
      const result = spawnSync("bash", [path.join(here, "judge.sh"), out], { encoding: "utf8", env: ownEnv({ HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` }) });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(JSON.parse(readFileSync(path.join(out, "judge.json"), "utf8")).token, configured ? "token-in-pool-elsewhere" : "token-in-storytree-lanes");
    } finally { await removeTemp(root); }
  }
});

test("1.27 install-timer.sh makes the runner, and writes a service that names it and logs, in the lanes folder the pool configuration names", { skip }, async () => {
  const b = box();
  try {
    configureLanes(b.home, "~/pool-elsewhere");
    const kept = path.join(b.home, "pool-elsewhere", "stable-acceptance");
    const runner = path.join(kept, "runner");
    const ran = spawnSync("bash", [path.join(b.lane, HARNESS_AT, "install-timer.sh")], { encoding: "utf8", env: b.env });
    assert.equal(ran.status, 0, ran.stdout + ran.stderr);
    assert.ok(existsSync(path.join(runner, ".git")), `the runner is made at ${runner}`);
    const service = readFileSync(path.join(b.home, ".config", "systemd", "user", "stable-acceptance.service"), "utf8");
    const lines = (key: string) => service.split("\n").filter((line) => line.startsWith(`${key}=`));
    assert.deepEqual(lines("WorkingDirectory"), [`WorkingDirectory=-${runner}`]);
    assert.deepEqual(lines("ExecStart"), [`ExecStart=/bin/bash ${runner}/${HARNESS_AT}/fortnight.sh`]);
    assert.deepEqual(lines("StandardOutput"), [`StandardOutput=append:${kept}/timer.log`]);
    assert.deepEqual(lines("StandardError"), [`StandardError=append:${kept}/timer.log`]);
    assert.doesNotMatch(service, /storytree-lanes/);
  } finally { await removeTemp(b.root); }
});
