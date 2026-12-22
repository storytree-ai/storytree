import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import { connect } from "@storytree/library";
import { machineOf, recordImport } from "@storytree/project-and-caller";
import { git, writeMarker } from "@storytree/project-and-caller/testing/folders";

import { assertExitCode, BuiltCommand, inWorld, testServerUrl, uniqueProjectName, type World } from "./testing/cli.js";

const command = new BuiltCommand();
before(() => command.build());
after(() => command.remove());

const WORKFLOW = ".github/workflows/storytree.yml";
const IN_A = "a".repeat(40);
const IN_B = "b".repeat(40);

function checkout(world: World, name: string, remote: boolean): string {
  const folder = path.join(world.elsewhere, name);
  mkdirSync(folder);
  git(folder, "init", "-q");
  if (remote) git(folder, "remote", "add", "origin", `https://github.com/someone/${name}.git`);
  return folder;
}

async function imported(world: World, project: string, name: string, commit: string): Promise<void> {
  const machine = machineOf(world.home);
  const storytree = await connect({ url: testServerUrl() });
  try {
    await recordImport(storytree, { project, machine: machine.id, machineName: machine.name, folder: path.join(world.elsewhere, name), repository: `https://github.com/someone/${name}.git`, commit });
  } finally {
    await storytree.close();
  }
}

function checksPlugin(home: string): void {
  const plugin = path.join(home, "factory", "plugins", "my-checks");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "my-checks", type: "module", exports: { "./checks": "./checks.js" }, storytree: { interface: 1, pipelineJobs: [{ from: "./checks", export: "pipelineJobs" }] } }));
  writeFileSync(path.join(plugin, "checks.js"), "export const pipelineJobs = [{ name: \"my check\", commands: (ref, workspace) => [`my-check --at ${ref} \"${workspace}\"`] }];\n");
  const settings = path.join(home, "settings.json");
  const kept = existsSync(settings) ? (JSON.parse(readFileSync(settings, "utf8")) as Record<string, unknown>) : {};
  writeFileSync(settings, JSON.stringify({ ...kept, factory: path.join(home, "factory"), "parts-off": ["my-checks"], "stand-ins": { "my-checks": "my-checks" } }));
}

const GH_STAND_IN_UNREACHABLE = process.platform === "win32" && "platform:posix: a stand-in gh on PATH must be an .exe on Windows, which a program started without a shell finds and a .cmd file it does not";

function fakeGh(world: World): { env: Record<string, string>; calls(): string[][] } {
  if (GH_STAND_IN_UNREACHABLE) return { env: {}, calls: () => [] };
  const bin = path.join(world.elsewhere, "bin");
  mkdirSync(bin);
  const log = path.join(bin, "gh-calls.jsonl");
  const fake = path.join(bin, "gh.mjs");
  writeFileSync(fake, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");\nconsole.log(JSON.stringify({ message: "Branch not protected", status: "404" }));\nprocess.exit(1);\n`);
  writeFileSync(path.join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(path.join(bin, "gh"), 0o755);
  return {
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` },
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]) : []),
  };
}

test("app-setup 11.20 · storytree pipeline wire <folder> --test --install --systems writes that checkout's workflow, fetching the imports of the project its marker names, with the CI jobs the command line's mounted parts contribute, and proposes protection, only reading the repository's setting", async (t) => {
  await inWorld(command, async (world) => {
    const other = uniqueProjectName();
    const shop = checkout(world, "shop", true);
    writeMarker(shop, `${JSON.stringify({ project: other })}\n`);
    await imported(world, world.project, "viewer-a", IN_A);
    await imported(world, other, "viewer-b", IN_B);
    checksPlugin(world.home);
    const gh = fakeGh(world);

    const wired = await world.run(["pipeline", "wire", shop, "--test", "npm test", "--install", "npm ci", "--systems", "linux,windows"], gh.env);

    assertExitCode(wired, 0);
    assert.equal(existsSync(path.join(world.folder, ".github")), false, "the folder the command ran in is not wired");
    assert.ok(existsSync(path.join(shop, WORKFLOW)), `no workflow was written in the named checkout: ${wired.stdout}`);
    const workflow = readFileSync(path.join(shop, WORKFLOW), "utf8");
    assert.ok(workflow.includes('- run: "npm ci"\n      - run: "npm test"'), workflow);
    assert.match(workflow, /os: \[ubuntu-latest, windows-latest\]/);
    assert.ok(workflow.includes(JSON.stringify(`git -C "../viewer-b" checkout --quiet ${IN_B}`)), workflow);
    assert.equal(workflow.includes(IN_A), false, "the running folder's project's imports are not fetched for a checkout whose marker names another project");
    assert.ok(workflow.includes(`my-check --at main "$GITHUB_WORKSPACE"`), workflow);
    assert.match(wired.stdout, /Wrote storytree's workflow to \.github\/workflows\/storytree\.yml/);
    assert.match(wired.stdout, /"contexts":\["test \(ubuntu-latest\)","test \(windows-latest\)","my check"\]/);
    assert.match(wired.stdout, /gh repo edit someone\/shop --enable-auto-merge/);
    assert.match(wired.stdout, /run this only if the user approves/);
    if (GH_STAND_IN_UNREACHABLE) return t.diagnostic(`gh-call log not checked, ${GH_STAND_IN_UNREACHABLE}`);
    const asked = gh.calls();
    assert.ok(asked.length > 0, "the setting was read through gh");
    for (const call of asked) assert.deepEqual(call, ["api", "repos/someone/shop/branches/main/protection"], "only reads the setting");
  });
});

test("app-setup 11.20 · storytree pipeline wire <folder> for a checkout naming no project fetches the imports of the project of the folder it runs in, and contributes no job when no part is mounted", async () => {
  await inWorld(command, async (world) => {
    const shop = checkout(world, "shop", true);
    await imported(world, world.project, "viewer-a", IN_A);
    const gh = fakeGh(world);

    const wired = await world.run(["pipeline", "wire", shop, "--test", "npm test"], gh.env);

    assertExitCode(wired, 0);
    assert.ok(existsSync(path.join(shop, WORKFLOW)), `no workflow was written in the named checkout: ${wired.stdout}`);
    const workflow = readFileSync(path.join(shop, WORKFLOW), "utf8");
    assert.ok(workflow.includes(JSON.stringify(`git -C "../viewer-a" checkout --quiet ${IN_A}`)), workflow);
    assert.match(workflow, /os: \[ubuntu-latest\]/);
    assert.doesNotMatch(workflow, /my-check/);
    assert.match(wired.stdout, /"contexts":\["test \(ubuntu-latest\)"\]/);
  });
});

test("app-setup 11.20 · storytree pipeline wire <folder> for a checkout not on GitHub writes nothing and answers the commands to add to its own pipeline, with the commands the mounted parts' jobs run", async () => {
  await inWorld(command, async (world) => {
    const bare = checkout(world, "bare", false);
    checksPlugin(world.home);

    const wired = await world.run(["pipeline", "wire", bare, "--test", "npm test", "--install", "npm ci"]);

    assertExitCode(wired, 0);
    assert.equal(existsSync(path.join(bare, ".github")), false, "nothing is written for a project not on GitHub");
    assert.match(wired.stdout, /This project is not on GitHub, so nothing was written\./);
    assert.match(wired.stdout, /^ {2}npm ci\n {2}npm test\n {2}my-check --at \S+ "<this checkout>"$/m);
  });
});

test("app-setup 11.20 · storytree pipeline wire without --test is refused with its usage, writing nothing", async () => {
  await inWorld(command, async (world) => {
    const shop = checkout(world, "shop", true);

    const refused = await world.run(["pipeline", "wire", shop]);

    assert.equal(refused.code, 2, refused.stderr);
    assert.match(refused.stderr, /^usage: storytree pipeline wire .*--test/m);
    assert.equal(existsSync(path.join(shop, ".github")), false);
  });
});
