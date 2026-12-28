import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const box = fileURLToPath(new URL("../box/", import.meta.url));
const skip = process.platform !== "linux" && "platform:linux: ssh-retry.sh is the Mint box's bash script";

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "ssh-retry-"));
  t.after(() => removeTemp(path));
  return path;
}

async function fakeSsh(dir, refusals, refusal = "git@github.com: Permission denied (publickey).") {
  const path = join(dir, "ssh");
  await writeFile(path, `#!/usr/bin/env bash
n=$(( $(cat "${dir}/calls" 2>/dev/null || echo 0) + 1 )); echo "$n" > "${dir}/calls"
if [ "$n" -le ${refusals} ]; then echo "${refusal}" >&2; exit 255; fi
echo "in on try $n" >&2; cat; exit 3
`);
  await chmod(path, 0o755);
  return path;
}

const calls = async (dir) => Number((await readFile(join(dir, "calls"), "utf8")).trim());

function wrap(dir, ssh, args, env = {}) {
  return spawnSync("bash", [join(box, "ssh-retry.sh"), ...args], {
    input: "git's pack", encoding: "utf8", env: { ...process.env, SSH_RETRY_SSH: ssh, SSH_RETRY_PAUSE: "0", ...env },
  });
}

test("11.1 · a deploy key's publickey refusal is retried until GitHub lets it in, and the try that gets in has git's stdin and gives its exit code", { skip }, async (t) => {
  const dir = await folder(t);
  const run = wrap(dir, await fakeSsh(dir, 3), ["-o", "SendEnv=GIT_PROTOCOL", "git@github.com-storytree", "git-receive-pack 'storytree-ai/storytree.git'"]);
  assert.equal(await calls(dir), 4, "three refusals, then the try that gets in");
  assert.equal(run.stdout, "git's pack", "no refused try read the stdin git writes once the remote has spoken");
  assert.equal(run.status, 3, "ssh's own exit code once it is in");
  assert.match(run.stderr, /Permission denied \(publickey\)/, "each refusal is still shown");
  assert.match(run.stderr, /try 2 of 10/, "the lane is told the refusal is being retried");
});

test("11.1 · the retry gives up after its last try with ssh's refusal, and never retries another host or another failure", { skip }, async (t) => {
  const always = await folder(t);
  const run = wrap(always, await fakeSsh(always, 99), ["git@github.com-factory", "git-upload-pack 'x.git'"], { SSH_RETRY_TRIES: "4" });
  assert.deepEqual([await calls(always), run.status], [4, 255]);

  const other = await folder(t);
  const elsewhere = wrap(other, await fakeSsh(other, 99), ["user@laptop", "true"]);
  assert.deepEqual([await calls(other), elsewhere.status], [1, 255], "a host that is no deploy-key alias fails at once");

  const down = await folder(t);
  const unreachable = wrap(down, await fakeSsh(down, 99, "ssh: connect to host github.com port 22: Connection refused"), ["git@github.com-website", "git-upload-pack 'x.git'"]);
  assert.deepEqual([await calls(down), unreachable.status], [1, 255], "only a publickey refusal is retried");
});

test("11.2 · the box's setup makes the wrapper git's ssh, and running it again changes nothing", { skip: process.platform !== "linux" && "platform:linux: the setup is the Mint box's bash script, and only there is the folder bash reports the one git records" }, async (t) => {
  const dir = await folder(t);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(dir, "gitconfig") };
  for (let i = 0; i < 2; i++) assert.equal(spawnSync("bash", [join(box, "setup-git-ssh.sh")], { env, encoding: "utf8" }).status, 0);
  const set = spawnSync("git", ["config", "--global", "--get-all", "core.sshCommand"], { env, encoding: "utf8" });
  assert.equal(set.stdout.trim(), join(box, "ssh-retry.sh"));
});
