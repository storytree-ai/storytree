import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { verify } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { chmod, copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import { FAKE_GITHUB, PRELOADED_TOKEN } from "./fixtures/fake-github-fetch.mjs";
import { APP, KEYS, appHome, keyLines } from "./fixtures/github-app.mjs";
import { ask, run } from "./fixtures/helper-socket.mjs";
import { copiedFiles, sandbox } from "./fixtures/token-helper-installer.mjs";

const skip = process.platform !== "linux" && "platform:linux: the token helper is the Mint box's, on a Unix socket under Linux file modes";
const HELPER = fileURLToPath(new URL("./token-helper.mjs", import.meta.url));
const PRELOAD = fileURLToPath(new URL("./fixtures/fake-github-fetch.mjs", import.meta.url));
const NOW = Date.parse("2026-12-30T09:00:00.000Z");
const MINUTE = 60_000;
const NAMED = { ...APP, name: "storytree-automation-box" };
const TOKENS = [["ghs", "16C7e42F292c6912E7710c838347Ae178B4a"], ["ghs", "9fK2mQ7xR4tL8vN1pB6cW3zY5hJ0dS2gA7eU"], ["ghs", "Tq8wE5rY2uI9oP6aS3dF7gH4jK1lZ0xC8vBn"],
  ["ghs", "Mn4bV7cX1zL9kJ3hG6fD2sA8pO5iU0yT4rEw"], ["ghs", "Qa1sW2dE3fR4gT5hY6jU7kI8lO9pZ0xC2vBm"], ["ghs", "Zx9cV8bN7mA6sD5fG4hJ3kL2qW1eR0tY5uIo"]].map((parts) => parts.join("_"));

function fakeGitHub(clock) {
  const github = { calls: [], status: 201, hold: () => undefined };
  let made = 0;
  github.fetch = async (url, init = {}) => {
    github.calls.push({ url: String(url), method: init.method ?? "GET", headers: new Headers(init.headers) });
    await github.hold();
    if (github.status !== 201) return new Response(JSON.stringify({ message: "A JSON web token could not be decoded" }), { status: github.status });
    return new Response(JSON.stringify({ token: TOKENS[made++], expires_at: new Date(clock.at + 60 * MINUTE).toISOString() }), { status: 201 });
  };
  return github;
}

async function temporary(t) {
  const path = await mkdtemp(join(tmpdir(), "th-"));
  t.after(() => removeTemp(path));
  return path;
}

const appFolderOf = async (t, options = {}) => join(await appHome(t, { json: NAMED, ...options }), ".storytree", "github-app");

async function serve(t, { folder, clock = { at: NOW }, github = fakeGitHub(clock) }) {
  const { serveTokens } = await import("./token-helper.mjs");
  const socket = join(await temporary(t), "token.sock");
  const server = await serveTokens({ folder, socket, now: () => clock.at, fetch: github.fetch });
  t.after(() => { server.close(); });
  return { server, socket, clock, github };
}

async function answer(socket) {
  const text = await ask(socket);
  assert.match(text, /^[^\n]+\n$/, `one line, then the connection is closed: ${JSON.stringify(text)}`);
  return JSON.parse(text);
}

const given = (reply) => ({ ...reply, expiresAt: Date.parse(reply.expiresAt) });
const held = (token, expiresAt) => ({ token, expiresAt, name: "storytree-automation-box" });
const fromBase64url = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

test("20.7 · serveTokens listens on a socket of mode 0660, whatever the umask, and answers a connection that sends nothing with one line { token, expiresAt, name }, then closes it: the token made with the App folder's key as 20.1 makes one, the name automation.json's", { skip }, async (t) => {
  const folder = await appFolderOf(t);
  for (const umask of [0o077, 0o000]) {
    const before = process.umask(umask);
    let helper;
    try { helper = await serve(t, { folder }); }
    finally { process.umask(before); }
    const listening = statSync(helper.socket);
    assert.deepEqual([listening.isSocket(), (listening.mode & 0o777).toString(8)], [true, "660"], `under umask ${umask.toString(8)}`);

    assert.deepEqual(given(await answer(helper.socket)), held(TOKENS[0], NOW + 60 * MINUTE));

    assert.equal(helper.github.calls.length, 1);
    const [call] = helper.github.calls;
    assert.deepEqual([call.url, call.method], ["https://api.github.com/app/installations/98765432/access_tokens", "POST"]);
    const [scheme, jwt] = call.headers.get("authorization").split(" ");
    assert.equal(scheme, "Bearer");
    const [header, payload, signature] = jwt.split(".");
    assert.deepEqual(fromBase64url(header), { alg: "RS256", typ: "JWT" });
    const claims = fromBase64url(payload);
    const iat = Math.floor(NOW / 1000) - 60;
    assert.deepEqual({ iat: claims.iat, exp: claims.exp, iss: String(claims.iss) }, { iat, exp: iat + 600, iss: "2468013" });
    assert.equal(verify("sha256", Buffer.from(`${header}.${payload}`), KEYS.publicKey, Buffer.from(signature, "base64url")), true, "signed by the App's key");
  }
});

test("20.7 · the helper hands the same token to every caller while ten minutes or more are left, and makes a new one once under ten minutes are left", { skip }, async (t) => {
  const { socket, clock, github } = await serve(t, { folder: await appFolderOf(t) });
  const first = held(TOKENS[0], NOW + 60 * MINUTE);
  assert.deepEqual(given(await answer(socket)), first);
  clock.at = NOW + 50 * MINUTE;
  assert.deepEqual(given(await answer(socket)), first, "ten minutes left exactly is still the held token");
  assert.equal(github.calls.length, 1);

  clock.at = NOW + 50 * MINUTE + 1;
  const second = held(TOKENS[1], NOW + 110 * MINUTE + 1);
  assert.deepEqual(given(await answer(socket)), second);
  assert.deepEqual(given(await answer(socket)), second, "the new token is the one held");
  assert.equal(github.calls.length, 2);
});

test("20.7 · callers that connect at once, before any token is held, are all answered with the same token", { skip }, async (t) => {
  const clock = { at: NOW };
  const github = fakeGitHub(clock);
  let release;
  const gate = new Promise((done) => { release = done; });
  github.hold = () => gate;
  const { server, socket } = await serve(t, { folder: await appFolderOf(t), clock, github });
  let accepted = 0;
  server.on("connection", () => { accepted++; });
  const asking = Array.from({ length: 5 }, () => answer(socket));
  await waitUntil(() => accepted === 5 && github.calls.length > 0, 10_000, "all five callers to be connected and GitHub asked");
  release();
  const replies = await Promise.all(asking);
  assert.equal(typeof replies[0].token, "string", JSON.stringify(replies[0]));
  assert.deepEqual(replies.map(({ token }) => token), Array(5).fill(replies[0].token));
});

test("20.7 · the token is held in memory and written nowhere: a cache file beside the key is neither handed out nor changed, and the App folder and the socket's folder gain nothing", { skip }, async (t) => {
  const stale = { token: "ghs_left_in_the_cache", expiresAt: new Date(NOW + 55 * MINUTE).toISOString() };
  const folder = await appFolderOf(t, { cache: stale });
  const names = await readdir(folder);
  const { socket, clock } = await serve(t, { folder });
  assert.deepEqual(given(await answer(socket)), held(TOKENS[0], NOW + 60 * MINUTE));
  clock.at = NOW + 55 * MINUTE;
  assert.equal((await answer(socket)).token, TOKENS[1]);
  assert.deepEqual((await readdir(folder)).sort(), names.sort());
  assert.deepEqual(JSON.parse(await readFile(join(folder, "automation.token.json"), "utf8")), stale);
  assert.deepEqual(await readdir(join(socket, "..")), ["token.sock"]);
});

test("20.7 · when no token can be made (no key, a badly kept or unreadable one, no automation.json) the answer is { error } holding none of the key, and the next connection after the fault is mended gets a token", { skip }, async (t) => {
  const pem = (folder) => join(folder, "automation.pem");
  const broken = [["-----BEGIN", "PRIVATE KEY-----"].join(" "), "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDsecretmarkXYZ", "-----END PRIVATE KEY-----", ""].join("\n");
  const write = async (path, text) => { await writeFile(path, text); await chmod(path, 0o600); };
  for (const [fault, spoil, mend] of [
    ["no key", (folder) => rm(pem(folder)), (folder) => write(pem(folder), KEYS.privateKey)],
    ["a key others can read", (folder) => chmod(pem(folder), 0o644), (folder) => chmod(pem(folder), 0o600)],
    ["an App folder others can enter", (folder) => chmod(folder, 0o755), (folder) => chmod(folder, 0o700)],
    ["a key that is no key", (folder) => write(pem(folder), broken), (folder) => write(pem(folder), KEYS.privateKey)],
    ["no automation.json", (folder) => rm(join(folder, "automation.json")), (folder) => writeFile(join(folder, "automation.json"), JSON.stringify(NAMED))],
  ]) {
    const folder = await appFolderOf(t);
    await spoil(folder);
    const { socket, github } = await serve(t, { folder });
    for (const which of ["first", "second"]) {
      const text = await ask(socket);
      const reply = JSON.parse(text);
      assert.deepEqual(Object.keys(reply), ["error"], `${fault}, ${which}: ${text}`);
      assert.ok(typeof reply.error === "string" && reply.error.length > 0, `${fault}: says why`);
      for (const line of [...keyLines(), "secretmarkXYZ"]) assert.equal(text.includes(line), false, `${fault}: the answer holds none of the key`);
    }
    assert.equal(github.calls.length, 0, `${fault}: GitHub not asked`);
    await mend(folder);
    assert.deepEqual(given(await answer(socket)), held(TOKENS[0], NOW + 60 * MINUTE), `${fault}, mended`);
  }
});

test("20.7 · when GitHub refuses a new token the answer is { error }, not the token with under ten minutes left, holding none of the key; once GitHub answers again the next connection gets a new token", { skip }, async (t) => {
  const { socket, clock, github } = await serve(t, { folder: await appFolderOf(t) });
  assert.equal((await answer(socket)).token, TOKENS[0]);
  clock.at = NOW + 51 * MINUTE;
  github.status = 401;
  const text = await ask(socket);
  assert.deepEqual(Object.keys(JSON.parse(text)), ["error"], text);
  assert.equal(text.includes(TOKENS[0]), false);
  for (const line of keyLines()) assert.equal(text.includes(line), false, "the answer holds none of the key");
  github.status = 201;
  assert.deepEqual(given(await answer(socket)), held(TOKENS[1], NOW + 111 * MINUTE));
});

test("20.7 · a caller that hangs up before its answer does not stop the helper, which answers the next connection", { skip }, async (t) => {
  const clock = { at: NOW };
  const github = fakeGitHub(clock);
  let release;
  const gate = new Promise((done) => { release = done; });
  github.hold = () => gate;
  const { socket } = await serve(t, { folder: await appFolderOf(t), clock, github });
  const hasty = createConnection(socket);
  hasty.on("error", () => {});
  await waitUntil(() => github.calls.length === 1, 10_000, "the helper to ask GitHub for the first caller");
  await new Promise((done) => { hasty.once("close", done); hasty.destroy(); });
  release();
  assert.equal((await answer(socket)).token, TOKENS[0]);
  assert.equal((await answer(socket)).token, TOKENS[0]);
});

test("20.7 · a GitHub that does not answer is given up on within a limit under the client's 30 seconds: the caller is answered { error } holding none of the key, and the next connection gets a token", { skip }, async (t) => {
  const limits = [];
  const expiry = new AbortController();
  t.mock.method(AbortSignal, "timeout", (ms) => { limits.push(ms); return expiry.signal; });
  const clock = { at: NOW };
  const working = fakeGitHub(clock);
  let silent = true;
  let asked;
  const hanging = new Promise((done) => { asked = done; });
  const fetch = (url, init) => {
    if (!silent) return working.fetch(url, init);
    asked();
    return new Promise((done, fail) => init.signal?.addEventListener("abort", () => fail(init.signal.reason)));
  };
  const { socket } = await serve(t, { folder: await appFolderOf(t), clock, github: { fetch } });

  const reply = ask(socket);
  await Promise.race([hanging, reply]);
  assert.equal(limits.length, 1, "the request to GitHub carries a time limit");
  assert.ok(limits[0] > 1_000 && limits[0] < 30_000, `a limit under the client's 30 s: ${limits[0]} ms`);
  expiry.abort(new DOMException("The operation was given up on", "TimeoutError"));

  const text = await reply;
  assert.deepEqual(Object.keys(JSON.parse(text)), ["error"], text);
  assert.match(JSON.parse(text).error, /The operation was given up on/);
  for (const line of keyLines()) assert.equal(text.includes(line), false, "the answer holds none of the key");
  silent = false;
  assert.equal((await answer(socket)).token, TOKENS[0]);
});

test("20.7 · `node token-helper.mjs` with its App folder or socket left out exits 2 with its usage, and with a socket it cannot listen on exits 1 saying why, none of the key said", { skip }, async (t) => {
  const folder = await appFolderOf(t);
  const { NODE_OPTIONS: _options, ...env } = process.env;
  for (const args of [[], [folder]]) {
    const done = await run(process.execPath, [HELPER, ...args], { env });
    assert.deepEqual([done.status, done.stdout], [2, ""], `${args.length} arguments: ${done.stderr}`);
    assert.match(done.stderr, /usage: token-helper\.mjs <App folder> <socket>/);
  }
  const nowhere = join(await temporary(t), "no-such-folder", "token.sock");
  const done = await run(process.execPath, [HELPER, folder, nowhere], { env });
  assert.deepEqual([done.status, done.stdout], [1, ""], done.stderr);
  assert.match(done.stderr, /^token-helper: listen E[A-Z]+/);
  assert.ok(done.stderr.includes(nowhere), done.stderr);
  for (const line of keyLines()) assert.equal(done.stderr.includes(line), false, "none of the key is said");
});

async function started(t, script, args, options = {}) {
  const { NODE_OPTIONS: _options, NODE_PATH: _path, ...inherited } = process.env;
  const env = { ...inherited, [FAKE_GITHUB]: "1" };
  const child = spawn(process.execPath, ["--import", pathToFileURL(PRELOAD).href, script, ...args], { env, stdio: ["ignore", "ignore", "pipe"], ...options });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const closed = new Promise((done) => child.once("close", done));
  t.after(async () => { child.kill("SIGKILL"); await closed; });
  const socket = args.at(-1);
  const first = await waitUntil(async () => {
    if (child.exitCode !== null) throw new Error(`the helper exited ${child.exitCode}: ${stderr}`);
    return ask(socket).catch(() => undefined);
  }, 10_000, "the helper to answer");
  return { socket, first: JSON.parse(first) };
}

test("20.7 · `node token-helper.mjs <App folder> <socket>` listens on that socket at mode 0660 and answers connection after connection with the App's name and an installation token", { skip }, async (t) => {
  const folder = await appFolderOf(t);
  const { socket, first } = await started(t, HELPER, [folder, join(await temporary(t), "token.sock")]);
  assert.equal((statSync(socket).mode & 0o777).toString(8), "660");
  assert.deepEqual([first.token, first.name], [PRELOADED_TOKEN, "storytree-automation-box"]);
  assert.ok(Date.parse(first.expiresAt) - Date.now() >= 10 * MINUTE, first.expiresAt);
  assert.deepEqual(await answer(socket), first);
});

test("20.10 · the files the installer copies for the helper, put alone in an empty folder, start under plain node and answer a connection with a token", { skip }, async (t) => {
  const box = await sandbox(t);
  const { commands } = await box.dryRun();
  const alone = await temporary(t);
  const node = realpathSync(process.execPath);
  const files = copiedFiles(commands, box).filter(([, entry]) => entry.source !== node);
  assert.ok(files.length > 0, `the installer copies the helper's files: ${commands.map((words) => words.join(" ")).join("; ")}`);
  for (const [path, entry] of files) await copyFile(entry.source, join(alone, basename(path)));
  assert.ok((await readdir(alone)).includes("token-helper.mjs"), "the helper is among them");

  const folder = await appFolderOf(t);
  const { first } = await started(t, join(alone, "token-helper.mjs"), [folder, join(await temporary(t), "token.sock")], { cwd: alone });
  assert.deepEqual([first.token, first.name], [PRELOADED_TOKEN, "storytree-automation-box"]);
});
