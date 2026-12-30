import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { appHome } from "./fixtures/github-app.mjs";
import { HELPED, linkToNothing, run, standInHelper } from "./fixtures/helper-socket.mjs";

const skip = process.platform !== "linux" && "platform:linux: box/gh/gh and run-lane.sh are the Mint box's bash scripts";
const WRAPPER = resolve(fileURLToPath(new URL("../box/gh", import.meta.url)));
const CHECKOUT = resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const FACTORY = join(CHECKOUT, "factory");
const TOKEN = ["ghs", "16C7e42F292c6912E7710c838347Ae178B4a"].join("_");

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "box-gh-"));
  t.after(() => removeTemp(path));
  return path;
}

async function fakeGh(dir, name) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "gh"), `#!/usr/bin/env bash
echo "${name}"
for a in "$@"; do echo "arg:$a"; done
echo "GH_TOKEN=\${GH_TOKEN-unset}"
echo "stdin:$(cat)"
exit 7
`);
  await chmod(join(dir, "gh"), 0o755);
}

async function ghOnPath(t) {
  const dir = await folder(t);
  await fakeGh(join(dir, "earlier"), "an earlier gh");
  await fakeGh(join(dir, "real"), "the real gh");
  await fakeGh(join(dir, "later"), "a later gh");
  return [join(dir, "earlier"), WRAPPER, join(dir, "real"), join(dir, "later"), process.env.PATH].join(delimiter);
}

function gh(path, env) {
  return spawnSync(join(WRAPPER, "gh"), ["pr", "comment", "1056", "--body", "two words"], { input: "from stdin", encoding: "utf8", env: { ...env, PATH: path } });
}

const passedThrough = (token) => ["the real gh", "arg:pr", "arg:comment", "arg:1056", "arg:--body", "arg:two words", `GH_TOKEN=${token}`, "stdin:from stdin", ""].join("\n");

test("20.2 · the gh wrapper runs the next gh on PATH after its own folder with its arguments, stdin and exit code, and the installation token as GH_TOKEN over the one it was given, whether STORYTREE_GITHUB_AS is unset, owner or app", { skip }, async (t) => {
  const path = await ghOnPath(t);
  const home = await appHome(t, { cache: { token: TOKEN, expiresAt: new Date(Date.now() + 50 * 60_000).toISOString() } });
  const base = { ...process.env, HOME: home };
  delete base.STORYTREE_GITHUB_AS;
  delete base.GH_TOKEN;

  const unset = gh(path, base);
  assert.deepEqual([unset.status, unset.stdout], [7, passedThrough(TOKEN)], unset.stderr);
  const given = gh(path, { ...base, GH_TOKEN: "gho_owners0wnL0gin" });
  assert.deepEqual([given.status, given.stdout], [7, passedThrough(TOKEN)], given.stderr);
  const owner = gh(path, { ...base, STORYTREE_GITHUB_AS: "owner", GH_TOKEN: "gho_owners0wnL0gin" });
  assert.deepEqual([owner.status, owner.stdout], [7, passedThrough(TOKEN)], owner.stderr);
  const app = gh(path, { ...base, STORYTREE_GITHUB_AS: "app", GH_TOKEN: "gho_owners0wnL0gin" });
  assert.deepEqual([app.status, app.stdout], [7, passedThrough(TOKEN)], app.stderr);
});

test("20.2 · with no App files the gh wrapper exits non-zero without running gh, whether STORYTREE_GITHUB_AS is unset, owner or app, rather than fall back to the owner's login", { skip }, async (t) => {
  const path = await ghOnPath(t);
  const home = await folder(t);
  const base = { ...process.env, HOME: home, GH_TOKEN: "gho_owners0wnL0gin" };
  delete base.STORYTREE_GITHUB_AS;
  for (const [as, env] of [["unset", base], ["owner", { ...base, STORYTREE_GITHUB_AS: "owner" }], ["app", { ...base, STORYTREE_GITHUB_AS: "app" }]]) {
    const run = gh(path, env);
    assert.equal(run.error, undefined, `${as}: the wrapper is there to refuse`);
    assert.notEqual(run.status, 0, `${as}: refused`);
    assert.equal(run.stdout, "", `${as}: no gh ran`);
  }
});

const helperGh = (path, home) => run(join(WRAPPER, "gh"), ["pr", "comment", "1056", "--body", "two words"],
  { input: "from stdin", env: { ...process.env, HOME: home, PATH: path, GH_TOKEN: "gho_owners0wnL0gin" } });

test("20.8 · with a helper.sock in the App folder and no key there, the gh wrapper runs gh with the helper's token as GH_TOKEN", { skip }, async (t) => {
  const path = await ghOnPath(t);
  const home = await appHome(t, { json: false, pem: false });
  await standInHelper(t, home);
  const done = await helperGh(path, home);
  assert.deepEqual([done.status, done.stdout], [7, passedThrough(HELPED)], done.stderr);
});

test("20.8 · with a helper.sock that gives no token the gh wrapper exits non-zero without running gh, the key and cached token in the same folder unused", { skip }, async (t) => {
  const path = await ghOnPath(t);
  for (const [what, place] of [
    ["a link to nothing", (home) => linkToNothing(home)],
    ["a helper answering an error", (home) => standInHelper(t, home, { reply: { error: "GitHub made no installation token (401)" } })],
  ]) {
    const home = await appHome(t, { cache: { token: TOKEN, expiresAt: new Date(Date.now() + 50 * 60_000).toISOString() } });
    await place(home);
    const done = await helperGh(path, home);
    assert.notEqual(done.status, 0, `${what}: refused`);
    assert.equal(done.stdout, "", `${what}: no gh ran`);
  }
});

test("20.3 · box/run-lane.sh puts box/gh first on PATH for the lane it runs", { skip }, async (t) => {
  const home = await folder(t);
  await mkdir(join(home, "code"));
  await symlink(CHECKOUT, join(home, "code", "storytree03"));
  const bin = join(home, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "node"), `#!/usr/bin/env bash
echo "$PATH"
command -v gh
`);
  await chmod(join(bin, "node"), 0o755);
  const run = spawnSync("bash", [join(FACTORY, "plugins", "micks-agent-runner", "box", "run-lane.sh"), "status"], {
    encoding: "utf8", env: { ...process.env, HOME: home, PATH: [bin, "/usr/bin", "/bin"].join(delimiter) } });
  assert.equal(run.status, 0, run.stderr);
  const [path, found] = run.stdout.trim().split("\n");
  const wrapper = join(realpathSync(FACTORY), "plugins", "micks-agent-runner", "box", "gh");
  assert.equal(realpathSync(path.split(delimiter)[0]), wrapper);
  assert.equal(realpathSync(found), join(wrapper, "gh"), "a gh the lane runs is the wrapper");
});

test("15.4 · a lane started by hand through box/run-lane.sh runs this plugin's runner in the caller's folder with the run or status arguments, no parent lane's mark, and storytree's TypeScript loader", { skip }, async (t) => {
  const root = await folder(t);
  const home = join(root, "home"), caller = join(root, "caller");
  const plugin = join(home, "code", "storytree03", "factory", "plugins", "micks-agent-runner");
  await mkdir(join(plugin, "box"), { recursive: true }); await mkdir(join(plugin, "src")); await mkdir(caller);
  const here = dirname(fileURLToPath(import.meta.url));
  await copyFile(join(here, "..", "box", "run-lane.sh"), join(plugin, "box", "run-lane.sh"));
  await symlink(WRAPPER, join(plugin, "box", "gh"), "dir");
  await symlink(join(here, "..", "node_modules"), join(plugin, "node_modules"), "dir");
  await writeFile(join(plugin, "src", "runner.mjs"), `const { openActivityLog } = await import(${JSON.stringify(import.meta.resolve("@storytree/session-management"))});\n`
    + `console.log(JSON.stringify({ argv: process.argv.slice(2), mark: process.env.STORYTREE_LANE_RUN ?? null, loaded: typeof openActivityLog, cwd: process.cwd() }));\n`);
  const { NODE_OPTIONS: _options, ...env } = process.env;
  const lane = (args) => spawnSync("bash", [join(plugin, "box", "run-lane.sh"), ...args], { cwd: caller, encoding: "utf8", env: { ...env, HOME: home, STORYTREE_LANE_RUN: "parent-mark" } });
  const seen = async (run) => {
    assert.equal(run.status, 0, run.stderr);
    const reported = JSON.parse(run.stdout.trim());
    return { ...reported, cwd: await realpath(reported.cwd) };
  };
  const where = await realpath(caller);
  assert.deepEqual(await seen(lane(["brief.md", "log", "err", "extra"])),
    { argv: ["run", "brief.md", "log", "err", "extra"], mark: null, loaded: "function", cwd: where });
  assert.deepEqual(await seen(lane(["status"])), { argv: ["status"], mark: null, loaded: "function", cwd: where });
});
