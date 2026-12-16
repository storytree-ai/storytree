import assert from "node:assert/strict";
import { test } from "node:test";

import path from "node:path";

import { connect } from "@storytree/library";
import { machineOf, recordImport } from "@storytree/project-and-caller";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { GITHUB_REMOTES } from "@storytree/project-and-caller/testing/github-remotes";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";

import { githubRepository, importFetches, storytreeRef, workflowFor } from "./pipeline.js";
import * as pipeline from "./pipeline.js";

test("11.8 a contributed job that needs the history checks it out with origin/main, so a check it runs can compare the change with it", () => {
  const job = { name: "storytree check", needsHistory: true, commands: () => ["true"] };
  const workflow = workflowFor({ test: "npm test", systems: ["linux"], ref: "main", jobs: [job] });
  const written = workflow.slice(workflow.indexOf("  storytree-check:"));
  assert.match(written, /- uses: actions\/checkout@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}persist-credentials: false\n {10}fetch-depth: 0\b/, written);
});

test("11.15 the workflow wire_pipeline writes runs on pull_request, on push to main and on merge_group, so a merge queue's group is tested before it merges", () => {
  const workflow = workflowFor({ test: "npm test", systems: ["linux"], ref: "main", jobs: [] });
  const triggers = workflow.slice(workflow.indexOf("\non:\n") + 1, workflow.indexOf("\npermissions:"));
  assert.match(triggers, /^ {2}pull_request:$/m, triggers);
  assert.match(triggers, /^ {2}push:\n {4}branches: \[main\]$/m, triggers);
  assert.match(triggers, /^ {2}merge_group:$/m, triggers);
});

function verifyJob(workflow: string): string {
  const start = workflow.indexOf("\n  verify:\n");
  assert.notEqual(start, -1, `no verify job in: ${workflow}`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}\S[^\n]*:\n|\n\S/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

function neededBy(job: string): string[] {
  const at = job.indexOf("    needs:");
  assert.notEqual(at, -1, `verify needs nothing: ${job}`);
  const after = job.slice(at + "    needs:".length);
  const end = after.search(/\n {4}\S/);
  return (end === -1 ? after : after.slice(0, end)).match(/[a-z][a-z0-9-]*/g) ?? [];
}

test("11.18 the workflow has a verify job that needs the test job, runs whatever it ends in, and passes only when the test job's result is success, using no action", () => {
  const workflow = workflowFor({ test: "npm test", systems: ["linux", "windows"], ref: "main", jobs: [] });
  const job = verifyJob(workflow);
  assert.deepEqual(neededBy(job).sort(), ["test"], job);
  assert.match(job, /^ {4}if: always\(\)$/m, job);
  assert.match(job, /needs\.test\.result[^\n]*success/, job);
  assert.doesNotMatch(job, /uses:/, job);
  assert.equal((workflow.match(/^ {2}verify:$/gm) ?? []).length, 1, workflow);
});

test("11.18 the verify job also needs every contributed job and checks each one's result, so a failed, cancelled or skipped job fails it", () => {
  const jobs = [
    { name: "storytree check", needsHistory: false, commands: () => ["true"] },
    { name: "Another Check", needsHistory: false, commands: () => ["true"] },
  ];
  const workflow = workflowFor({ test: "npm test", systems: ["linux"], ref: "main", jobs });
  const job = verifyJob(workflow);
  assert.deepEqual(neededBy(job).sort(), ["another-check", "storytree-check", "test"], job);
  assert.match(job, /^ {4}if: always\(\)$/m, job);
  for (const needed of ["test", "storytree-check", "another-check"]) assert.match(job, new RegExp(`needs\\.${needed}\\.result[^\\n]*success`), `${needed}: ${job}`);
  assert.doesNotMatch(job, /uses:/, job);
});

test("11.10 the workflow wire_pipeline writes runs with read-only repository permissions, keeps no checkout credentials, uses every action at a pinned commit, and takes storytree's source at the full commit of the user's release", () => {
  const job = { name: "storytree check", needsHistory: true, commands: (ref: string) => [`echo ${ref}`] };
  const workflow = workflowFor({ test: "npm test", systems: ["linux", "windows"], ref: "main", jobs: [job] });
  assert.match(workflow, /^permissions:\n {2}contents: read$/m, workflow);
  const uses = workflow.split("\n").filter((line) => line.includes("uses:"));
  assert.equal(uses.length, 4, workflow);
  for (const line of uses) assert.match(line, /uses: actions\/[a-z-]+@[0-9a-f]{40} # v\d/, line);
  assert.equal(workflow.match(/persist-credentials: false/g)?.length, 2, "both checkouts keep no credentials");

  const commit = "0123456789abcdef0123456789abcdef01234567";
  assert.equal(storytreeRef({ version: "0.3.42", commit }), commit);
  assert.equal(storytreeRef(undefined), "main", "run from source, it follows main");
});

test("11.1 a repository whose origin names GitHub through an SSH host alias, git@github.com-<alias>:owner/repo.git, is read as that GitHub owner and repository, as a plain github.com origin is", async () => {
  await withTempDir(async (dir) => {
    const aliased = path.join(dir, "aliased");
    const plain = path.join(dir, "plain");
    for (const folder of [aliased, plain]) git(dir, "init", "--quiet", folder);
    git(aliased, "remote", "add", "origin", "git@github.com-little-forest:storytree-ai/little-forest.git");
    git(plain, "remote", "add", "origin", "git@github.com:storytree-ai/little-forest.git");
    assert.deepEqual(githubRepository(plain), { owner: "storytree-ai", name: "little-forest" });
    assert.deepEqual(githubRepository(aliased), { owner: "storytree-ai", name: "little-forest" });
  });
});

test("11.6 an import recorded with an SSH host-alias repository is fetched by CI from https://github.com/<owner>/<repo>.git, the address CI can reach, as a plain git@github.com: repository is", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = path.join(dir, "home");
    const machine = machineOf(home);
    const trunk = path.join(dir, "trunk");
    git(dir, "init", "--quiet", trunk);
    const storytree = await connect({ url: testServerUrl() });
    try {
      const commit = "a".repeat(40);
      const imported = (name: string, repository: string) => ({ project, machine: machine.id, machineName: machine.name, folder: path.join(trunk, name), repository, commit });
      await recordImport(storytree, imported("aliased", "git@github.com-little-forest:storytree-ai/little-forest.git"));
      await recordImport(storytree, imported("plain", "git@github.com:storytree-ai/little-forest.git"));
      const fetches = await importFetches({ storytree, project, folder: trunk, home });
      const repositories = fetches.map((fetch) => ({ folder: path.basename(fetch.folder), repository: "repository" in fetch ? fetch.repository : fetch.unfetchable }));
      assert.deepEqual(repositories, [
        { folder: "aliased", repository: "https://github.com/storytree-ai/little-forest.git" },
        { folder: "plain", repository: "https://github.com/storytree-ai/little-forest.git" },
      ]);
      const aliased = fetches[0]!;
      assert.ok("commands" in aliased, JSON.stringify(aliased));
      assert.equal(aliased.commands[0], 'git clone --quiet --no-checkout https://github.com/storytree-ai/little-forest.git "aliased"');
    } finally {
      try {
        await storytree.close();
      } finally {
        await dropTestProjects([project]);
      }
    }
  });
});

test("11.1 · githubRepository's reading of a remote gives every row of the shared GitHub remotes table its answer", () => {
  for (const row of GITHUB_REMOTES) {
    const said = JSON.stringify(row.remote.slice(0, 80));
    const started = performance.now();
    const read = pipeline.repositoryOfRemote(row.remote);
    const took = performance.now() - started;
    assert.deepEqual(read, row.repository, said);
    if (row.withinMs !== undefined) assert.ok(took < row.withinMs, `${said} took ${took}ms, over ${row.withinMs}ms`);
  }
});

test("11.6 · the address CI clones an import from is an https://github.com one naming the same owner and repository for every GitHub row of the shared table, and any other remote is left as it is", () => {
  for (const row of GITHUB_REMOTES) {
    const said = JSON.stringify(row.remote.slice(0, 80));
    const started = performance.now();
    const cloned = pipeline.cloneable(row.remote);
    const took = performance.now() - started;
    if (row.repository === undefined) assert.equal(cloned, row.remote, said);
    else {
      assert.ok(cloned.startsWith("https://github.com/"), `${said} became ${cloned}`);
      assert.deepEqual(pipeline.repositoryOfRemote(cloned), row.repository, `${said} became ${cloned}`);
    }
    if (row.withinMs !== undefined) assert.ok(took < row.withinMs, `${said} took ${took}ms, over ${row.withinMs}ms`);
  }
});
