import { createPrivateKey, sign } from "node:crypto";
import { chmod, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { renameIntoPlace } from "@storytree/file-replacement";

import { poolConfig } from "./pool-config.mjs";

export const GH_WRAPPER = resolve(fileURLToPath(new URL("../box/gh", import.meta.url)));
const SCRIPT = fileURLToPath(import.meta.url);
const API = "https://api.github.com";
const RENEW_MS = 10 * 60_000;
const HEADERS = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };

export const appFolder = (home = homedir()) => join(home, ".storytree", "github-app");

async function appFiles(home) {
  const folder = appFolder(home);
  const mode = async (path, what) => {
    try { return (await stat(path)).mode & 0o777; }
    catch { throw new Error(`automation's App: no ${what} (${path})`); }
  };
  if (await mode(folder, "App folder") !== 0o700) throw new Error(`automation's App: ${folder} must be mode 0700`);
  await mode(join(folder, "automation.json"), "automation.json");
  if (await mode(join(folder, "automation.pem"), "automation.pem") !== 0o600) throw new Error(`automation's App: ${join(folder, "automation.pem")} must be mode 0600`);
  let app;
  try { app = JSON.parse(await readFile(join(folder, "automation.json"), "utf8")); }
  catch { throw new Error(`automation's App: ${join(folder, "automation.json")} is not readable JSON`); }
  let key;
  try { key = createPrivateKey(await readFile(join(folder, "automation.pem"), "utf8")); }
  catch { throw new Error(`automation's App: ${join(folder, "automation.pem")} holds no readable private key`); }
  return { folder, app, key };
}

const base64url = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

function appJwt(app, key, now) {
  const iat = Math.floor(now / 1000) - 60;
  const unsigned = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url({ iat, exp: iat + 600, iss: app.appId })}`;
  let signature;
  try { signature = sign("sha256", Buffer.from(unsigned), key).toString("base64url"); }
  catch { throw new Error("automation's App: its key could not sign"); }
  return `${unsigned}.${signature}`;
}

async function cachedToken(file, now) {
  try {
    const { token, expiresAt } = JSON.parse(await readFile(file, "utf8"));
    return token && Date.parse(expiresAt) - now >= RENEW_MS ? token : undefined;
  } catch { return undefined; }
}

export async function installationToken({ home = homedir(), now = Date.now, fetch = globalThis.fetch } = {}) {
  const { folder, app, key } = await appFiles(home);
  const cache = join(folder, "automation.token.json");
  const at = now();
  const cached = await cachedToken(cache, at);
  if (cached) return cached;
  const response = await fetch(`${API}/app/installations/${app.installationId}/access_tokens`, {
    method: "POST", headers: { ...HEADERS, authorization: `Bearer ${appJwt(app, key, at)}` },
  });
  const body = await response.json().catch(() => ({}));
  if (response.status !== 201 || !body.token) throw new Error(`automation's App: GitHub made no installation token (${response.status}${body.message ? `: ${body.message}` : ""})`);
  const temporary = `${cache}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ token: body.token, expiresAt: body.expires_at }), { mode: 0o600 });
  await chmod(temporary, 0o600);
  await renameIntoPlace(temporary, cache);
  return body.token;
}

export async function botAuthor({ home = homedir(), now = Date.now, fetch = globalThis.fetch } = {}) {
  const token = await installationToken({ home, now, fetch });
  const { name } = JSON.parse(await readFile(join(appFolder(home), "automation.json"), "utf8"));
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
