import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { quietFor, removeTemp, waitUntil } from "@storytree/test-waits";

import type { StorySurvey } from "@storytree/library";
import type { AnnotatedTree } from "./plan-health.js";

import { codeSurveyReader, noMergedMain } from "./read-survey.js";
import { importedSource } from "./survey-source.js";

const tree = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }] }] } as unknown as AnnotatedTree;

test("8.11 a caller may survey its current worktree while the forest default still surveys main", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-checkout-"));
  const main = path.join(folder, "main");
  const worktree = path.join(folder, "worktree");
  try {
    await mkdir(path.join(main, "packages/shop/src"), { recursive: true });
    await writeFile(path.join(main, "packages/shop/src/claim.ts"), "export const claim = 1;\n");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: main, stdio: "pipe", windowsHide: true });
    git("init");
    git("add", ".");
    git("-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "survey fixture");
    git("worktree", "add", "--detach", worktree, "HEAD");
    await writeFile(path.join(worktree, "packages/shop/src/claim.ts"), "export const claim = 1;\nexport const changed = 2;\n");
    const defaultSurvey = await codeSurveyReader().read(worktree, tree);
    const currentSurvey = await codeSurveyReader({ checkout: "current" }).read(worktree, tree);
    assert.equal(defaultSurvey["story-shop"]?.files[0]?.lines, 1);
    assert.equal(currentSurvey["story-shop"]?.files[0]?.lines, 2);
    const nested = await codeSurveyReader({ checkout: "current" }).read(path.join(worktree, "packages/shop/src"), tree);
    assert.equal(nested["story-shop"]?.files[0]?.lines, 2);
  } finally {
    await removeTemp(folder);
  }
});

test("8.11 8.5 merged surveys follow two workspace landings without touching local files and retain unchanged stories", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-landings-"));
  const main = path.join(folder, "main");
  const workspace = path.join(folder, "workspace");
  const origin = path.join(folder, "origin.git");
  const stories = { ...tree, stories: [...tree.stories, { id: "story-bank", title: "Bank", capabilities: [] }] } as unknown as AnnotatedTree;
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe", windowsHide: true }).trim();
  const commit = (cwd: string) => {
    git(cwd, "add", ".");
    git(cwd, "-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  };
  try {
    await mkdir(path.join(main, "packages/shop/src"), { recursive: true });
    await writeFile(path.join(main, "packages/shop/src/kept.ts"), "export const kept = 1;\n");
    await mkdir(path.join(main, "packages/bank/src"), { recursive: true });
    await writeFile(path.join(main, "packages/bank/src/bank.ts"), "export const bank = 1;\n");
    git(main, "init", "-b", "main");
    commit(main);
    const primaryHead = git(main, "rev-parse", "HEAD");
    git(folder, "init", "--bare", origin);
    git(main, "remote", "add", "origin", origin);
    git(main, "push", "origin", "main");
    git(main, "worktree", "add", "--detach", workspace, "HEAD");
    const reader = codeSurveyReader();
    const first = await reader.read(workspace, stories);
    assert.deepEqual(first["story-shop"]?.files, [{ path: "src/kept.ts", lines: 1 }]);
    await writeFile(path.join(main, "packages/shop/src/kept.ts"), "export const dirty = 2;\nexport const local = 3;\n");
    await writeFile(path.join(main, "packages/shop/src/claim.ts"), "export const untracked = 9;\n");
    const status = git(main, "status", "--porcelain");
    for (const [name, text] of [
      ["claim.ts", "export const claim = 1;\nexport const landed = 2;\n"],
      ["next.ts", "export const next = 3;\n"],
    ]) {
      await writeFile(path.join(workspace, "packages/shop/src", name!), text!);
      commit(workspace);
      git(workspace, "push", "origin", "HEAD:main");
      const landed = await reader.read(main, stories);
      assert.equal(landed["story-shop"]?.files.find(file => file.path === `src/${name}`)?.lines, name === "claim.ts" ? 2 : 1);
      assert.equal(landed["story-shop"]?.files.find(file => file.path === "src/kept.ts")?.lines, 1);
      assert.equal((await reader.read(workspace, stories))["story-shop"], landed["story-shop"]);
      assert.equal(landed["story-bank"], first["story-bank"], "an unchanged story retains its survey across landings");
      assert.equal(git(main, "rev-parse", "HEAD"), primaryHead);
      assert.equal(git(main, "status", "--porcelain"), status);
    }
    assert.equal(await readFile(path.join(main, "packages/shop/src/claim.ts"), "utf8"), "export const untracked = 9;\n");
    assert.equal(await readFile(path.join(main, "packages/shop/src/kept.ts"), "utf8"), "export const dirty = 2;\nexport const local = 3;\n");
    const current = await codeSurveyReader({ checkout: "current" }).read(main, tree);
    assert.equal(current["story-shop"]?.files.find(file => file.path === "src/kept.ts")?.lines, 2);
    await mkdir(path.join(workspace, "packages/shop/test"), { recursive: true });
    await writeFile(path.join(workspace, "packages/shop/package.json"), JSON.stringify({ name: "@x/shop", exports: { "./claim": "./src/claim.ts" } }));
    await writeFile(path.join(workspace, "packages/shop/test/helper.ts"), 'export { claim } from "@x/shop/claim";\n');
    await writeFile(path.join(workspace, 'packages/shop/test/雪 space.test.ts'), 'import { claim } from "./helper.js";\ntest("3.1 a claim holds", () => claim());\n');
    await rm(path.join(workspace, "packages/shop/src/next.ts"));
    commit(workspace);
    git(workspace, "push", "origin", "HEAD:main");
    const last = await reader.read(main, stories);
    assert.equal(last["story-shop"]?.files.find(file => file.path === "src/claim.ts")?.capability, "cap-claims");
    assert.equal(last["story-shop"]?.files.some(file => file.path === "src/next.ts"), false);
    assert.ok(last["story-shop"]?.tests?.some(file => file.path === "test/雪 space.test.ts"));
    git(main, "remote", "set-url", "origin", path.join(folder, "missing.git"));
    assert.equal((await reader.read(main, stories))["story-shop"], last["story-shop"], "offline retains fetched main");
  } finally {
    await removeTemp(folder);
  }
});

test("8.11 a stalled origin is bounded, shared across worktrees and readers, and leaves the event loop free", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-stall-"));
  const sockets = new Set<import("node:net").Socket>();
  let connections = 0;
  const server = createServer(socket => {
    connections++;
    sockets.add(socket);
    socket.on("error", () => {});
    socket.resume();
    socket.on("close", () => sockets.delete(socket));
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as import("node:net").AddressInfo;
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "pipe", windowsHide: true });
    git("init", "-b", "main");
    git("-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "fixture");
    const workspace = path.join(folder, "workspace");
    git("worktree", "add", "--detach", workspace, "HEAD");
    git("remote", "add", "origin", `git://127.0.0.1:${address.port}/stall.git`);
    const started = Date.now();
    let finished = false;
    const readings = Promise.allSettled([codeSurveyReader().read(folder, tree), codeSurveyReader().read(workspace, tree)]).then(result => { finished = true; return result; });
    await quietFor(() => finished, 50, "the readings finishing while Git is still waiting");
    const results = await readings;
    assert.ok(results.every(result => result.status === "rejected"));
    assert.equal(connections, 1, "the two readers share the same pending fetch");
    assert.ok(Date.now() - started < 15_000, "Git's timeout bounds a nonresponsive origin");
    await waitUntil(() => sockets.size === 0, 5_000, "the stalled fetch's connection to close: no git process the reading started outlives it");
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await removeTemp(folder);
  }
});

test("8.11 an unreachable origin with no fetched main fails instead of presenting workspace code as merged", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-offline-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "pipe", windowsHide: true });
    git("init", "-b", "main");
    git("remote", "add", "origin", path.join(folder, "missing.git"));
    await assert.rejects(codeSurveyReader().read(folder, tree), /merged.*origin\/main/i);
  } finally {
    await removeTemp(folder);
  }
});

test("8.11 an origin with no fetchable main is refused in words naming why, whether the origin has no main or cannot be read, and the refusal is told apart by its message alone", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-no-main-"));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", windowsHide: true });
  try {
    const origin = path.join(folder, "origin.git");
    const checkout = path.join(folder, "checkout");
    git(folder, "init", "--quiet", "--bare", "-b", "master", origin);
    git(folder, "init", "--quiet", "-b", "master", checkout);
    git(checkout, "-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", "fixture");
    git(checkout, "remote", "add", "origin", origin);
    git(checkout, "push", "--quiet", "origin", "master");
    const refused = async (why: RegExp) => {
      const error = await codeSurveyReader().read(checkout, tree).then(() => undefined, (failed: Error) => failed);
      assert.ok(error instanceof Error, "the survey is refused, not read from the workspace");
      assert.equal(noMergedMain(new Error(error.message)), true);
      assert.match(error.message, why);
    };
    await refused(/remote ref.*main/i);
    git(checkout, "remote", "set-url", "origin", path.join(folder, "missing.git"));
    await refused(/missing\.git/);
    assert.equal(noMergedMain(new Error("Git returned an incomplete survey blob.")), false);
  } finally {
    await removeTemp(folder);
  }
});

function configFixture(folder: string) {
  const checkout = path.join(folder, "checkout");
  const other = path.join(folder, "other");
  const origin = path.join(folder, "origin.git");
  const marker = path.join(folder, "ran.txt").replaceAll("\\", "/");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe", windowsHide: true }).trim();
  const commit = (cwd: string) => {
    git(cwd, "add", ".");
    git(cwd, "-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "fixture");
  };
  const land = async (lines: number) => {
    await writeFile(path.join(other, "packages/shop/src/claim.ts"), Array.from({ length: lines }, (_, at) => `export const line${at} = ${at};\n`).join(""));
    commit(other);
    git(other, "push", "--quiet", "origin", "main");
  };
  const ran = () => readFile(marker, "utf8").catch(() => "");
  const claimLines = async (reading: Promise<Record<string, StorySurvey>>) => (await reading)["story-shop"]?.files[0]?.lines;
  const fetchSaid = () => {
    try {
      git(checkout, "-c", "protocol.allow=never", ...["https", "ssh", "file", "git"].flatMap(name => ["-c", `protocol.${name}.allow=always`]),
        "fetch", "--quiet", "--no-tags", "--no-auto-maintenance", "--no-recurse-submodules", "--no-write-fetch-head", "origin", "+refs/heads/main:refs/remotes/origin/main");
      return "it succeeded";
    } catch (failed) {
      return String((failed as { stderr?: string }).stderr ?? failed).split("\n").filter(line => line.trim()).slice(0, 2).join(" | ");
    }
  };
  const fetched = async (reader: ReturnType<typeof codeSurveyReader>, lines: number, what: string) => {
    let last: number | undefined;
    await waitUntil(async () => (last = await claimLines(reader.read(checkout, tree))) === lines, 10_000, what).catch(async (error: Error) => {
      const locks = (await readdir(path.join(checkout, ".git"), { recursive: true })).filter(name => name.endsWith(".lock"));
      throw new Error(`${error.message}; the survey last answered ${last} lines; a fetch run here said: ${fetchSaid()}; locks under .git: ${locks.join(", ") || "none"}`, { cause: error });
    });
  };
  const script = async (name: string, tail = "") => {
    const file = path.join(folder, `${name}.sh`);
    await writeFile(file, `#!/bin/sh\necho ${name} >> "${marker}"\n${tail}`);
    await chmod(file, 0o755);
    return file.replaceAll("\\", "/");
  };
  return { checkout, other, origin, marker, git, commit, land, ran, claimLines, fetched, script };
}

test("8.35 the survey's Git runs no program its repository's settings name, and its fetch of main is skipped, with the reason, when those settings name an upload program, an ssh command or a credential helper", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-config-"));
  const { checkout, other, origin, marker, git, commit, land, ran, claimLines, fetched, script } = configFixture(folder);
  try {
    const hooks = path.join(folder, "hooks");
    await mkdir(hooks);
    for (const hook of ["reference-transaction", "post-index-change", "post-checkout"]) {
      await writeFile(path.join(hooks, hook), `#!/bin/sh\necho ${hook} >> "${marker}"\n`);
      await chmod(path.join(hooks, hook), 0o755);
    }
    await mkdir(path.join(checkout, "packages/shop/src"), { recursive: true });
    await writeFile(path.join(checkout, "packages/shop/src/claim.ts"), "export const claim = 1;\n");
    git(folder, "init", "--quiet", "--bare", "-b", "main", origin);
    git(checkout, "init", "--quiet", "-b", "main");
    git(checkout, "remote", "add", "origin", origin);
    commit(checkout);
    git(checkout, "push", "--quiet", "origin", "main");
    git(folder, "clone", "--quiet", "--", origin, other);
    git(checkout, "config", "core.fsmonitor", await script("fsmonitor"));
    git(checkout, "config", "core.hooksPath", hooks.replaceAll("\\", "/"));
    await writeFile(path.join(checkout, "packages/shop/src/local.ts"), "export const local = 1;\n");
    await land(2);

    const reader = codeSurveyReader();
    await fetched(reader, 2, "an ordinary origin still fetched");
    await importedSource(checkout, file => readFile(file, "utf8"));
    assert.equal(await ran(), "", "no hook nor file monitor ran");

    let lines = 2;
    for (const [key, value] of [["remote.origin.uploadpack", `${await script("uploadpack", 'exec git-upload-pack "$@"\n')}`],
      ["core.sshCommand", await script("ssh")], ["credential.helper", await script("credential")]] as const) {
      git(checkout, "config", key, value);
      await land(++lines);
      assert.equal(await claimLines(reader.read(checkout, tree)), 2, `${key} skips the fetch and the survey stays on the main already fetched`);
      git(checkout, "config", "--unset", key);
    }
    git(checkout, "config", "protocol.ext.allow", "always");
    git(checkout, "remote", "set-url", "origin", `ext::${(await script("ext")).replaceAll(" ", "% ")}`);
    assert.equal(await claimLines(reader.read(checkout, tree)), 2);
    assert.equal(await ran(), "", "nothing the settings name ran");

    git(checkout, "remote", "set-url", "origin", origin);
    await fetched(reader, lines, "the fetch resumed with the settings gone");
    git(checkout, "update-ref", "-d", "refs/remotes/origin/main");
    await rm(marker);
    git(checkout, "config", "core.sshCommand", await script("ssh"));
    await assert.rejects(codeSurveyReader().read(checkout, tree), (error: Error) =>
      /origin\/main/.test(error.message) && /core\.sshcommand/i.test(String((error.cause as Error | undefined)?.message)));
    assert.equal(await ran(), "");
  } finally {
    await removeTemp(folder);
  }
});

test("8.27 a start's reader answers its first ask from the main already fetched while it fetches, and its next ask waits on that fetch and surveys what it brought", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-start-"));
  const checkout = path.join(folder, "checkout");
  const other = path.join(folder, "other");
  const origin = path.join(folder, "origin.git");
  const sockets = new Set<import("node:net").Socket>();
  let connections = 0;
  const server = createServer(socket => {
    connections++;
    sockets.add(socket);
    socket.on("error", () => {});
    socket.resume();
    socket.on("close", () => sockets.delete(socket));
  });
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe", windowsHide: true }).trim();
  const commit = (cwd: string) => {
    git(cwd, "add", ".");
    git(cwd, "-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "fixture");
  };
  const claimLines = async (reading: Promise<Record<string, StorySurvey>>) => (await reading)["story-shop"]?.files[0]?.lines;
  try {
    await mkdir(path.join(checkout, "packages/shop/src"), { recursive: true });
    await writeFile(path.join(checkout, "packages/shop/src/claim.ts"), "export const claim = 1;\n");
    git(folder, "init", "--bare", "-b", "main", origin);
    git(checkout, "init", "-b", "main");
    git(checkout, "remote", "add", "origin", origin);
    commit(checkout);
    git(checkout, "push", "--quiet", "origin", "main");
    git(folder, "clone", "--quiet", "--", origin, other);
    await writeFile(path.join(other, "packages/shop/src/claim.ts"), "export const claim = 1;\nexport const landed = 2;\n");
    commit(other);
    git(other, "push", "--quiet", "origin", "main");

    const start = codeSurveyReader({ startFromFetched: true });
    assert.equal(await claimLines(start.read(checkout, tree)), 1, "the first ask answers from the main already fetched");
    assert.equal(await claimLines(start.read(checkout, tree)), 2, "the next ask surveys the newer main that fetch brought");

    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as import("node:net").AddressInfo;
    git(other, "worktree", "add", "--quiet", "--detach", path.join(folder, "stalled"), "HEAD");
    const stalled = path.join(folder, "stalled");
    git(stalled, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(stalled, "remote", "set-url", "origin", `git://127.0.0.1:${address.port}/stall.git`);
    const restarted = codeSurveyReader({ startFromFetched: true });
    assert.equal(await claimLines(restarted.read(stalled, tree)), 2);
    await waitUntil(() => connections > 0, 4_000, "the start's fetch to connect");
    assert.equal(connections, 1, "the start's fetch was asked for");
    assert.equal(sockets.size, 1, "and is still open after the first answer, which did not wait on it");
    assert.equal(await claimLines(restarted.read(stalled, tree)), 2, "a fetch that fails leaves the next ask on the main already fetched");
    assert.equal(connections, 1, "the next ask waits on the start's fetch rather than starting another");
    await waitUntil(() => sockets.size === 0, 5_000, "the start's fetch's connection to close: no git process the reading started outlives it");
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await removeTemp(folder);
  }
});
