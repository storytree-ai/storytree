import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { removeTemp } from "@storytree/test-waits";

const run = promisify(execFile);

export async function versionsAfterEachEdit(t, names, versionOf) {
  const repo = await mkdtemp(join(tmpdir(), "code-version-"));
  t.after(() => removeTemp(repo));
  const git = (...args) => run("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  const commit = async (name, text) => {
    await mkdir(join(repo, "packages/agent-pool/src"), { recursive: true });
    await writeFile(join(repo, "packages/agent-pool/src", name), text);
    await git("add", "-A");
    await git("commit", "-qm", name);
  };
  await git("init", "-q");
  for (const name of names) await commit(name, `${name} v1`);
  const edits = [];
  for (const name of names) {
    const before = await versionOf(repo);
    await commit(name, `${name} v2`);
    edits.push({ name, before, after: await versionOf(repo) });
  }
  return edits;
}
