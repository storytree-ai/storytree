import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { claudeKimi } from "./claude-kimi.mjs";

const module = pathToFileURL(join(import.meta.dirname, "claude-kimi.mjs")).href;
const NAMES = ["ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL", "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
  "CLAUDE_CODE_MAX_CONTEXT_TOKENS", "CLAUDE_CODE_EFFORT_LEVEL", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "KIMI_API_KEY", "MARKER"];
const fake = `const chunks=[];process.stdin.on('data',(c)=>chunks.push(c));process.stdin.on('end',()=>{console.log(JSON.stringify({args:process.argv.slice(1),env:Object.fromEntries(${JSON.stringify(NAMES)}.map((n)=>[n,process.env[n]??null])),stdin:Buffer.concat(chunks).toString()}));console.error('claude stderr');process.exitCode=Number(process.env.FAKE_EXIT||0);});`;
const driver = (home, env, args, command) => `import(${JSON.stringify(module)}).then(({ claudeKimi }) => claudeKimi(${JSON.stringify(args)}, { home: ${JSON.stringify(home)}, env: ${JSON.stringify(env)}, command: ${JSON.stringify(command)} })).then((code) => { process.exitCode = code; });`;

async function setup(t, { secrets = { KIMI_API_KEY: "secret-kimi-key" }, kimi } = {}) {
  const home = await mkdtemp(join(tmpdir(), "claude-kimi-"));
  t.after(() => removeTemp(home));
  await mkdir(join(home, ".storytree")); await mkdir(join(home, ".claude"));
  if (secrets) await writeFile(join(home, ".storytree", "secrets.json"), JSON.stringify(secrets));
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ engines: { claude: { model: "claude-model" }, ...(kimi ? { kimi } : {}) }, machineOnly: true }));
  await writeFile(join(home, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_MODEL: "claude-settings-model" } }));
  return home;
}

function run(home, { env = {}, args = [], stdin = "", fakeExit = 0 } = {}) {
  const command = [process.execPath, "-e", fake, "--"];
  const caller = { PATH: process.env.PATH, HOME: home, FAKE_EXIT: String(fakeExit), ...env };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", driver(home, caller, args, command)], { env: { PATH: process.env.PATH }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (c) => { stdout += c; }); child.stderr.on("data", (c) => { stderr += c; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

const expected = (baseUrl, model, window, key) => ({
  ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_API_KEY: key, ANTHROPIC_AUTH_TOKEN: null, CLAUDE_CODE_OAUTH_TOKEN: null,
  ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_FABLE_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model,
  ANTHROPIC_DEFAULT_HAIKU_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL: model, CLAUDE_CODE_AUTO_COMPACT_WINDOW: window, CLAUDE_CODE_MAX_CONTEXT_TOKENS: window,
  CLAUDE_CODE_EFFORT_LEVEL: "high", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", KIMI_API_KEY: null, MARKER: "kept",
});

test("22.6 · claude-kimi runs claude with the arguments it was given and its caller's terminal input and output, the caller's environment kept, the kimi engine's variables set from the pool configuration, the key from secrets.json, and ANTHROPIC_AUTH_TOKEN and CLAUDE_CODE_OAUTH_TOKEN removed", async (t) => {
  const callerEnv = { MARKER: "kept", ANTHROPIC_AUTH_TOKEN: "inherited-auth", CLAUDE_CODE_OAUTH_TOKEN: "inherited-oauth", ANTHROPIC_BASE_URL: "https://api.anthropic.com", ANTHROPIC_MODEL: "inherited-model" };
  const args = ["--resume", "two words", "--model", "x\"y", "$HOME"];
  const home = await setup(t);
  const first = await run(home, { env: callerEnv, args, stdin: "typed by the owner\n" });
  assert.equal(first.code, 0, first.stderr);
  assert.deepEqual(JSON.parse(first.stdout), { args, env: expected("https://api.kimi.ai/coding/", "k3.1-pro", "262144", "secret-kimi-key"), stdin: "typed by the owner\n" });
  assert.equal(first.stderr, "claude stderr\n");
  const configured = await setup(t, { kimi: { model: "kimi-k3[1m]", baseUrl: "https://api.moonshot.ai/anthropic" } });
  const second = await run(configured, { env: callerEnv });
  assert.equal(second.code, 0, second.stderr);
  assert.deepEqual(JSON.parse(second.stdout).env, expected("https://api.moonshot.ai/anthropic", "kimi-k3[1m]", "1048576", "secret-kimi-key"));
});

test("22.6 · claude-kimi takes KIMI_API_KEY from its environment before secrets.json, writes the key to no file and leaves ~/.claude/settings.json and secrets.json as they were", async (t) => {
  const home = await setup(t, { secrets: { KIMI_API_KEY: "stored-key" } });
  const settings = await readFile(join(home, ".claude", "settings.json"), "utf8"), stored = await readFile(join(home, ".storytree", "secrets.json"), "utf8");
  const result = await run(home, { env: { MARKER: "kept", KIMI_API_KEY: "environment-key" } });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).env.ANTHROPIC_API_KEY, "environment-key");
  assert.equal(await readFile(join(home, ".claude", "settings.json"), "utf8"), settings);
  assert.equal(await readFile(join(home, ".storytree", "secrets.json"), "utf8"), stored);
  for (const name of await readdir(home, { recursive: true, withFileTypes: true })) {
    if (name.isFile()) assert.ok(!(await readFile(join(name.parentPath, name.name), "utf8")).includes("environment-key"), `${name.name} holds the key`);
  }
});

test("22.6 · claude-kimi exits with claude's own exit code", async (t) => {
  const home = await setup(t);
  for (const code of [0, 3, 130]) assert.equal((await run(home, { fakeExit: code })).code, code);
  for (const code of [0, 3]) assert.equal(await claudeKimi([], { home, env: { PATH: process.env.PATH, HOME: home }, command: [process.execPath, "-e", `process.exit(${code})`, "--"] }), code);
});

test("22.6 · claude-kimi with no KIMI_API_KEY, or an empty one, starts no claude, names KIMI_API_KEY and no value, and exits non-zero", async (t) => {
  for (const [secrets, env] of [[null, {}], [{}, {}], [{ KIMI_API_KEY: "" }, {}], [null, { KIMI_API_KEY: "" }], [{ OTHER: "other-secret-value" }, {}]]) {
    const home = await setup(t, { secrets });
    const result = await run(home, { env: { MARKER: "kept", ANTHROPIC_AUTH_TOKEN: "inherited-auth", ...env }, args: ["--help"] });
    const what = JSON.stringify([secrets, env]);
    assert.notEqual(result.code, 0, what);
    assert.equal(result.stdout, "", what);
    assert.doesNotMatch(result.stderr, /claude stderr/, what);
    assert.match(result.stderr, /KIMI_API_KEY/, what);
    assert.doesNotMatch(result.stderr, /other-secret-value|inherited-auth/, what);
  }
});

test("22.6 · claude-kimi with a secrets.json that is not valid JSON and no KIMI_API_KEY in its environment starts no claude, names KIMI_API_KEY and exits non-zero", async (t) => {
  const home = await setup(t, { secrets: null });
  await writeFile(join(home, ".storytree", "secrets.json"), "{ not json");
  const result = await run(home, { env: { MARKER: "kept" }, args: ["--help"] });
  assert.notEqual(result.code, 0);
  assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, /claude stderr/);
  assert.match(result.stderr, /KIMI_API_KEY/);
});

test("22.6 · the script run directly, as box/claude-kimi runs it, with no KIMI_API_KEY names KIMI_API_KEY and exits non-zero", async (t) => {
  const home = await setup(t, { secrets: null });
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, "claude-kimi.mjs"), "--help"], { env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home }, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (c) => { stderr += c; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stderr }));
  });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /KIMI_API_KEY/);
});
