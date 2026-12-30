import { chmod, lstat, readFile, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { renameIntoPlace } from "@storytree/file-replacement";

import { API, HEADERS, requestToken } from "./app-token.mjs";
import { poolConfig } from "./pool-config.mjs";

export const GH_WRAPPER = resolve(fileURLToPath(new URL("../box/gh", import.meta.url)));
const SCRIPT = fileURLToPath(import.meta.url);
const HELPER_LIMIT_MS = 30_000;

export const appFolder = (home = homedir()) => join(home, ".storytree", "github-app");

async function helperSocket(home) {
  const socket = join(appFolder(home), "helper.sock");
  try { await lstat(socket); }
  catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw new Error(`automation's App: the token helper's socket could not be looked for (${error.code}: ${socket})`);
  }
  return socket;
}

function askHelper(socket, limitMs) {
  return new Promise((done, fail) => {
    const refuse = (why) => fail(new Error(`automation's App: the token helper ${why} (${socket})`));
    const connection = createConnection(socket);
    const timer = setTimeout(() => {
      connection.destroy();
      refuse(`did not answer within ${limitMs / 1000} s`);
    }, limitMs);
    let text = "";
    connection.setEncoding("utf8");
    connection.on("data", (chunk) => { text += chunk; });
    connection.on("error", (error) => refuse(`could not be reached: ${error.code}`));
    connection.on("close", () => clearTimeout(timer));
    connection.on("end", () => {
      let reply;
      try { reply = JSON.parse(text); }
      catch { return refuse("closed without a readable answer"); }
      if (reply?.token && reply.name) done(reply);
      else refuse(`gave no token${reply?.error ? `: ${reply.error}` : ""}`);
    });
  });
}

async function cachedToken(file) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch { return undefined; }
}

async function appToken({ home, now, fetch, helperTimeoutMs = HELPER_LIMIT_MS }) {
  const socket = await helperSocket(home);
  if (socket) return askHelper(socket, helperTimeoutMs);
  const folder = appFolder(home);
  const cache = join(folder, "automation.token.json");
  const held = await cachedToken(cache);
  const given = await requestToken(folder, { held, now, fetch });
  if (given.token !== held?.token) {
    const temporary = `${cache}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify({ token: given.token, expiresAt: given.expiresAt }), { mode: 0o600 });
    await chmod(temporary, 0o600);
    await renameIntoPlace(temporary, cache);
  }
  return given;
}

export async function installationToken({ home = homedir(), now = Date.now, fetch = globalThis.fetch, helperTimeoutMs } = {}) {
  return (await appToken({ home, now, fetch, helperTimeoutMs })).token;
}

export async function botAuthor({ home = homedir(), now = Date.now, fetch = globalThis.fetch } = {}) {
  const { token, name } = await appToken({ home, now, fetch });
  const login = `${name}[bot]`;
  const response = await fetch(`${API}/users/${encodeURIComponent(login)}`, { headers: { ...HEADERS, authorization: `Bearer ${token}` } });
  const user = await response.json().catch(() => ({}));
  if (!response.ok || !user.id) throw new Error(`automation's App: GitHub gave no user record for ${login} (${response.status})`);
  return { name: login, email: `${user.id}+${login}@users.noreply.github.com` };
}

const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;

export function servicePath(env, { config = poolConfig() } = {}) {
  if (config.machineOnly) return env;
  const helper = "credential.https://github.com.helper";
  return {
    ...env,
    PATH: env.PATH ? [GH_WRAPPER, ...env.PATH.split(delimiter).filter((dir) => dir !== GH_WRAPPER)].join(delimiter) : GH_WRAPPER,
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: helper, GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: helper, GIT_CONFIG_VALUE_1: `!${quoted(process.execPath)} ${quoted(SCRIPT)} git-credential`,
  };
}

export async function appEnv(env, { home = homedir(), config = poolConfig({ home, env }), fetch = globalThis.fetch, now = Date.now } = {}) {
  if (config.machineOnly) return env;
  const bot = await botAuthor({ home, now, fetch });
  return { ...servicePath(env, { config }), GIT_AUTHOR_NAME: bot.name, GIT_AUTHOR_EMAIL: bot.email, GIT_COMMITTER_NAME: bot.name, GIT_COMMITTER_EMAIL: bot.email };
}

function stdin(limitMs = 2_000) {
  return new Promise((done) => {
    let text = "";
    const finish = () => {
      clearTimeout(timer);
      process.stdin.destroy();
      done(text);
    };
    const timer = setTimeout(finish, limitMs);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { text += chunk; });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}

async function credential(action) {
  const request = Object.fromEntries((await stdin()).split("\n").map((line) => line.split(/=(.*)/s).slice(0, 2)).filter(([name]) => name));
  if (action !== "get" || request.protocol !== "https" || request.host !== "github.com") return;
  process.stdout.write(`username=x-access-token\npassword=${await installationToken()}\n`);
}

export async function main([command, action]) {
  try {
    if (command === "token") { process.stdout.write(`${await installationToken()}\n`); return 0; }
    if (command === "git-credential" && action) { await credential(action); return 0; }
    console.error("usage: github-app.mjs token | git-credential <get|store|erase>");
    return 2;
  } catch (error) {
    console.error(`github-app: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
