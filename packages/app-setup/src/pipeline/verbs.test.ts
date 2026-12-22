import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { VerbRefusal, type DoorWords } from "@storytree/library/verbs";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";

import { WIRE_PIPELINE, type PipelineVerbContext } from "./verbs.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("11.20 · the pipeline wire verb given a system it does not know is refused as a misuse naming the unknown system and the ones to choose from, and writes nothing", async () => {
  await withTempDir(async (dir) => {
    const shop = path.join(dir, "shop");
    mkdirSync(shop);
    git(shop, "init", "-q");
    git(shop, "remote", "add", "origin", "https://github.com/someone/shop.git");
    const context = { folder: dir, project: "shop", library: { name: "shop" }, server: {}, pipelineJobs: async () => [] } as unknown as PipelineVerbContext;

    await assert.rejects(
      WIRE_PIPELINE.act({ folder: "shop", test: "npm test", systems: "linux,beos" } as never, context, WORDS),
      (error: unknown) => error instanceof VerbRefusal && error.misuse && error.message === "beos is not a system: choose from linux, macos, windows.",
    );
    assert.equal(existsSync(path.join(shop, ".github")), false, "nothing is written for a refused system");
  });
});

test("11.20 · the pipeline wire verb writes the jobs its context's pipelineJobs returns: a checkout not on GitHub is told each job's commands to add", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const bare = path.join(dir, "bare");
    mkdirSync(bare);
    git(bare, "init", "-q");
    const storytree = await connect({ url: testServerUrl() });
    try {
      const job = { name: "my check", commands: (ref: string, workspace: string) => [`my-check --at ${ref} "${workspace}"`] };
      const context = { folder: dir, project, library: { name: project }, server: storytree, pipelineJobs: async () => [job] } as unknown as PipelineVerbContext;

      const answered = await WIRE_PIPELINE.act({ folder: "bare", test: "npm test", install: "npm ci" } as never, context, WORDS) as { text: string; data: { written: boolean; commands: string[] } };

      assert.equal(answered.data.written, false, answered.text);
      assert.deepEqual(answered.data.commands, ["npm ci", "npm test", 'my-check --at main "<this checkout>"']);
      assert.match(answered.text, /This project is not on GitHub, so nothing was written\./);
    } finally {
      try {
        await storytree.close();
      } finally {
        await dropTestProjects([project]);
      }
    }
  });
});
