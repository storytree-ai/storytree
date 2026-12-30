import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { verify } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { APP, KEYS, appHome, keyLines } from "./fixtures/github-app.mjs";
import { HELPED, HELPED_NAME, deadSocket, linkToNothing, run, standInHelper } from "./fixtures/helper-socket.mjs";
import { GH_WRAPPER, appEnv, botAuthor, installationToken, servicePath } from "./github-app.mjs";
import { poolConfig } from "./pool-config.mjs";

const skip = process.platform === "win32" && "platform:posix: the App's 0600 key and 0700 folder are the Mint box's file modes";
const SCRIPT = fileURLToPath(new URL("./github-app.mjs", import.meta.url));
const WRAPPER = resolve(fileURLToPath(new URL("../box/gh", import.meta.url)));
const NOW = Date.parse("2026-11-19T12:00:00.789Z");
const MINUTE = 60_000;
const TOKEN = ["ghs", "16C7e42F292c6912E7710c838347Ae178B4a"].join("_");
const RENEWED = ["ghs", "9fK2mQ7xR4tL8vN1pB6cW3zY5hJ0dS2gA7eU"].join("_");
const BOT_ID = 251234567;

const cacheFile = (home) => join(home, ".storytree", "github-app", "automation.token.json");

function fakeGitHub({ token = TOKEN, expiresAt = new Date(NOW + 60 * MINUTE).toISOString(), status = 201 } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", headers: new Headers(init.headers) });
    if (decodeURIComponent(String(url)) === `https://api.github.com/users/${APP.name}[bot]`) {
      return new Response(JSON.stringify({ login: `${APP.name}[bot]`, id: BOT_ID, type: "Bot" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url) === `https://api.github.com/app/installations/${APP.installationId}/access_tokens`) {
      const body = status === 201 ? { token, expires_at: expiresAt, permissions: { contents: "read", pull_requests: "write" }, repository_selection: "all" }
        : { message: "A JSON web token could not be decoded", documentation_url: "https://docs.github.com/rest" };
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  };
  return { fetch, calls };
}

const fromBase64url = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

async function appConfig(t, fields) {
  const home = await appHome(t, { json: false, pem: false });
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify(fields));
  return poolConfig({ home, env: {} });
}

const SHARED = [["github owner", { github: "owner" }], ["github app", { github: "app" }], ["no github field", {}]];
const withoutAs = ({ STORYTREE_GITHUB_AS: _as, ...env }) => env;

test("20.1 · with no cached token, the token command signs an RS256 JWT for the App (iat a minute before now, exp ten minutes after), POSTs it as a Bearer to the installation's access_tokens, and caches the token and its expiry in a 0600 file", { skip }, async (t) => {
  const home = await appHome(t);
  const github = fakeGitHub({ expiresAt: "2026-11-19T13:00:00Z" });
  assert.equal(await installationToken({ home, now: () => NOW, fetch: github.fetch }), TOKEN);

  assert.equal(github.calls.length, 1);
  const [call] = github.calls;
  assert.equal(call.url, `https://api.github.com/app/installations/98765432/access_tokens`);
  assert.equal(call.method, "POST");
  const [scheme, jwt] = call.headers.get("authorization").split(" ");
  assert.equal(scheme, "Bearer");
  const [header, payload, signature] = jwt.split(".");
  assert.deepEqual(fromBase64url(header), { alg: "RS256", typ: "JWT" });
  const claims = fromBase64url(payload);
  const iat = Math.floor(NOW / 1000) - 60;
  assert.deepEqual({ iat: claims.iat, exp: claims.exp, iss: String(claims.iss) }, { iat, exp: iat + 600, iss: "2468013" });
  assert.equal(verify("sha256", Buffer.from(`${header}.${payload}`), KEYS.publicKey, Buffer.from(signature, "base64url")), true, "signed by the App's key");

  const cached = JSON.parse(await readFile(cacheFile(home), "utf8"));
  assert.deepEqual(Object.keys(cached).sort(), ["expiresAt", "token"]);
  assert.equal(cached.token, TOKEN);
  assert.equal(Date.parse(cached.expiresAt), Date.parse("2026-11-19T13:00:00Z"));
  assert.equal(statSync(cacheFile(home)).mode & 0o777, 0o600);
});

test("20.1 · a cached token with ten minutes or more left is handed back with no call to GitHub; with under ten minutes left a new one is made and cached", { skip }, async (t) => {
  const home = await appHome(t, { cache: { token: TOKEN, expiresAt: new Date(NOW + 10 * MINUTE).toISOString() } });
  const quiet = fakeGitHub({ token: RENEWED });
  assert.equal(await installationToken({ home, now: () => NOW, fetch: quiet.fetch }), TOKEN);
  assert.equal(quiet.calls.length, 0, "ten minutes left exactly is still the cached token");

  const renewing = fakeGitHub({ token: RENEWED, expiresAt: new Date(NOW + 1 + 60 * MINUTE).toISOString() });
  assert.equal(await installationToken({ home, now: () => NOW + 1, fetch: renewing.fetch }), RENEWED);
  assert.deepEqual(renewing.calls.map(({ url, method }) => [url, method]), [[`https://api.github.com/app/installations/98765432/access_tokens`, "POST"]]);
  const cached = JSON.parse(await readFile(cacheFile(home), "utf8"));
  assert.equal(cached.token, RENEWED);
  assert.equal(Date.parse(cached.expiresAt), NOW + 1 + 60 * MINUTE);
  assert.equal(statSync(cacheFile(home)).mode & 0o777, 0o600);

  const again = fakeGitHub({ token: "ghs_never" });
  assert.equal(await installationToken({ home, now: () => NOW + 1, fetch: again.fetch }), RENEWED);
  assert.equal(again.calls.length, 0, "the renewed token is the one cached");
});

test("20.1 · the token command refuses with no call to GitHub when automation.json or automation.pem is missing, the key is not 0600 or its folder not 0700, and no refusal or error holds the key", { skip }, async (t) => {
  const control = fakeGitHub();
  assert.equal(await installationToken({ home: await appHome(t), now: () => NOW, fetch: control.fetch }), TOKEN, "the same home, nothing wrong with it, is answered");

  const broken = [["-----BEGIN", "PRIVATE KEY-----"].join(" "), "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDsecretmarkXYZ", "-----END PRIVATE KEY-----", ""].join("\n");
  const faults = [
    ["no automation.json", { json: false }, KEYS.privateKey],
    ["no automation.pem", { pem: false }, KEYS.privateKey],
    ["a key readable by others (0644)", { pemMode: 0o644 }, KEYS.privateKey],
    ["a key its group can read (0640)", { pemMode: 0o640 }, KEYS.privateKey],
    ["a folder others can enter (0755)", { dirMode: 0o755 }, KEYS.privateKey],
  ];
  for (const [fault, options, pem] of faults) {
    const home = await appHome(t, options);
    const github = fakeGitHub();
    const error = await installationToken({ home, now: () => NOW, fetch: github.fetch }).then(() => undefined, (refusal) => refusal);
    assert.ok(error instanceof Error, `${fault}: refused`);
    assert.equal(github.calls.length, 0, `${fault}: no call to GitHub`);
    assert.equal(existsSync(cacheFile(home)), false, `${fault}: no token cached`);
    for (const line of keyLines(pem)) assert.equal(`${error.message}\n${error.stack}`.includes(line), false, `${fault}: the refusal holds none of the key`);
  }

  const unreadable = await appHome(t, { pem: broken });
  const error = await installationToken({ home: unreadable, now: () => NOW, fetch: fakeGitHub().fetch }).then(() => undefined, (refusal) => refusal);
  assert.ok(error instanceof Error, "a key that is no key is refused");
  assert.equal(`${error.message}\n${error.stack}`.includes("secretmarkXYZ"), false, "the error holds none of the key's text");

  const refusing = fakeGitHub({ status: 401 });
  const turnedAway = await installationToken({ home: await appHome(t), now: () => NOW, fetch: refusing.fetch }).then(() => undefined, (refusal) => refusal);
  assert.ok(turnedAway instanceof Error, "GitHub's 401 is an error, not a token");
  for (const line of keyLines()) assert.equal(`${turnedAway.message}\n${turnedAway.stack}`.includes(line), false, "GitHub's refusal holds none of the key");
});

test("20.1 · `node src/github-app.mjs token` prints the token alone", { skip }, async (t) => {
  const home = await appHome(t, { cache: { token: TOKEN, expiresAt: new Date(Date.now() + 50 * MINUTE).toISOString() } });
  const run = spawnSync(process.execPath, [SCRIPT, "token"], { env: { ...process.env, HOME: home }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.replace(/\n$/, ""), TOKEN);
});

test("20.3 · for a pool that is not machine-only the services' environment puts box/gh first on PATH and makes the App's token git's only credential for https://github.com, whatever the github field or STORYTREE_GITHUB_AS says; a machine-only pool's is returned as given", { skip }, async (t) => {
  const home = await appHome(t, { cache: { token: TOKEN, expiresAt: new Date(Date.now() + 50 * MINUTE).toISOString() } });
  const gitconfig = join(home, "gitconfig");
  await writeFile(gitconfig, "[credential]\n\thelper = \"!f() { echo username=owner; echo password=owners-login; }; f\"\n");
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  assert.equal(GH_WRAPPER, WRAPPER);
  const expected = {
    ...env, PATH: [WRAPPER, process.env.PATH].join(delimiter), GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.https://github.com.helper", GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "credential.https://github.com.helper", GIT_CONFIG_VALUE_1: undefined,
  };

  for (const [what, fields] of SHARED) {
    const config = await appConfig(t, fields);
    for (const [as, given] of [["unset", env], ["owner", { ...env, STORYTREE_GITHUB_AS: "owner" }], ["app", { ...env, STORYTREE_GITHUB_AS: "app" }]]) {
      const shared = servicePath(given, { config });
      assert.deepEqual(withoutAs({ ...shared, GIT_CONFIG_VALUE_1: undefined }), expected, `${what}, STORYTREE_GITHUB_AS ${as}`);
      assert.ok(shared.GIT_CONFIG_VALUE_1.startsWith("!") && shared.GIT_CONFIG_VALUE_1.includes(SCRIPT) && shared.GIT_CONFIG_VALUE_1.includes("git-credential"), `${what}, ${as}: ${shared.GIT_CONFIG_VALUE_1}`);
    }
  }

  const app = servicePath(env, { config: await appConfig(t, { github: "owner" }) });
  const fill = (host) => Object.fromEntries(spawnSync("git", ["credential", "fill"], { env: app, input: `protocol=https\nhost=${host}\n\n`, encoding: "utf8" })
    .stdout.trim().split("\n").map((line) => line.split(/=(.*)/s).slice(0, 2)));
  assert.deepEqual(fill("github.com"), { protocol: "https", host: "github.com", username: "x-access-token", password: TOKEN });
  assert.deepEqual(fill("gitlab.com"), { protocol: "https", host: "gitlab.com", username: "owner", password: "owners-login" }, "another host keeps the helper it had");

  for (const [what, fields] of [["machine-only", { machineOnly: true }], ["machine-only with github app", { machineOnly: true, github: "app" }]]) {
    const config = await appConfig(t, fields);
    assert.deepEqual(servicePath(env, { config }), env, what);
    assert.deepEqual(servicePath({ ...env, STORYTREE_GITHUB_AS: "app" }, { config }), { ...env, STORYTREE_GITHUB_AS: "app" }, `${what}, STORYTREE_GITHUB_AS app`);
  }
});

test("20.3 · for a pool that is not machine-only a lane engine's environment also names the App's bot, <name>[bot] with its noreply address from GitHub's user record, as git author and committer over the configured identity, whatever the github field says; a machine-only pool's is returned as given, GitHub not asked", { skip }, async (t) => {
  const home = await appHome(t, { cache: { token: TOKEN, expiresAt: new Date(NOW + 50 * MINUTE).toISOString() } });
  const env = { PATH: ["/usr/bin", "/bin"].join(delimiter), HOME: home, LANG: "C.UTF-8",
    GIT_AUTHOR_NAME: "Someone", GIT_AUTHOR_EMAIL: "1234567+someone@users.noreply.github.com", GIT_COMMITTER_NAME: "Someone", GIT_COMMITTER_EMAIL: "1234567+someone@users.noreply.github.com" };
  const bot = { name: "storytree-automation[bot]", email: "251234567+storytree-automation[bot]@users.noreply.github.com" };
  const expected = {
    ...env, PATH: [WRAPPER, "/usr/bin", "/bin"].join(delimiter), GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.https://github.com.helper", GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "credential.https://github.com.helper", GIT_CONFIG_VALUE_1: undefined,
    GIT_AUTHOR_NAME: bot.name, GIT_AUTHOR_EMAIL: bot.email, GIT_COMMITTER_NAME: bot.name, GIT_COMMITTER_EMAIL: bot.email,
  };

  for (const [what, fields] of SHARED) {
    const github = fakeGitHub();
    const app = await appEnv(env, { config: await appConfig(t, fields), home, fetch: github.fetch, now: () => NOW });
    assert.deepEqual(withoutAs({ ...app, GIT_CONFIG_VALUE_1: undefined }), expected, what);
    assert.ok(app.GIT_CONFIG_VALUE_1.startsWith("!") && app.GIT_CONFIG_VALUE_1.includes(SCRIPT) && app.GIT_CONFIG_VALUE_1.includes("git-credential"), `${what}: ${app.GIT_CONFIG_VALUE_1}`);
    assert.deepEqual(github.calls.map(({ url, method }) => [decodeURIComponent(url), method]), [["https://api.github.com/users/storytree-automation[bot]", "GET"]], what);
  }

  const quiet = fakeGitHub();
  assert.deepEqual(await appEnv(env, { config: await appConfig(t, { machineOnly: true, github: "app" }), home, fetch: quiet.fetch, now: () => NOW }), env);
  assert.deepEqual(await appEnv({ ...env, STORYTREE_GITHUB_AS: "app" }, { config: await appConfig(t, { machineOnly: true }), home, fetch: quiet.fetch, now: () => NOW }), { ...env, STORYTREE_GITHUB_AS: "app" });
  assert.equal(quiet.calls.length, 0, "a machine-only pool does not ask GitHub");
});

function credential(home, action, request) {
  return spawnSync(process.execPath, [SCRIPT, "git-credential", action], { env: { ...process.env, HOME: home }, input: request, encoding: "utf8" });
}

test("20.4 · the credential helper answers git's https://github.com request with x-access-token and the installation token, and nothing for another host, plain http, or store and erase", { skip }, async (t) => {
  const home = await appHome(t, { cache: { token: TOKEN, expiresAt: new Date(Date.now() + 50 * MINUTE).toISOString() } });

  const asked = credential(home, "get", "capability[]=authtype\ncapability[]=state\nprotocol=https\nhost=github.com\n\n");
  assert.equal(asked.status, 0, asked.stderr);
  const answer = Object.fromEntries(asked.stdout.trim().split("\n").map((line) => line.split(/=(.*)/s).slice(0, 2)));
  assert.equal(answer.username, "x-access-token");
  assert.equal(answer.password, TOKEN);

  for (const [what, action, request] of [
    ["another host", "get", "protocol=https\nhost=gitlab.com\n\n"],
    ["a host that only starts with github.com", "get", "protocol=https\nhost=github.com.example.net\n\n"],
    ["plain http", "get", "protocol=http\nhost=github.com\n\n"],
    ["store", "store", `protocol=https\nhost=github.com\nusername=x-access-token\npassword=${TOKEN}\n\n`],
    ["erase", "erase", "protocol=https\nhost=github.com\n\n"],
  ]) {
    const run = credential(home, action, request);
    assert.deepEqual([run.status, run.stdout], [0, ""], what);
  }
});

test("20.4 · a get whose pipe git leaves open after a github.com request, its input never ended, is answered with the token and the helper exits", { skip }, async (t) => {
  const home = await appHome(t, { cache: { token: TOKEN, expiresAt: new Date(Date.now() + 50 * MINUTE).toISOString() } });
  const child = spawn(process.execPath, [SCRIPT, "git-credential", "get"], { env: { ...process.env, HOME: home } });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const closed = new Promise((done) => child.once("close", (code, signal) => done({ code, signal })));
  const bound = setTimeout(() => child.kill("SIGKILL"), 10_000);
  t.after(() => { clearTimeout(bound); child.kill("SIGKILL"); });
  child.stdin.write("protocol=https\nhost=github.com\n");

  const ended = await closed;

  assert.deepEqual({ ...ended, stdout }, { code: 0, signal: null, stdout: `username=x-access-token\npassword=${TOKEN}\n` }, stderr);
});

const helped = process.platform !== "linux" && "platform:linux: the token helper is the Mint box's, on a Unix socket";
const HELPED_BOT = { name: "storytree-automation-box[bot]", email: "251234567+storytree-automation-box[bot]@users.noreply.github.com" };
const folderOf = (home) => join(home, ".storytree", "github-app");
const bare = (t) => appHome(t, { json: false, pem: false });
const beside = (t) => appHome(t, { cache: { token: TOKEN, expiresAt: new Date(Date.now() + 50 * MINUTE).toISOString() } });
const keptFiles = async (home) => Promise.all(["automation.json", "automation.pem", "automation.token.json"]
  .map(async (name) => [name, await readFile(join(folderOf(home), name), "utf8"), statSync(join(folderOf(home), name)).mtimeMs]));
const refusalOf = (promise) => promise.then((value) => assert.fail(`not refused: ${JSON.stringify(value)}`), (error) => error);

function botRecords() {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: decodeURIComponent(String(url)), method: init.method ?? "GET", authorization: new Headers(init.headers).get("authorization") });
    if (decodeURIComponent(String(url)) !== `https://api.github.com/users/${HELPED_NAME}[bot]`) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    return new Response(JSON.stringify({ login: `${HELPED_NAME}[bot]`, id: BOT_ID, type: "Bot" }), { status: 200 });
  };
  return { fetch, calls };
}

test("20.8 · with a helper.sock that is a socket or a link to one, and no automation.json, key or cache, the token is the helper's and the bot takes the App's name from the same answer, GitHub asked only for the bot's user record and nothing written", { skip: helped }, async (t) => {
  for (const linked of [false, true]) {
    const home = await bare(t);
    await standInHelper(t, home, linked ? { linkedFrom: await bare(t) } : {});
    const github = botRecords();
    assert.equal(await installationToken({ home, fetch: github.fetch }), HELPED);
    assert.equal(github.calls.length, 0, "no call to GitHub for a token");
    assert.deepEqual(await botAuthor({ home, fetch: github.fetch }), HELPED_BOT);
    assert.deepEqual(github.calls, [{ url: `https://api.github.com/users/${HELPED_NAME}[bot]`, method: "GET", authorization: `Bearer ${HELPED}` }]);
    assert.deepEqual(await readdir(folderOf(home)), ["helper.sock"]);
  }
});

test("20.8 · with a helper.sock, a key, automation.json and a fresh token cache beside it are neither used nor changed: the token and the bot's name are the helper's", { skip: helped }, async (t) => {
  const home = await beside(t);
  const before = await keptFiles(home);
  await standInHelper(t, home);
  const github = botRecords();
  assert.equal(await installationToken({ home, fetch: github.fetch }), HELPED);
  assert.deepEqual(await botAuthor({ home, fetch: github.fetch }), HELPED_BOT);
  assert.deepEqual(await keptFiles(home), before);
});

test("20.8 · with a helper.sock the token command, git's credential helper and a lane's environment take the helper's token and the App's name", { skip: helped }, async (t) => {
  const home = await bare(t);
  await standInHelper(t, home);
  const env = { ...process.env, HOME: home };
  const token = await run(process.execPath, [SCRIPT, "token"], { env });
  assert.deepEqual([token.status, token.stdout], [0, `${HELPED}\n`], token.stderr);
  const git = await run(process.execPath, [SCRIPT, "git-credential", "get"], { env, input: "protocol=https\nhost=github.com\n\n" });
  assert.deepEqual([git.status, git.stdout], [0, `username=x-access-token\npassword=${HELPED}\n`], git.stderr);
  const lane = await appEnv({ PATH: "/usr/bin" }, { home, config: await appConfig(t, {}), fetch: botRecords().fetch });
  assert.deepEqual([lane.GIT_AUTHOR_NAME, lane.GIT_AUTHOR_EMAIL, lane.GIT_COMMITTER_NAME, lane.GIT_COMMITTER_EMAIL],
    [HELPED_BOT.name, HELPED_BOT.email, HELPED_BOT.name, HELPED_BOT.email]);
});

const WHY = "GitHub made no installation token (401: Bad credentials)";
const NO_TOKEN = [
  ["a link to nothing", (t, home) => linkToNothing(home), /the token helper could not be reached: ENOENT/],
  ["a socket nothing listens on", (t, home) => deadSocket(home), /the token helper could not be reached: ECONNREFUSED/],
  ["a helper answering an error", (t, home) => standInHelper(t, home, { reply: { error: WHY } }), /the token helper gave no token: GitHub made no installation token \(401: Bad credentials\)/],
  ["a helper that closes without answering", (t, home) => standInHelper(t, home, { reply: "nothing" }), /the token helper closed without a readable answer/],
];
const reasonIn = (text, home) => text.replaceAll(join(folderOf(home), "helper.sock"), "");

test("20.8 · when the helper cannot be reached, answers an error or closes without answering, the token, the bot and a lane's environment are refused saying why, and the key and cache in the same folder are not used in its place", { skip: helped }, async (t) => {
  for (const [what, place, why] of NO_TOKEN) {
    const home = await beside(t);
    const before = await keptFiles(home);
    await place(t, home);
    const github = botRecords();
    for (const [act, attempt] of [
      ["the token", () => installationToken({ home, fetch: github.fetch })],
      ["the bot", () => botAuthor({ home, fetch: github.fetch })],
      ["a lane's environment", async () => appEnv({ PATH: "/usr/bin" }, { home, config: await appConfig(t, {}), fetch: github.fetch })],
    ]) {
      assert.match(reasonIn((await refusalOf(attempt())).message, home), why, `${what}, ${act}`);
    }
    assert.equal(github.calls.length, 0, `${what}: GitHub not asked`);
    assert.deepEqual(await keptFiles(home), before, what);
  }
});

test("20.8 · when the helper gives no token the token command and git's credential helper print nothing and say why, the key and cache beside it unused", { skip: helped }, async (t) => {
  for (const [what, place, why] of NO_TOKEN) {
    const home = await beside(t);
    await place(t, home);
    const env = { ...process.env, HOME: home };
    const token = await run(process.execPath, [SCRIPT, "token"], { env });
    assert.deepEqual([token.status, token.stdout], [1, ""], `${what}: ${token.stderr}`);
    assert.match(reasonIn(token.stderr, home), why, what);
    const git = await run(process.execPath, [SCRIPT, "git-credential", "get"], { env, input: "protocol=https\nhost=github.com\n\n" });
    assert.deepEqual([git.status, git.stdout], [1, ""], `${what}: ${git.stderr}`);
    assert.match(reasonIn(git.stderr, home), why, what);
  }
});

test("20.8 · when helper.sock cannot be looked for at all, the App folder's path being a file, the token and the bot are refused saying so, GitHub not asked", { skip: helped }, async (t) => {
  const home = folderOf(await bare(t));
  await mkdir(join(home, ".storytree"));
  await writeFile(folderOf(home), "not a folder");
  const github = botRecords();
  for (const attempt of [() => installationToken({ home, fetch: github.fetch }), () => botAuthor({ home, fetch: github.fetch })]) {
    assert.match(reasonIn((await refusalOf(attempt())).message, home), /the token helper's socket could not be looked for \(ENOTDIR/);
  }
  assert.equal(github.calls.length, 0);
});

function watched(promise) {
  const seen = {};
  seen.ended = promise.then((value) => { seen.outcome = { value }; }, (error) => { seen.outcome = { error }; });
  return seen;
}

const delivered = () => new Promise((done) => setImmediate(done));

test("20.8 · a helper that has not answered is still waited for just under 30 seconds and given up on at 30, the key beside it unused; one that answers just inside them is taken", { skip: helped }, async (t) => {
  const silent = await beside(t);
  const never = await standInHelper(t, silent, { reply: "silence" });
  const slow = await bare(t);
  const late = await standInHelper(t, slow, { afterMs: 29_999 });
  const github = botRecords();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const refused = watched(installationToken({ home: silent, fetch: github.fetch }));
    await Promise.race([never.connected, refused.ended]);
    t.mock.timers.tick(29_999);
    await delivered();
    assert.equal(refused.outcome, undefined, "still waited for at 29.999 s");
    t.mock.timers.tick(1);
    await delivered();
    assert.match(reasonIn(String(refused.outcome?.error?.message), silent), /the token helper did not answer within 30 s/);
    assert.equal(github.calls.length, 0);

    const taken = watched(installationToken({ home: slow }));
    await Promise.race([late.connected, taken.ended]);
    t.mock.timers.tick(29_999);
    await taken.ended;
    assert.deepEqual(taken.outcome, { value: HELPED });
  } finally {
    t.mock.timers.reset();
  }
});
