import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { removeTemp } from "@storytree/test-waits";

import { EXEMPTIONS, exemptionChanges, watchExemptions } from "./exemptions-watch.mjs";
import { boxDefaults } from "./watch.mjs";

const run = promisify(execFile);
const who = { GIT_AUTHOR_NAME: "Committer", GIT_AUTHOR_EMAIL: "c@example.com", GIT_COMMITTER_NAME: "Committer", GIT_COMMITTER_EMAIL: "c@example.com" };
const git = async (args, cwd) => (await run("git", args, { cwd, env: { ...process.env, ...who } })).stdout.trim();

async function commitList(repo, lines, message) {
  await writeFile(join(repo, EXEMPTIONS), ["# Files the secret check passes over.", ...lines, ""].join("\n"));
  await git(["add", "-A"], repo);
  await git(["commit", "--quiet", "-m", message], repo);
}

const mergePull = (repo, branch, pr) => git(["merge", "--quiet", "--no-ff", "-m", `Merge pull request #${pr} from storytree-ai/${branch}`, branch], repo);

test("4.42, 16.8 · each change to the secret-check exemptions list on main is told once as an FYI with the reason asked, with what it added and took away, its pull request and who opened it, and none again on a re-run", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "exemptions-"));
  t.after(() => removeTemp(home));
  const repo = join(home, "origin"), clone = join(home, "clone");
  await mkdir(repo);
  await git(["init", "--quiet", "-b", "main"], repo);
  await mkdir(join(repo, ".github"));
  await commitList(repo, [], "Begin the list, empty");
  await git(["checkout", "--quiet", "-b", "add-key"], repo);
  await commitList(repo, ["packages/keys/src/stand-in.test.ts"], "Exempt the stand-in key");
  await git(["checkout", "--quiet", "main"], repo);
  await mergePull(repo, "add-key", 7);
  await git(["checkout", "--quiet", "-b", "other"], repo);
  await writeFile(join(repo, "README.md"), "unrelated\n");
  await git(["add", "-A"], repo);
  await git(["commit", "--quiet", "-m", "Something else"], repo);
  await git(["checkout", "--quiet", "main"], repo);
  await mergePull(repo, "other", 8);
  await commitList(repo, ["packages/keys/src/stand-in.test.ts  # its comment edited"], "Reword a comment");
  await git(["clone", "--quiet", "--", repo, clone], home);

  const fyis = [];
  const look = () => watchExemptions({
    readExemptions: () => exemptionChanges({ repo: clone, openerOf: async (pr) => `opener-of-${pr}` }),
    recorded: async (about) => fyis.some((fyi) => fyi.about === about),
    record: async (fyi) => { fyis.push(fyi); },
  });
  await look();
  const merge7 = await git(["rev-parse", "main~2"], repo);
  assert.deepEqual(fyis, [{
    title: "The secret-check exemptions list changed (PR #7)",
    what: `PR #7, opened by opener-of-7, changed the files the secret check passes over (${EXEMPTIONS}) on main: it now also exempts packages/keys/src/stand-in.test.ts. Commit ${merge7.slice(0, 12)}.`,
    about: `${EXEMPTIONS}@${merge7}`,
    at: await git(["log", "-1", "--format=%cI", merge7], repo),
    reason: "asked",
  }]);

  await look();
  assert.equal(fyis.length, 1, "a re-run records nothing it already told");

  await commitList(repo, [], "Drop the stand-in key");
  await git(["checkout", "--quiet", "-b", "two"], repo);
  await commitList(repo, ["a.test.ts", "b.test.ts"], "Exempt two");
  await git(["checkout", "--quiet", "main"], repo);
  await mergePull(repo, "two", 9);
  await look();
  await look();
  assert.deepEqual(fyis.map(({ reason }) => reason), ["asked", "asked", "asked"]);
  assert.deepEqual(fyis.map(({ title, what }) => ({ title, what: what.replace(/ Commit \w+\.$/, "") })), [
    { title: "The secret-check exemptions list changed (PR #7)", what: `PR #7, opened by opener-of-7, changed the files the secret check passes over (${EXEMPTIONS}) on main: it now also exempts packages/keys/src/stand-in.test.ts.` },
    { title: "The secret-check exemptions list changed", what: `A commit by Committer, pushed straight to main with no pull request, changed the files the secret check passes over (${EXEMPTIONS}) on main: it no longer exempts packages/keys/src/stand-in.test.ts.` },
    { title: "The secret-check exemptions list changed (PR #9)", what: `PR #9, opened by opener-of-9, changed the files the secret check passes over (${EXEMPTIONS}) on main: it now also exempts a.test.ts, b.test.ts.` },
  ]);
});

test("4.42 · the box's watcher asks gh who opened a change's pull request on storytree-ai/storytree, and names that login as its opener", { skip: process.platform !== "linux" && "platform:linux: the fake gh is a bash script" }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "exemptions-box-"));
  t.after(() => removeTemp(home));
  const repo = join(home, "origin"), clone = join(home, "clone"), bin = join(home, "bin"), lanes = join(home, "lanes");
  await mkdir(repo);
  await git(["init", "--quiet", "-b", "main"], repo);
  await mkdir(join(repo, ".github"));
  await commitList(repo, [], "Begin the list, empty");
  await git(["checkout", "--quiet", "-b", "add-key"], repo);
  await commitList(repo, ["packages/keys/src/stand-in.test.ts"], "Exempt the stand-in key");
  await git(["checkout", "--quiet", "main"], repo);
  await mergePull(repo, "add-key", 7);
  await git(["clone", "--quiet", "--", repo, clone], home);
  await mkdir(bin);
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$(dirname "$0")/asked"
echo opener-of-7
`);
  await chmod(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = [bin, path].join(delimiter);
  await mkdir(lanes);
  await writeFile(join(lanes, "run-lane.sh"), "");
  const pool = join(home, "pool.json");
  await writeFile(pool, JSON.stringify({ checkout: clone }));

  const changes = await boxDefaults({ home, env: { LANES_DIR: lanes, AGENT_POOL_CONFIG: pool } }).readExemptions();

  assert.equal(await readFile(join(bin, "asked"), "utf8"), "pr view 7 -R storytree-ai/storytree --json author --jq .author.login\n");
  assert.deepEqual(changes.map(({ pr, by, added }) => ({ pr, by, added })), [{ pr: "7", by: "opener-of-7", added: ["packages/keys/src/stand-in.test.ts"] }]);
});
